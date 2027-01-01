//! Desktop assistant orchestration that does not require audio hardware.
//!
//! Ports the bridge-side half of the Node assistant: settings validation and
//! persistence, STT target resolution (DeepSeek `/v1/tools/asr` vs OpenAI
//! `/audio/transcriptions`), WAV upload with 4 MiB / 60 s limits and sanitised
//! errors, temp-recording ownership/cleanup, conversation history, assistant
//! prompt/context, the listening → thinking → answering → speaking → done HUD
//! phase machine, speech tracking, audition (`/api/assistant/test-speech`) and
//! idle timers.
//!
//! Audio capture, speech recognition and synthesis live behind [`VoiceRuntime`]
//! and report through [`VoiceEvent`]s. The bridge never opens a microphone
//! itself.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{oneshot, watch};

use super::*;

const MAX_ASSISTANT_AUDIO_BYTES: usize = 4 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_SECS: u64 = 60;
const SPEECH_TEST_TIMEOUT_MS: u64 = 75_000;

/* -------------------------------------------------------------------------- */
/* Temp recording helpers (ai/assistantVoice.mjs)                              */
/* -------------------------------------------------------------------------- */

fn is_recording_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("clt-assistant-") else {
        return false;
    };
    let Some(uuid_part) = rest.strip_suffix(".wav") else {
        return false;
    };
    if uuid_part.len() != 36 {
        return false;
    }
    for (index, byte) in uuid_part.bytes().enumerate() {
        let hyphen = matches!(index, 8 | 13 | 18 | 23);
        if hyphen {
            if byte != b'-' {
                return false;
            }
        } else if !byte.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

/// `assistantTempRecordingPath()`: `%TEMP%\clt-assistant-<uuid>.wav`.
pub fn assistant_temp_recording_path(temp_dir: &Path) -> PathBuf {
    temp_dir.join(format!("clt-assistant-{}.wav", uuid::Uuid::new_v4()))
}

/// `isAssistantTempRecordingPath(file)`: the path must resolve directly inside
/// the OS temp directory and use this program's recording file name.
pub fn is_assistant_temp_recording_path(file: &str, temp_dir: &Path) -> bool {
    if file.is_empty() {
        return false;
    }
    let absolute = absolutize(Path::new(file));
    let Some(parent) = absolute.parent() else {
        return false;
    };
    let Some(name) = absolute.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    parent == absolutize(temp_dir) && is_recording_file_name(name)
}

/// `cleanupStaleAssistantTempArtifacts`: remove only this program's own stale
/// recordings (`clt-assistant-<uuid>.wav`) and TTS directories (`clt-tts-*`)
/// older than `max_age_ms`. Symlinks and unrelated files are never touched.
pub(crate) async fn cleanup_stale_assistant_temp_artifacts(
    directory: &Path,
    max_age_ms: i64,
    now_ms: i64,
) -> u64 {
    let Ok(mut entries) = tokio::fs::read_dir(directory).await else {
        return 0;
    };
    let mut removed = 0u64;
    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(entry)) => entry,
            _ => break,
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let recording = is_recording_file_name(&name);
        let tts_dir = name.starts_with("clt-tts-");
        if !recording && !tts_dir {
            continue;
        }
        let Ok(file_type) = entry.file_type().await else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if recording && !file_type.is_file() {
            continue;
        }
        if tts_dir && !file_type.is_dir() {
            continue;
        }
        let Ok(metadata) = entry.metadata().await else {
            continue;
        };
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        let mtime_ms = modified
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        if now_ms - mtime_ms < max_age_ms {
            continue;
        }
        let full = entry.path();
        let removed_now = if file_type.is_dir() {
            tokio::fs::remove_dir_all(&full).await.is_ok()
        } else {
            tokio::fs::remove_file(&full).await.is_ok()
        };
        if removed_now {
            removed += 1;
        }
    }
    removed
}

/* -------------------------------------------------------------------------- */
/* Assistant settings parsing                                                  */
/* -------------------------------------------------------------------------- */

#[derive(Default)]
struct AssistantPatch {
    desktop_context: Option<bool>,
    speech: Option<bool>,
    voice: Option<String>,
    persona: Option<String>,
    stt_engine: Option<String>,
    stt_provider: Option<String>,
    stt_model: Option<String>,
    stt_language: Option<String>,
}

/// `updateAssistantSettings(body)` validation (before any mutation).
fn parse_assistant_patch(body: &Value) -> Result<AssistantPatch, HttpError> {
    let has_context = body.get("desktopContext").is_some();
    let has_speech = body.get("speech").is_some();
    let has_voice = body.get("voice").is_some();
    let has_persona = body.get("persona").is_some();
    let has_stt_engine = body.get("sttEngine").is_some();
    let has_stt_provider = body.get("sttProvider").is_some();
    let has_stt_model = body.get("sttModel").is_some();
    let has_stt_language = body.get("sttLanguage").is_some();
    if !has_context
        && !has_speech
        && !has_voice
        && !has_persona
        && !has_stt_engine
        && !has_stt_provider
        && !has_stt_model
        && !has_stt_language
    {
        return Err(HttpError::new(400, "没有可更新的助手设置"));
    }
    let mut patch = AssistantPatch::default();
    if let Some(value) = body.get("desktopContext") {
        let Some(flag) = value.as_bool() else {
            return Err(HttpError::new(400, "desktopContext 必须是布尔值"));
        };
        patch.desktop_context = Some(flag);
    }
    if let Some(value) = body.get("speech") {
        let Some(flag) = value.as_bool() else {
            return Err(HttpError::new(400, "speech 必须是布尔值"));
        };
        patch.speech = Some(flag);
    }
    if let Some(value) = body.get("voice") {
        match value.as_str() {
            Some(voice) if is_valid_assistant_voice(voice) => {
                patch.voice = Some(voice.to_string())
            }
            _ => return Err(HttpError::new(400, "未知的朗读音色")),
        }
    }
    if let Some(value) = body.get("persona") {
        match value.as_str() {
            Some(persona) if is_valid_assistant_persona(persona) => {
                patch.persona = Some(persona.to_string())
            }
            _ => return Err(HttpError::new(400, "未知的回答语气")),
        }
    }
    if let Some(value) = body.get("sttEngine") {
        match value.as_str() {
            Some(engine @ ("local" | "cloud")) => patch.stt_engine = Some(engine.to_string()),
            _ => return Err(HttpError::new(400, "sttEngine 必须是 local 或 cloud")),
        }
    }
    if let Some(value) = body.get("sttProvider") {
        let Some(text) = value.as_str() else {
            return Err(HttpError::new(400, "sttProvider 必须是字符串"));
        };
        let next = text.trim().to_string();
        if !next.is_empty() {
            let Some(provider) = get_provider_def(&next) else {
                return Err(HttpError::new(400, "未知的语音识别厂商"));
            };
            if assistant_stt_kind(provider).is_empty() {
                return Err(HttpError::new(
                    400,
                    "云端语音识别仅支持 DeepSeek 或 OpenAI 兼容协议厂商",
                ));
            }
        }
        patch.stt_provider = Some(next);
    }
    if let Some(value) = body.get("sttModel") {
        let Some(text) = value.as_str() else {
            return Err(HttpError::new(400, "sttModel 必须是字符串"));
        };
        let cleaned: String = text
            .chars()
            .map(|ch| if is_control_char(ch) { ' ' } else { ch })
            .collect();
        let cleaned = cleaned.trim().to_string();
        if cleaned.is_empty() || cleaned.chars().count() > MAX_STT_MODEL_CHARS {
            return Err(HttpError::new(400, "转写模型名称需为 1–120 个字符"));
        }
        patch.stt_model = Some(cleaned);
    }
    if let Some(value) = body.get("sttLanguage") {
        match value.as_str() {
            Some(language) if is_valid_stt_language(language) => {
                patch.stt_language = Some(language.to_string())
            }
            _ => return Err(HttpError::new(400, "未知的语音识别语言")),
        }
    }
    Ok(patch)
}

struct CanStart {
    ok: bool,
    message: String,
    stt: SttTarget,
}

async fn cancelled(rx: &mut watch::Receiver<bool>) {
    loop {
        if *rx.borrow() {
            return;
        }
        if rx.changed().await.is_err() {
            return;
        }
    }
}

fn append_assistant_history(history: &mut Vec<ChatMessage>, user_text: &str, assistant_text: &str) {
    let user = clip_dialogue(user_text, MAX_MESSAGE_CHARS);
    let assistant = clip_dialogue(assistant_text, MAX_MESSAGE_CHARS);
    if user.is_empty() || assistant.is_empty() {
        return;
    }
    let mut next = history.clone();
    next.push(ChatMessage {
        role: "user".to_string(),
        content: user,
    });
    next.push(ChatMessage {
        role: "assistant".to_string(),
        content: assistant,
    });
    let start = next.len().saturating_sub(MAX_HISTORY_MESSAGES);
    let mut out: Vec<ChatMessage> = next[start..].to_vec();
    if out.first().map(|message| message.role.as_str()) != Some("user") {
        out.remove(0);
    }
    loop {
        if out.is_empty() {
            break;
        }
        let total: usize = out
            .iter()
            .map(|message| message.content.chars().count())
            .sum();
        if total <= MAX_HISTORY_CHARS {
            break;
        }
        if out.len() <= 2 {
            out.clear();
        } else {
            out.drain(..2);
        }
    }
    *history = out;
}

/* -------------------------------------------------------------------------- */
/* STT target resolution                                                       */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    /// `resolveAssistantSttTarget()`: local recognition is always ready; cloud
    /// recognition resolves the DeepSeek official ASR tool or an OpenAI
    /// compatible `/audio/transcriptions` endpoint and explains any preflight
    /// problem (never opening the microphone on failure).
    pub(super) fn resolve_assistant_stt_target(&self, inner: &Inner) -> SttTarget {
        let source = &inner.config.assistant;
        let engine = if source.stt_engine == "cloud" {
            "cloud"
        } else {
            "local"
        };
        if engine != "cloud" {
            return SttTarget::local();
        }
        let provider_id = if !source.stt_provider.is_empty() {
            source.stt_provider.clone()
        } else {
            inner.config.active_provider.clone()
        };
        if provider_id.is_empty() {
            return SttTarget::failed(
                "云端语音识别尚未选择转写厂商；请在「语音设置」中选择 DeepSeek 或支持 /audio/transcriptions 的 OpenAI 兼容厂商。",
            );
        }
        let Some(def) = get_provider_def(&provider_id) else {
            return SttTarget::failed("云端语音识别所选转写厂商不存在，请重新选择。");
        };
        let kind = assistant_stt_kind(def);
        if kind.is_empty() {
            return SttTarget::failed(
                "云端语音识别仅支持 DeepSeek 或提供 /audio/transcriptions 的 OpenAI 兼容厂商；请重新选择转写厂商。",
            );
        }
        let resolved = self.resolve_provider(inner, def);
        if !self.can_call_provider(def, &resolved) {
            let requirement = if kind == "deepseek" {
                "DeepSeek 官方 ASR"
            } else {
                "支持 /audio/transcriptions 的 OpenAI 兼容厂商"
            };
            return SttTarget::failed(format!(
                "转写厂商「{}」尚未配置可用的 API Key 或 Base URL；云端识别需要{requirement}。",
                def.name
            ));
        }
        let base = resolved.base_url.trim().trim_end_matches('/').to_string();
        if base.is_empty() {
            return SttTarget::failed(format!("转写厂商「{}」缺少 Base URL。", def.name));
        }
        if kind == "deepseek" {
            return SttTarget {
                ok: true,
                message: String::new(),
                engine: "cloud",
                kind: "deepseek",
                provider_id: def.id.to_string(),
                provider_name: def.name.to_string(),
                key: resolved.key,
                endpoint: deepseek_asr_endpoint(&base),
                model: String::new(),
                language: "auto".to_string(),
            };
        }
        let model = source.stt_model.trim().to_string();
        if model.is_empty() {
            return SttTarget::failed(
                "请在控制台「语音设置」中填写转写模型，例如 whisper-1 或 whisper-large-v3-turbo。",
            );
        }
        let lower = base.to_ascii_lowercase();
        let endpoint = if lower.ends_with("/audio/transcriptions") {
            base
        } else {
            format!("{base}/audio/transcriptions")
        };
        let language = if is_valid_stt_language(&source.stt_language) {
            source.stt_language.clone()
        } else {
            "auto".to_string()
        };
        SttTarget {
            ok: true,
            message: String::new(),
            engine: "cloud",
            kind,
            provider_id: def.id.to_string(),
            provider_name: def.name.to_string(),
            key: resolved.key,
            endpoint,
            model,
            language,
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Voice event loop / runtime lifecycle                                        */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    pub(super) async fn start_voice_event_loop(self: &Arc<Self>) {
        let receiver = { self.voice_events.lock().await.take() };
        let Some(mut rx) = receiver else {
            return;
        };
        let bridge = Arc::clone(self);
        let handle = tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
                if bridge.is_closing() {
                    break;
                }
                bridge.dispatch_voice_event(event).await;
            }
        });
        *self.voice_task.lock().await = Some(handle);
    }

    /// Forward one desktop voice event into the bridge (public seam for a voice
    /// module that pumps events itself instead of using `BridgeOptions::voice_events`).
    #[allow(dead_code)]
    pub async fn handle_voice_event(self: &Arc<Self>, event: VoiceEvent) {
        self.dispatch_voice_event(event).await;
    }

    async fn dispatch_voice_event(self: &Arc<Self>, event: VoiceEvent) {
        match event {
            VoiceEvent::Ready(info) => self.on_assistant_voice_ready(info).await,
            VoiceEvent::Hotkey => {
                self.toggle_assistant_listening().await;
            }
            VoiceEvent::Transcript { text } => self.on_assistant_transcript(text).await,
            VoiceEvent::Recorded { path } => self.on_assistant_recorded(path).await,
            VoiceEvent::VoiceError { source, reason } => {
                self.on_assistant_voice_error(&source, &reason).await;
            }
            VoiceEvent::SpeakStart(info) => self.on_assistant_speak_start(info).await,
            VoiceEvent::SpeakEnd(info) => self.on_assistant_speak_end(info).await,
        }
    }

    pub(super) async fn start_assistant_voice(self: &Arc<Self>) {
        if !self.assistant_requested || self.is_closing() {
            return;
        }
        let voice = self.voice.clone();
        if let Some(voice) = voice {
            voice.start_embedded();
        }
    }

}

/* -------------------------------------------------------------------------- */
/* Voice events: ready / errors / speech                                       */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    async fn on_assistant_voice_ready(self: &Arc<Self>, info: VoiceReadyInfo) {
        if self.is_closing() {
            return;
        }
        let hotkey = take_chars(&info.hotkey, 80);
        let hotkey_registered = info.hotkey_registered;
        let culture = take_chars(&info.culture, 32);
        {
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.assistant;
            assistant.voice_ready = true;
            assistant.hotkey = hotkey.clone();
            assistant.hotkey_registered = hotkey_registered;
            assistant.culture = culture.clone();
            assistant.recognizers = info.recognizers;
            assistant.voices = info.voices;
            assistant.voice_error.clear();
            let hello = self.build_hello(&inner);
            let state = self.build_state(&inner);
            inner.broadcast(&hello);
            inner.broadcast(&state);
        }
        if self.verbose {
            let shown_hotkey = if hotkey_registered {
                hotkey.as_str()
            } else {
                "tray only"
            };
            let mut line = String::from("[ai] desktop voice ready");
            if !shown_hotkey.is_empty() {
                line.push_str(&format!(" · {shown_hotkey}"));
            }
            if !culture.is_empty() {
                line.push_str(&format!(" · {culture}"));
            }
            self.log_line(&line);
        }
    }

    async fn on_assistant_voice_error(self: &Arc<Self>, source: &str, reason: &str) {
        if self.is_closing() {
            return;
        }
        let message = assistant_voice_error_message(reason).to_string();
        match source {
            "hotkey" => {
                let _ = self
                    .cancel_assistant_speech_test("语音组件已断开，试听已中止")
                    .await;
                let (was_listening, was_speaking) = {
                    let mut inner = self.inner.lock().await;
                    let assistant = &mut inner.assistant;
                    assistant.voice_ready = false;
                    assistant.voice_error = message.clone();
                    let listening = assistant.listening;
                    if listening {
                        assistant.listening = false;
                        if let Some(cancel) = assistant.transcribe_cancel.take() {
                            cancel.cancel();
                        }
                        assistant.pending_turn = None;
                    }
                    (listening, assistant.speaking)
                };
                if was_listening {
                    if let Some(voice) = &self.voice {
                        voice.cancel_listening();
                    }
                }
                if was_speaking {
                    self.stop_assistant_speech().await;
                    let (user_text, assistant_text) = {
                        let inner = self.inner.lock().await;
                        (
                            inner.state.user_text.clone(),
                            inner.state.assistant_text.clone(),
                        )
                    };
                    self.set_phase(
                        "done",
                        PhasePatch {
                            provider: None,
                            model: None,
                            user_text: Some(user_text),
                            assistant_text: Some(assistant_text),
                            error: Some(String::new()),
                        },
                        true,
                        true,
                    )
                    .await;
                }
                {
                    let mut inner = self.inner.lock().await;
                    let hello = self.build_hello(&inner);
                    let state = self.build_state(&inner);
                    inner.broadcast(&hello);
                    inner.broadcast(&state);
                }
                if self.verbose {
                    self.warn_line(&format!("[ai] desktop voice unavailable: {reason}"));
                }
            }
            "listen" => {
                let listening = { self.inner.lock().await.assistant.listening };
                if !listening {
                    if self.verbose {
                        self.warn_line(&format!(
                            "[ai] desktop voice error ({}): {reason}",
                            if source.is_empty() { "unknown" } else { source }
                        ));
                    }
                    return;
                }
                {
                    let mut inner = self.inner.lock().await;
                    let assistant = &mut inner.assistant;
                    assistant.listening = false;
                    if let Some(cancel) = assistant.transcribe_cancel.take() {
                        cancel.cancel();
                    }
                    assistant.pending_turn = None;
                }
                self.set_phase(
                    "error",
                    PhasePatch {
                        provider: None,
                        model: None,
                        user_text: Some(String::new()),
                        assistant_text: Some(String::new()),
                        error: Some(message),
                    },
                    true,
                    true,
                )
                .await;
            }
            "speak" => {
                let was_speaking = { self.inner.lock().await.assistant.speaking };
                if !was_speaking {
                    if self.verbose {
                        self.warn_line(&format!(
                            "[ai] desktop voice error ({}): {reason}",
                            if source.is_empty() { "unknown" } else { source }
                        ));
                    }
                    return;
                }
                {
                    self.inner.lock().await.assistant.speaking = false;
                }
                let (user_text, assistant_text) = {
                    let inner = self.inner.lock().await;
                    (
                        inner.state.user_text.clone(),
                        inner.state.assistant_text.clone(),
                    )
                };
                self.set_phase(
                    "done",
                    PhasePatch {
                        provider: None,
                        model: None,
                        user_text: Some(user_text),
                        assistant_text: Some(assistant_text),
                        error: Some(String::new()),
                    },
                    true,
                    true,
                )
                .await;
            }
            _ => {
                if self.verbose {
                    self.warn_line(&format!(
                        "[ai] desktop voice error ({}): {reason}",
                        if source.is_empty() { "unknown" } else { source }
                    ));
                }
            }
        }
    }

    async fn mark_speech_interrupted(&self) {
        if let Some(last) = self.inner.lock().await.assistant.last_speech.as_mut() {
            if last.ok.is_none() && !last.interrupted {
                last.interrupted = true;
            }
        }
    }

    /// `beginSpeechTracking(voiceId)`.
    async fn begin_speech_tracking(&self, voice_id: &str) {
        let voice = if voice_id.is_empty() {
            "windows".to_string()
        } else {
            take_chars(voice_id, 80)
        };
        let engine = if voice.starts_with("edge:") {
            "edge"
        } else {
            "windows"
        };
        let now = self.now();
        let mut inner = self.inner.lock().await;
        inner.assistant.pending_speech = Some(PendingSpeech {
            requested_voice: voice.clone(),
            requested_engine: engine.to_string(),
        });
        inner.assistant.last_speech = Some(LastSpeech {
            requested_voice: voice,
            engine: engine.to_string(),
            fallback: false,
            fallback_reason: String::new(),
            ok: None,
            interrupted: false,
            at: Some(now),
        });
    }

    /// `rejectSpeechTest(status, message)`: resolves the pending audition waiter.
    async fn reject_speech_test(&self, status: u16, message: &str) -> bool {
        let test = { self.inner.lock().await.assistant.speech_test.take() };
        let Some(test) = test else {
            return false;
        };
        let _ = test.tx.send(Err(VoiceTestError::new(status, message)));
        true
    }

    /// `cancelAssistantSpeechTest(message)`.
    async fn cancel_assistant_speech_test(&self, message: &str) -> bool {
        if !self.reject_speech_test(409, message).await {
            return false;
        }
        {
            let mut inner = self.inner.lock().await;
            inner.assistant.pending_speech = None;
        }
        self.mark_speech_interrupted().await;
        if let Some(voice) = &self.voice {
            voice.stop_speaking();
        }
        true
    }

    async fn finish_speech_test(&self, ok: Option<bool>) {
        let test = { self.inner.lock().await.assistant.speech_test.take() };
        let Some(test) = test else {
            return;
        };
        if ok == Some(false) {
            let _ = test.tx.send(Err(VoiceTestError::new(
                502,
                "试听失败，请检查音频输出设备与语音组件。",
            )));
        } else {
            let _ = test.tx.send(Ok(()));
        }
    }

    async fn on_assistant_speak_start(self: &Arc<Self>, info: SpeakEventInfo) {
        if self.is_closing() {
            return;
        }
        let mut inner = self.inner.lock().await;
        let pending = inner.assistant.pending_speech.clone();
        let requested = pending
            .map(|speech| speech.requested_voice)
            .or_else(|| info.voice.clone().filter(|voice| !voice.is_empty()))
            .unwrap_or_else(|| {
                if inner.config.assistant.voice.is_empty() {
                    "windows".to_string()
                } else {
                    inner.config.assistant.voice.clone()
                }
            });
        let requested_voice = take_chars(&requested, 80);
        let engine = if info.engine.as_deref() == Some("edge") {
            "edge"
        } else {
            "windows"
        };
        let fallback = info.fallback == Some(true);
        let fallback_reason = take_chars(info.fallback_reason.as_deref().unwrap_or(""), 40);
        inner.assistant.last_speech = Some(LastSpeech {
            requested_voice,
            engine: engine.to_string(),
            fallback,
            fallback_reason,
            ok: None,
            interrupted: false,
            at: Some(self.now()),
        });
    }

    async fn on_assistant_speak_end(self: &Arc<Self>, info: SpeakEventInfo) {
        let (was_speaking, failed, reason) = {
            let mut inner = self.inner.lock().await;
            let prior = inner.assistant.last_speech.clone();
            let pending = inner.assistant.pending_speech.clone();
            if prior.is_some() || pending.is_some() {
                let requested = prior
                    .as_ref()
                    .map(|speech| speech.requested_voice.clone())
                    .filter(|voice| !voice.is_empty())
                    .or_else(|| {
                        pending
                            .as_ref()
                            .map(|speech| speech.requested_voice.clone())
                            .filter(|voice| !voice.is_empty())
                    })
                    .unwrap_or_else(|| {
                        if inner.config.assistant.voice.is_empty() {
                            "windows".to_string()
                        } else {
                            inner.config.assistant.voice.clone()
                        }
                    });
                let requested_voice = take_chars(&requested, 80);
                let engine = match info.engine.as_deref() {
                    Some("edge") => "edge",
                    Some("windows") => "windows",
                    _ => {
                        if prior
                            .as_ref()
                            .is_some_and(|speech| speech.engine == "edge")
                            || requested_voice.starts_with("edge:")
                        {
                            "edge"
                        } else {
                            "windows"
                        }
                    }
                };
                let mut fallback = prior.as_ref().is_some_and(|speech| speech.fallback);
                match info.fallback {
                    Some(true) => fallback = true,
                    Some(false) => fallback = false,
                    None => {}
                }
                let fallback_reason = match &info.fallback_reason {
                    Some(reason) => take_chars(reason, 40),
                    None => take_chars(
                        prior
                            .as_ref()
                            .map(|speech| speech.fallback_reason.as_str())
                            .unwrap_or(""),
                        40,
                    ),
                };
                let ok = info.ok != Some(false);
                let at = prior
                    .as_ref()
                    .and_then(|speech| speech.at)
                    .unwrap_or_else(|| self.now());
                inner.assistant.last_speech = Some(LastSpeech {
                    requested_voice,
                    engine: engine.to_string(),
                    fallback,
                    fallback_reason,
                    ok: Some(ok),
                    interrupted: false,
                    at: Some(at),
                });
            }
            inner.assistant.pending_speech = None;
            let was_speaking = inner.assistant.speaking;
            if was_speaking {
                inner.assistant.speaking = false;
            }
            (
                was_speaking,
                info.ok == Some(false),
                info.reason.clone().unwrap_or_default(),
            )
        };
        self.finish_speech_test(info.ok).await;
        if self.is_closing() || !was_speaking {
            return;
        }
        if failed && self.verbose {
            self.warn_line(&format!(
                "[ai] desktop speech failed: {}",
                if reason.is_empty() {
                    "speech-failed"
                } else {
                    reason.as_str()
                }
            ));
        }
        let (user_text, assistant_text) = {
            let inner = self.inner.lock().await;
            (
                inner.state.user_text.clone(),
                inner.state.assistant_text.clone(),
            )
        };
        self.set_phase(
            "done",
            PhasePatch {
                provider: None,
                model: None,
                user_text: Some(user_text),
                assistant_text: Some(assistant_text),
                error: Some(String::new()),
            },
            true,
            true,
        )
        .await;
    }

    async fn stop_assistant_speech(self: &Arc<Self>) {
        let _ = self.cancel_assistant_speech_test("语音试听已中止。").await;
        {
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.assistant;
            assistant.speak_token = assistant.speak_token.wrapping_add(1);
            let was = assistant.speaking;
            assistant.speaking = false;
            assistant.pending_speech = None;
            if was {
                if let Some(last) = assistant.last_speech.as_mut() {
                    if last.ok.is_none() && !last.interrupted {
                        last.interrupted = true;
                    }
                }
            }
        }
        if let Some(voice) = &self.voice {
            voice.stop_speaking();
        }
    }

    pub(super) async fn cancel_assistant_activity_for_close(self: &Arc<Self>) {
        {
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.assistant;
            if let Some(cancel) = assistant.transcribe_cancel.take() {
                cancel.cancel();
            }
            assistant.pending_turn = None;
            assistant.listening = false;
        }
        self.stop_assistant_speech().await;
        let turn = { self.inner.lock().await.assistant.turn.take() };
        if let Some(turn) = turn {
            turn.cancel.cancel();
        }
        {
            let mut inner = self.inner.lock().await;
            inner.assistant.voice_ready = false;
        }
        if let Some(voice) = &self.voice {
            voice.cancel_listening();
            voice.stop_speaking();
            voice.dispose();
        }
    }

    /// HUD `assistant-command` -> `toggleAssistantListening`.
    pub(super) async fn toggle_assistant_listening(self: &Arc<Self>) -> bool {
        if !self.assistant_requested || self.is_closing() {
            return false;
        }
        {
            let inner = self.inner.lock().await;
            if !inner.assistant.voice_ready || self.voice.is_none() {
                return false;
            }
        }
        let listening = { self.inner.lock().await.assistant.listening };
        if listening {
            {
                let mut inner = self.inner.lock().await;
                let assistant = &mut inner.assistant;
                assistant.listening = false;
                if let Some(cancel) = assistant.transcribe_cancel.take() {
                    cancel.cancel();
                }
                assistant.pending_turn = None;
            }
            if let Some(voice) = &self.voice {
                voice.cancel_listening();
            }
            self.set_phase(
                "idle",
                PhasePatch {
                    provider: None,
                    model: None,
                    user_text: Some(String::new()),
                    assistant_text: Some(String::new()),
                    error: Some(String::new()),
                },
                true,
                false,
            )
            .await;
            return true;
        }
        if self.inner.lock().await.assistant.turn.is_some() {
            // A second press while the assistant is thinking or answering
            // cancels that voice turn; console chats are left alone.
            self.stop_assistant_activity().await;
            return true;
        }
        if self.inner.lock().await.active_chat.is_some() {
            // Do not turn a console-initiated chat into a desktop voice error.
            return false;
        }
        let (speaking, testing) = {
            let inner = self.inner.lock().await;
            (inner.assistant.speaking, inner.assistant.speech_test.is_some())
        };
        if speaking || testing {
            self.stop_assistant_speech().await;
        }
        let check = self.can_start_assistant_voice().await;
        if !check.ok {
            self.set_phase(
                "error",
                PhasePatch {
                    provider: None,
                    model: None,
                    user_text: Some(String::new()),
                    assistant_text: Some(String::new()),
                    error: Some(check.message),
                },
                true,
                true,
            )
            .await;
            return false;
        }
        let stt = check.stt;
        let recording_path = if stt.engine == "cloud" {
            Some(assistant_temp_recording_path(&self.temp_dir))
        } else {
            None
        };
        {
            let mut inner = self.inner.lock().await;
            let voice = inner.config.assistant.voice.clone();
            let persona = inner.config.assistant.persona.clone();
            inner.assistant.pending_turn = Some(PendingTurn {
                voice,
                persona,
                stt_target: stt.clone(),
                recording_path: recording_path.clone(),
            });
            inner.assistant.listening = true;
            inner.idle_token = inner.idle_token.wrapping_add(1);
        }
        let options = ListenOptions {
            engine: stt.engine.to_string(),
            output_file: recording_path.clone(),
        };
        self.set_phase(
            "listening",
            PhasePatch {
                provider: None,
                model: None,
                user_text: Some(String::new()),
                assistant_text: Some(String::new()),
                error: Some(String::new()),
            },
            true,
            false,
        )
        .await;
        let started = match &self.voice {
            Some(voice) => voice.start_listening(options),
            None => false,
        };
        if !started {
            {
                let mut inner = self.inner.lock().await;
                inner.assistant.listening = false;
                inner.assistant.pending_turn = None;
            }
            if let Some(path) = &recording_path {
                let _ = tokio::fs::remove_file(path).await;
            }
            self.set_phase(
                "error",
                PhasePatch {
                    provider: None,
                    model: None,
                    user_text: Some(String::new()),
                    assistant_text: Some(String::new()),
                    error: Some(assistant_voice_error_message("voice-not-ready").to_string()),
                },
                true,
                true,
            )
            .await;
        }
        started
    }

    async fn can_start_assistant_voice(self: &Arc<Self>) -> CanStart {
        let inner = self.inner.lock().await;
        let failed = |message: &str| CanStart {
            ok: false,
            message: message.to_string(),
            stt: SttTarget::failed(message),
        };
        if !inner.assistant.voice_ready {
            return failed(assistant_voice_error_message("voice-not-ready"));
        }
        if inner.active_chat.is_some() || inner.assistant.turn.is_some() {
            return failed("另一条对话正在生成，请稍候或先停止当前回答。");
        }
        let Some(def) = get_provider_def(&inner.config.active_provider) else {
            return failed("请先在 AI 控制台选择厂商和文本模型。");
        };
        let Some(index) = provider_index(def.id) else {
            return failed("请先在 AI 控制台选择厂商和文本模型。");
        };
        let model = inner.config.active_model.clone();
        if model.is_empty() {
            return failed("请先在 AI 控制台选择厂商和文本模型。");
        }
        let selected = inner.providers[index]
            .models
            .iter()
            .find(|entry| entry.id == model);
        if selected.map(|entry| entry.kind.as_str()) != Some("chat") {
            return failed("当前模型不可用，请在 AI 控制台刷新模型列表。");
        }
        let resolved = self.resolve_provider(&inner, def);
        if !self.can_call_provider(def, &resolved) {
            return failed("当前厂商尚未配置可用的 API Key 或 Base URL。");
        }
        let stt = self.resolve_assistant_stt_target(&inner);
        if !stt.ok {
            return CanStart {
                ok: false,
                message: stt.message.clone(),
                stt,
            };
        }
        CanStart {
            ok: true,
            message: String::new(),
            stt,
        }
    }

    /// `stopAssistantActivity()`: abort listening, transcription, speech and a
    /// voice-initiated chat turn; console-initiated chats are never interrupted.
    pub(super) async fn stop_assistant_activity(self: &Arc<Self>) {
        let was_listening = {
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.assistant;
            if let Some(cancel) = assistant.transcribe_cancel.take() {
                cancel.cancel();
            }
            assistant.pending_turn = None;
            let was_listening = assistant.listening;
            assistant.listening = false;
            was_listening
        };
        if was_listening {
            if let Some(voice) = &self.voice {
                voice.cancel_listening();
            }
        }
        self.stop_assistant_speech().await;
        let turn = {
            let mut inner = self.inner.lock().await;
            let has_turn = inner.assistant.turn.is_some();
            if has_turn {
                if let Some(chat) = &inner.active_chat {
                    if chat.assistant {
                        chat.cancel.request_client_gone();
                    }
                }
            }
            inner.assistant.turn.take().map(|turn| turn.cancel)
        };
        if let Some(cancel) = turn {
            cancel.cancel();
            let _ = self.stop_chat().await;
        }
        let no_chat = { self.inner.lock().await.active_chat.is_none() };
        if no_chat {
            self.set_phase(
                "idle",
                PhasePatch {
                    provider: None,
                    model: None,
                    user_text: Some(String::new()),
                    assistant_text: Some(String::new()),
                    error: Some(String::new()),
                },
                true,
                false,
            )
            .await;
        }
    }

    /// Local recognition produced text: leave listening, then start an
    /// assistant turn in the background (so a second hotkey can cancel it).
    pub(super) async fn on_assistant_transcript(self: &Arc<Self>, text: String) {
        let pending = {
            let mut inner = self.inner.lock().await;
            if !inner.assistant.listening {
                return;
            }
            inner.assistant.listening = false;
            inner.assistant.pending_turn.take()
        };
        let normalized: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let normalized = take_chars(&normalized, 4000);
        if normalized.is_empty() {
            self.set_phase(
                "error",
                PhasePatch {
                    provider: None,
                    model: None,
                    user_text: Some(String::new()),
                    assistant_text: Some(String::new()),
                    error: Some(assistant_voice_error_message("no-match").to_string()),
                },
                true,
                true,
            )
            .await;
            return;
        }
        let style = pending.map(|turn| TurnStyle {
            voice: turn.voice,
            persona: turn.persona,
        });
        let bridge = Arc::clone(self);
        tokio::spawn(async move {
            bridge.run_assistant_turn(normalized, style).await;
        });
    }
}

/* -------------------------------------------------------------------------- */
/* Cloud transcription (recorded WAV upload)                                   */
/* -------------------------------------------------------------------------- */

fn transcribe_hint(status: u16, kind: &str) -> &'static str {
    match status {
        401 | 403 => "请检查 API Key、权限或地区限制。",
        404 => {
            if kind == "deepseek" {
                "识别端点不存在；请确认 DeepSeek Base URL 正确（官方示例 https://api.deepseek.com/v1）。"
            } else {
                "端点或模型不存在；请确认厂商与 Base URL 支持 OpenAI 兼容的 /audio/transcriptions，并检查转写模型名。"
            }
        }
        405 => "请求方法被拒绝；该厂商可能不支持当前识别接口，请更换转写厂商。",
        408 | 504 => "识别超时，请缩短说话内容或稍后重试。",
        413 => "录音文件过大，请缩短说话内容后重试。",
        400 | 422 => {
            if kind == "deepseek" {
                "请求被拒绝；请确认录音是 16 位 PCM WAV 且不超过接口大小限制。"
            } else {
                "请求被拒绝；请检查转写模型、识别语言与音频格式。"
            }
        }
        429 => "请求过于频繁或额度不足，请稍后重试。",
        503 => "转写服务繁忙，请稍后重试。",
        status if status >= 500 => "厂商服务暂时不可用，请稍后重试。",
        _ => "请检查转写设置后重试。",
    }
}

impl AiBridge {
    async fn on_assistant_recorded(self: &Arc<Self>, reported_path: String) {
        let bridge = Arc::clone(self);
        tokio::spawn(async move {
            bridge.on_assistant_recorded_async(reported_path).await;
        });
    }

    async fn on_assistant_recorded_async(self: &Arc<Self>, reported_path: String) {
        let (pending, listening, closing) = {
            let inner = self.inner.lock().await;
            (
                inner.assistant.pending_turn.clone(),
                inner.assistant.listening,
                self.is_closing(),
            )
        };
        // The bridge owns the path it handed to the helper. A helper-reported
        // path is only accepted when it is one of this program's temp files and
        // is never used while a planned path exists.
        let planned = pending
            .as_ref()
            .and_then(|turn| turn.recording_path.as_ref())
            .filter(|path| {
                is_assistant_temp_recording_path(&path.to_string_lossy(), &self.temp_dir)
            })
            .cloned();
        let reported = if is_assistant_temp_recording_path(&reported_path, &self.temp_dir) {
            Some(absolutize(Path::new(&reported_path)))
        } else {
            None
        };
        let file = planned.or(reported);
        let Some(file) = file else {
            let was_listening = {
                let mut inner = self.inner.lock().await;
                let was = inner.assistant.listening;
                if was {
                    inner.assistant.listening = false;
                    inner.assistant.pending_turn = None;
                }
                was
            };
            if was_listening {
                self.set_phase(
                    "error",
                    PhasePatch {
                        provider: None,
                        model: None,
                        user_text: Some(String::new()),
                        assistant_text: Some(String::new()),
                        error: Some(assistant_voice_error_message("audio-error").to_string()),
                    },
                    true,
                    true,
                )
                .await;
            }
            return;
        };
        if closing || !listening {
            let _ = tokio::fs::remove_file(&file).await;
            return;
        }
        let target = pending.as_ref().map(|turn| turn.stt_target.clone());
        let Some(target) = target.filter(|target| target.ok && target.engine == "cloud") else {
            {
                let mut inner = self.inner.lock().await;
                inner.assistant.listening = false;
                inner.assistant.pending_turn = None;
            }
            let _ = tokio::fs::remove_file(&file).await;
            let has_chat = { self.inner.lock().await.active_chat.is_some() };
            if !has_chat {
                self.set_phase(
                    "error",
                    PhasePatch {
                        provider: None,
                        model: None,
                        user_text: Some(String::new()),
                        assistant_text: Some(String::new()),
                        error: Some("本轮语音识别设置已失效，请重新开始一次语音提问。".to_string()),
                    },
                    true,
                    true,
                )
                .await;
            }
            return;
        };
        let (cancel, mut cancel_rx) = TurnCancel::new();
        {
            let mut inner = self.inner.lock().await;
            inner.assistant.transcribe_cancel = Some(Arc::clone(&cancel));
        }
        // Keep `listening` true while the upload runs so a second hotkey/HUD
        // press can abort it and reset stays blocked until it settles.
        self.set_phase(
            "thinking",
            PhasePatch {
                provider: None,
                model: None,
                user_text: Some(String::new()),
                assistant_text: Some(String::new()),
                error: Some(String::new()),
            },
            true,
            false,
        )
        .await;
        let result = self
            .transcribe_assistant_audio(&file, &target, &mut cancel_rx)
            .await;
        let was_cancelled = cancel.is_cancelled();
        let closing_now = self.is_closing();
        // finally: always remove the bridge-owned temporary WAV
        let _ = tokio::fs::remove_file(&file).await;
        if closing_now || was_cancelled {
            return;
        }
        {
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.assistant;
            assistant.listening = false;
            if assistant
                .transcribe_cancel
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &cancel))
            {
                assistant.transcribe_cancel = None;
            }
            assistant.pending_turn = None;
        }
        match result {
            Ok(text) => {
                if text.is_empty() {
                    self.set_phase(
                        "error",
                        PhasePatch {
                            provider: None,
                            model: None,
                            user_text: Some(String::new()),
                            assistant_text: Some(String::new()),
                            error: Some("没有识别到语音内容，请再说一次。".to_string()),
                        },
                        true,
                        true,
                    )
                    .await;
                    return;
                }
                let style = pending.map(|turn| TurnStyle {
                    voice: turn.voice,
                    persona: turn.persona,
                });
                self.run_assistant_turn(text, style).await;
            }
            Err(message) => {
                let has_chat = { self.inner.lock().await.active_chat.is_some() };
                if !has_chat {
                    let cleaned = clean_error(&message, "");
                    let safe = if cleaned.is_empty() {
                        "云端语音识别失败，请检查转写设置后重试。".to_string()
                    } else {
                        cleaned
                    };
                    self.set_phase(
                        "error",
                        PhasePatch {
                            provider: None,
                            model: None,
                            user_text: Some(String::new()),
                            assistant_text: Some(String::new()),
                            error: Some(take_chars(&safe, 340)),
                        },
                        true,
                        true,
                    )
                    .await;
                }
            }
        }
    }

    /// `transcribeAssistantAudio(file, target, controller)`. Validates the
    /// bridge-owned WAV (regular file, not a symlink, 1 byte .. 4 MiB, RIFF/WAVE
    /// header), uploads it with Bearer auth and the protocol-specific multipart
    /// fields, and maps upstream failures to finite Chinese messages with the
    /// API key redacted.
    async fn transcribe_assistant_audio(
        &self,
        file: &Path,
        target: &SttTarget,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<String, String> {
        let metadata = match tokio::fs::symlink_metadata(file).await {
            Ok(metadata) => metadata,
            Err(_) => {
                return Err(
                    "云端语音识别失败：录音文件不存在或已被清理，请重新说一次。".to_string()
                );
            }
        };
        if metadata.file_type().is_symlink() || !metadata.file_type().is_file() {
            return Err("云端语音识别失败：录音文件类型无效，请重新尝试。".to_string());
        }
        if metadata.len() == 0 {
            return Err("云端语音识别失败：录音为空，请再试一次。".to_string());
        }
        if metadata.len() > MAX_ASSISTANT_AUDIO_BYTES as u64 {
            return Err("云端语音识别失败：录音过长，请缩短后重试。".to_string());
        }
        let wav = match tokio::fs::read(file).await {
            Ok(bytes) => bytes,
            Err(_) => {
                return Err(
                    "云端语音识别失败：录音文件不存在或已被清理，请重新说一次。".to_string()
                );
            }
        };
        if wav.is_empty() {
            return Err("云端语音识别失败：录音为空，请再试一次。".to_string());
        }
        if wav.len() > MAX_ASSISTANT_AUDIO_BYTES {
            return Err("云端语音识别失败：录音过长，请缩短后重试。".to_string());
        }
        if wav.len() < 44 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
            return Err("云端语音识别失败：录音文件不是有效的 WAV，请重新尝试。".to_string());
        }

        enum TranscribeFailure {
            Message(String),
        }
        let part = match reqwest::multipart::Part::bytes(wav)
            .file_name("speech.wav")
            .mime_str("audio/wav")
        {
            Ok(part) => part,
            Err(_) => return Err("云端语音识别失败：无法构造转写请求。".to_string()),
        };
        let mut form = reqwest::multipart::Form::new().part("file", part);
        // DeepSeek's standalone ASR tool accepts only the audio file and
        // detects the language automatically. OpenAI-compatible Whisper
        // endpoints still require a model (and accept an optional language hint).
        if target.kind != "deepseek" {
            form = form.text("model", target.model.clone());
            if target.language == "zh" || target.language == "en" {
                form = form.text("language", target.language.clone());
            }
        }
        let request = self
            .client
            .post(&target.endpoint)
            .header("authorization", format!("Bearer {}", target.key))
            .timeout(Duration::from_secs(TRANSCRIBE_TIMEOUT_SECS))
            .multipart(form);
        let future = async {
            let response = request.send().await.map_err(|error| {
                if error.is_timeout() {
                    TranscribeFailure::Message("云端语音识别请求超时，请稍后重试。".to_string())
                } else {
                    let safe = clean_error("fetch failed", &target.key);
                    TranscribeFailure::Message(format!(
                        "云端语音识别失败：{}",
                        if safe.is_empty() {
                            "无法连接厂商 API".to_string()
                        } else {
                            safe
                        }
                    ))
                }
            })?;
            let status = response.status().as_u16();
            let success = response.status().is_success();
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            let text = response.text().await.unwrap_or_default();
            if !success {
                let mut detail = String::new();
                match serde_json::from_str::<Value>(&text) {
                    Ok(data) => {
                        if let Some(message) = data
                            .get("error")
                            .and_then(|error| error.get("message"))
                            .and_then(Value::as_str)
                        {
                            detail = message.to_string();
                        } else if let Some(message) = data.get("message").and_then(Value::as_str) {
                            detail = message.to_string();
                        }
                    }
                    Err(_) => {
                        detail = take_chars(&text, 200);
                    }
                }
                let fallback = format!("HTTP {status}");
                let safe = clean_error(
                    if detail.is_empty() {
                        &fallback
                    } else {
                        &detail
                    },
                    &target.key,
                );
                let hint = transcribe_hint(status, target.kind);
                let vendor = if !safe.is_empty() && safe != fallback {
                    format!(" 厂商信息：{safe}")
                } else {
                    String::new()
                };
                return Err(TranscribeFailure::Message(take_chars(
                    &format!("云端语音识别失败（HTTP {status}）：{hint}{vendor}"),
                    900,
                )));
            }
            let data = serde_json::from_str::<Value>(&text).ok();
            let mut recognized = String::new();
            match &data {
                Some(Value::Object(object)) => {
                    for key in ["text", "transcript", "result"] {
                        if let Some(value) = object.get(key).and_then(Value::as_str) {
                            recognized = value.to_string();
                            break;
                        }
                    }
                }
                _ => {
                    if content_type.contains("text/plain") {
                        recognized = text;
                    }
                }
            }
            if recognized.is_empty() {
                return Err(TranscribeFailure::Message(if target.kind == "deepseek" {
                    "云端语音识别没有返回文本，请检查 DeepSeek 服务返回与网络。".to_string()
                } else {
                    "云端语音识别没有返回文本，请检查转写模型与服务地址。".to_string()
                }));
            }
            let cleaned: String = recognized
                .chars()
                .map(|ch| if is_control_char(ch) { ' ' } else { ch })
                .collect();
            let normalized = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
            let normalized = take_chars(&normalized, 4000);
            if normalized.is_empty() {
                return Err(TranscribeFailure::Message(
                    "云端语音识别返回了空文本，请再说一次。".to_string(),
                ));
            }
            Ok(normalized)
        };
        let result = tokio::select! {
            biased;
            _ = cancelled(cancel_rx) => return Err("已中止".to_string()),
            result = future => result,
        };
        match result {
            Ok(text) => Ok(text),
            Err(TranscribeFailure::Message(message)) => Err(message),
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Internal assistant turn and speech                                          */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    /// `assistantPromptForRequest()`: persona from the active voice turn (else
    /// settings) plus the opt-in read-only desktop context.
    pub(super) async fn assistant_prompt_for_request(self: &Arc<Self>) -> String {
        let (desktop_context, persona) = {
            let inner = self.inner.lock().await;
            let persona = inner
                .assistant
                .turn
                .as_ref()
                .map(|turn| turn.style.persona.clone())
                .filter(|persona| !persona.is_empty())
                .unwrap_or_else(|| inner.config.assistant.persona.clone());
            (inner.config.assistant.desktop_context, persona)
        };
        let mut context = String::new();
        if desktop_context {
            let snapshot = self.get_desktop_snapshot.as_ref().and_then(|get| {
                match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| get())) {
                    Ok(value) => value,
                    Err(_) => None,
                }
            });
            context = build_desktop_assistant_context(snapshot.as_ref(), self.now());
        }
        build_assistant_system_prompt(&context, &persona)
    }

    /// `runAssistantTurn(text, style)`: drives an internal `/api/chat`
    /// (`assistant: true`) request through the same chat engine, records the
    /// exchange in the voice conversation history, and speaks the reply when
    /// speech is enabled. A second hotkey cancels the turn via the turn token
    /// (and marks the internal chat as `clientGone`).
    pub(super) async fn run_assistant_turn(
        self: &Arc<Self>,
        text: String,
        style: Option<TurnStyle>,
    ) {
        {
            let inner = self.inner.lock().await;
            if inner.assistant.turn.is_some() || inner.active_chat.is_some() {
                drop(inner);
                self.set_phase(
                    "error",
                    PhasePatch {
                        provider: None,
                        model: None,
                        user_text: Some(text),
                        assistant_text: Some(String::new()),
                        error: Some("另一条对话正在生成，请稍候。".to_string()),
                    },
                    true,
                    true,
                )
                .await;
                return;
            }
        }
        let user_text = clip_dialogue(&text, 4000);
        let (config_voice, config_persona, history) = {
            let inner = self.inner.lock().await;
            (
                inner.config.assistant.voice.clone(),
                inner.config.assistant.persona.clone(),
                inner.assistant.history.clone(),
            )
        };
        let turn_style = TurnStyle {
            voice: style
                .as_ref()
                .map(|style| style.voice.clone())
                .filter(|voice| !voice.is_empty())
                .unwrap_or(config_voice),
            persona: style
                .as_ref()
                .map(|style| style.persona.clone())
                .filter(|persona| !persona.is_empty())
                .unwrap_or(config_persona),
        };
        let mut messages = history;
        messages.push(ChatMessage {
            role: "user".to_string(),
            content: user_text.clone(),
        });
        let (cancel, mut cancel_rx) = TurnCancel::new();
        let turn_id = {
            let mut inner = self.inner.lock().await;
            inner.assistant.next_turn_id += 1;
            let id = inner.assistant.next_turn_id;
            inner.assistant.turn = Some(ActiveTurn {
                id,
                cancel: Arc::clone(&cancel),
                style: turn_style.clone(),
            });
            id
        };
        let port = self.port();
        let url = format!("http://127.0.0.1:{port}/api/chat");
        let terminal = self
            .assistant_chat_request(&url, &messages, &mut cancel_rx)
            .await;
        {
            let mut inner = self.inner.lock().await;
            if inner.assistant.turn.as_ref().map(|turn| turn.id) == Some(turn_id) {
                inner.assistant.turn = None;
            }
        }
        if self.is_closing() || cancel.is_cancelled() {
            return;
        }
        let terminal = match terminal {
            Ok(Some(terminal)) => terminal,
            Ok(None) => {
                let has_chat = { self.inner.lock().await.active_chat.is_some() };
                if !has_chat {
                    self.set_phase(
                        "error",
                        PhasePatch {
                            provider: None,
                            model: None,
                            user_text: Some(user_text.clone()),
                            assistant_text: Some(String::new()),
                            error: Some("助手回答没有正常结束".to_string()),
                        },
                        true,
                        true,
                    )
                    .await;
                }
                return;
            }
            Err(message) => {
                let has_chat = { self.inner.lock().await.active_chat.is_some() };
                if !has_chat {
                    self.set_phase(
                        "error",
                        PhasePatch {
                            provider: None,
                            model: None,
                            user_text: Some(user_text.clone()),
                            assistant_text: Some(String::new()),
                            error: Some(message),
                        },
                        true,
                        true,
                    )
                    .await;
                }
                return;
            }
        };
        if terminal.get("type").and_then(Value::as_str) != Some("done") {
            // `/api/chat` already published the error state.
            return;
        }
        let assistant_text = terminal
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let stopped = terminal.get("stopped") == Some(&Value::Bool(true));
        if !stopped || !assistant_text.is_empty() {
            let mut inner = self.inner.lock().await;
            append_assistant_history(&mut inner.assistant.history, &user_text, &assistant_text);
        }
        if stopped {
            return;
        }
        let speech_text = prepare_assistant_speech(&assistant_text, None);
        let speech_enabled = { self.inner.lock().await.config.assistant.speech };
        if speech_enabled && !speech_text.is_empty() {
            self.speak_assistant(speech_text, Some(turn_style)).await;
        }
    }

    async fn assistant_chat_request(
        &self,
        url: &str,
        messages: &[ChatMessage],
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<Option<Value>, String> {
        let body = json!({
            "messages": messages
                .iter()
                .map(|message| json!({ "role": message.role, "content": message.content }))
                .collect::<Vec<_>>(),
            "assistant": true,
        });
        let request = self
            .client
            .post(url)
            .header("content-type", "application/json")
            .header("x-clt-ai-token", &self.token)
            .json(&body);
        let future = async {
            let response = request
                .send()
                .await
                .map_err(|_| "助手请求失败".to_string())?;
            if !response.status().is_success() {
                let text = response.text().await.unwrap_or_default();
                let parsed = serde_json::from_str::<Value>(&text).ok();
                let message = parsed
                    .as_ref()
                    .and_then(|value| value.get("error"))
                    .and_then(Value::as_str)
                    .filter(|message| !message.is_empty())
                    .unwrap_or("助手请求失败")
                    .to_string();
                return Err(message);
            }
            let raw = response
                .text()
                .await
                .map_err(|_| "助手请求失败".to_string())?;
            let mut terminal: Option<Value> = None;
            for line in raw.split('\n') {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(parsed) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                match parsed.get("type").and_then(Value::as_str) {
                    Some("done") | Some("error") => terminal = Some(parsed),
                    _ => {}
                }
            }
            Ok(terminal)
        };
        tokio::select! {
            biased;
            _ = cancelled(cancel_rx) => Ok(None),
            result = future => result,
        }
    }

    async fn speak_assistant(
        self: &Arc<Self>,
        text: String,
        style: Option<TurnStyle>,
    ) -> bool {
        if self.is_closing() || text.is_empty() {
            return false;
        }
        let (voice_ready, config_voice, config_persona) = {
            let inner = self.inner.lock().await;
            (
                inner.assistant.voice_ready,
                inner.config.assistant.voice.clone(),
                inner.config.assistant.persona.clone(),
            )
        };
        let Some(voice) = self.voice.clone() else {
            return false;
        };
        if !voice_ready {
            return false;
        }
        self.clear_idle_timer().await;
        let voice_id = style
            .as_ref()
            .map(|style| style.voice.clone())
            .unwrap_or(config_voice);
        let persona = style
            .as_ref()
            .map(|style| style.persona.clone())
            .unwrap_or(config_persona);
        self.begin_speech_tracking(&voice_id).await;
        {
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.assistant;
            assistant.speaking = true;
            assistant.speak_token = assistant.speak_token.wrapping_add(1);
        }
        let started = voice.speak(
            &text,
            SpeakOptions {
                voice: voice_id,
                persona,
                bypass_cooldown: false,
            },
        );
        if !started {
            {
                let mut inner = self.inner.lock().await;
                let assistant = &mut inner.assistant;
                assistant.speaking = false;
                assistant.pending_speech = None;
                if let Some(last) = assistant.last_speech.as_mut() {
                    if last.ok.is_none() {
                        last.ok = Some(false);
                    }
                }
            }
            let (user_text, assistant_text) = {
                let inner = self.inner.lock().await;
                (
                    inner.state.user_text.clone(),
                    inner.state.assistant_text.clone(),
                )
            };
            self.set_phase(
                "done",
                PhasePatch {
                    provider: None,
                    model: None,
                    user_text: Some(user_text),
                    assistant_text: Some(assistant_text),
                    error: Some(String::new()),
                },
                true,
                true,
            )
            .await;
            return false;
        }
        let (user_text, assistant_text) = {
            let inner = self.inner.lock().await;
            (
                inner.state.user_text.clone(),
                inner.state.assistant_text.clone(),
            )
        };
        self.set_phase(
            "speaking",
            PhasePatch {
                provider: None,
                model: None,
                user_text: Some(user_text),
                assistant_text: Some(assistant_text),
                error: Some(String::new()),
            },
            true,
            false,
        )
        .await;
        true
    }
}

/* -------------------------------------------------------------------------- */
/* Assistant HTTP API implementations                                          */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    /// `POST /api/assistant/settings`.
    pub(super) async fn update_assistant_settings(
        self: &Arc<Self>,
        body: &Value,
    ) -> Result<AssistantPayload, HttpError> {
        let patch = parse_assistant_patch(body)?;
        let speech_flag = patch.speech;
        let (was_speaking, was_testing) = {
            let inner = self.inner.lock().await;
            (inner.assistant.speaking, inner.assistant.speech_test.is_some())
        };
        {
            let _gate = self.persist_gate.lock().await;
            let mut inner = self.inner.lock().await;
            let assistant = &mut inner.config.assistant;
            if let Some(value) = patch.desktop_context {
                assistant.desktop_context = value;
            }
            if let Some(value) = patch.speech {
                assistant.speech = value;
            }
            if let Some(value) = patch.voice {
                assistant.voice = value;
            }
            if let Some(value) = patch.persona {
                assistant.persona = value;
            }
            if let Some(value) = patch.stt_engine {
                assistant.stt_engine = value;
            }
            if let Some(value) = patch.stt_provider {
                assistant.stt_provider = value;
            }
            if let Some(value) = patch.stt_model {
                assistant.stt_model = value;
            }
            if let Some(value) = patch.stt_language {
                assistant.stt_language = value;
            }
            let (config_text, cache_text) = self.capture_state_texts(&inner);
            if let Err(err) = self.write_state_files(&config_text, &cache_text).await {
                inner.last_persist_error = Some(err.to_string());
            }
        }
        if speech_flag == Some(false) && (was_speaking || was_testing) {
            self.stop_assistant_speech().await;
            if was_speaking {
                let (user_text, assistant_text) = {
                    let inner = self.inner.lock().await;
                    (
                        inner.state.user_text.clone(),
                        inner.state.assistant_text.clone(),
                    )
                };
                self.set_phase(
                    "done",
                    PhasePatch {
                        provider: None,
                        model: None,
                        user_text: Some(user_text),
                        assistant_text: Some(assistant_text),
                        error: Some(String::new()),
                    },
                    true,
                    true,
                )
                .await;
            }
        }
        Ok(self.assistant_payload().await)
    }

    /// `POST /api/assistant/reset`.
    pub(super) async fn reset_assistant_conversation(
        self: &Arc<Self>,
    ) -> Result<AssistantPayload, HttpError> {
        let mut inner = self.inner.lock().await;
        let assistant = &inner.assistant;
        if inner.active_chat.is_some()
            || assistant.listening
            || assistant.speaking
            || assistant.turn.is_some()
            || assistant.transcribe_cancel.is_some()
            || assistant.speech_test.is_some()
        {
            return Err(HttpError::new(
                409,
                "请等待当前语音对话或朗读结束，再清空助手上下文",
            ));
        }
        inner.assistant.history.clear();
        inner.assistant.voice_error.clear();
        Ok(self.build_assistant_payload(&inner))
    }

    /// `POST /api/assistant/test-speech` (voice audition).
    pub(super) async fn test_assistant_speech(
        self: &Arc<Self>,
    ) -> Result<AssistantPayload, HttpError> {
        let voice = self.voice.clone();
        let (voice_ready, busy, voice_id, persona) = {
            let inner = self.inner.lock().await;
            let assistant = &inner.assistant;
            (
                assistant.voice_ready,
                inner.active_chat.is_some()
                    || assistant.turn.is_some()
                    || assistant.listening
                    || assistant.speaking
                    || assistant.speech_test.is_some(),
                inner.config.assistant.voice.clone(),
                inner.config.assistant.persona.clone(),
            )
        };
        let Some(voice) = voice else {
            return Err(HttpError::new(
                409,
                "桌面语音尚未就绪，请先重启 03 完整功能启动器。",
            ));
        };
        if self.is_closing() || !self.assistant_requested || !voice_ready {
            return Err(HttpError::new(
                409,
                "桌面语音尚未就绪，请先重启 03 完整功能启动器。",
            ));
        }
        if busy {
            return Err(HttpError::new(
                409,
                "当前有语音或对话正在进行，请稍后再试听。",
            ));
        }
        self.begin_speech_tracking(&voice_id).await;
        let (test_id, rx) = {
            let mut inner = self.inner.lock().await;
            inner.assistant.next_speech_test_id += 1;
            let id = inner.assistant.next_speech_test_id;
            let (tx, rx) = oneshot::channel();
            inner.assistant.speech_test = Some(SpeechTest { id, tx });
            (id, rx)
        };
        let started = voice.speak(
            ASSISTANT_VOICE_TEST_TEXT,
            SpeakOptions {
                voice: voice_id,
                persona,
                bypass_cooldown: true,
            },
        );
        if !started {
            {
                let mut inner = self.inner.lock().await;
                if inner.assistant.speech_test.as_ref().map(|test| test.id) == Some(test_id) {
                    inner.assistant.speech_test = None;
                }
                inner.assistant.pending_speech = None;
                if let Some(last) = inner.assistant.last_speech.as_mut() {
                    if last.ok.is_none() {
                        last.ok = Some(false);
                    }
                }
            }
            return Err(HttpError::new(
                502,
                "试听启动失败，请检查本机语音组件与音频输出设备。",
            ));
        }
        match tokio::time::timeout(Duration::from_millis(SPEECH_TEST_TIMEOUT_MS), rx).await {
            Ok(Ok(Ok(()))) => Ok(self.assistant_payload().await),
            Ok(Ok(Err(error))) => Err(HttpError::new(error.status, error.message)),
            Ok(Err(_)) => Err(HttpError::new(
                502,
                "试听失败，请检查音频输出设备与语音组件。",
            )),
            Err(_) => {
                let timed_out = {
                    let mut inner = self.inner.lock().await;
                    if inner.assistant.speech_test.as_ref().map(|test| test.id) == Some(test_id) {
                        inner.assistant.speech_test = None;
                        inner.assistant.pending_speech = None;
                        true
                    } else {
                        false
                    }
                };
                if timed_out {
                    self.mark_speech_interrupted().await;
                    if let Some(voice) = &self.voice {
                        voice.stop_speaking();
                    }
                    Err(HttpError::new(504, "试听超时，请检查网络与音频输出设备。"))
                } else {
                    // The audition finished at the timeout boundary.
                    Ok(self.assistant_payload().await)
                }
            }
        }
    }
}

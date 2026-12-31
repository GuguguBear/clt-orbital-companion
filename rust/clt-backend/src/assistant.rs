//! Pure helpers for the desktop assistant.
//!
//! This is a direct port of `ai/assistant.mjs` (the authoritative Node source)
//! and deliberately contains no OS, audio, network or secret handling. The
//! voice runtime lives in [`crate::voice`]; the AI bridge owns providers,
//! conversation state and cloud transcription.

// This module is a tested, one-to-one mirror of the Node helper exports. The
// voice runtime consumes only the pieces it needs; the remaining exports stay
// available for parity tests and future callers without per-item annotations.
#![allow(dead_code)]

use std::fmt;
use std::sync::LazyLock;

use chrono::{DateTime, Local, TimeZone};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::telemetry::Snapshot;

pub const ASSISTANT_CONTEXT_MAX_CHARS: usize = 1800;
pub const ASSISTANT_SPEECH_MAX_CHARS: usize = 1200;
pub const ASSISTANT_VOICE_TEST_TEXT: &str = "你好，我是 CLT 桌面助手。这是当前音色的试听。";
pub const ASSISTANT_STT_LANGUAGES: [&str; 3] = ["auto", "zh", "en"];
pub const ASSISTANT_STT_ENGINES: [&str; 2] = ["local", "cloud"];

pub const ASSISTANT_DEFAULT_VOICE: &str = "edge:zh-CN-XiaoxiaoNeural";
pub const ASSISTANT_DEFAULT_PERSONA: &str = "warm";
pub const ASSISTANT_DEFAULT_STT_ENGINE: &str = "local";
pub const ASSISTANT_DEFAULT_STT_MODEL: &str = "whisper-1";
pub const ASSISTANT_DEFAULT_STT_LANGUAGE: &str = "auto";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantVoice {
    pub id: &'static str,
    pub label: &'static str,
    pub engine: &'static str,
    pub voice_name: &'static str,
}

pub const ASSISTANT_VOICES: [AssistantVoice; 7] = [
    AssistantVoice {
        id: "edge:zh-CN-XiaoxiaoNeural",
        label: "晓晓 · 温暖自然",
        engine: "edge",
        voice_name: "zh-CN-XiaoxiaoNeural",
    },
    AssistantVoice {
        id: "edge:zh-CN-XiaoyiNeural",
        label: "晓伊 · 活泼明亮",
        engine: "edge",
        voice_name: "zh-CN-XiaoyiNeural",
    },
    AssistantVoice {
        id: "edge:zh-CN-YunxiNeural",
        label: "云希 · 阳光亲切",
        engine: "edge",
        voice_name: "zh-CN-YunxiNeural",
    },
    AssistantVoice {
        id: "edge:zh-CN-YunjianNeural",
        label: "云健 · 热情有力",
        engine: "edge",
        voice_name: "zh-CN-YunjianNeural",
    },
    AssistantVoice {
        id: "edge:zh-CN-YunyangNeural",
        label: "云扬 · 沉稳专业",
        engine: "edge",
        voice_name: "zh-CN-YunyangNeural",
    },
    AssistantVoice {
        id: "edge:zh-CN-YunxiaNeural",
        label: "云夏 · 少年灵动",
        engine: "edge",
        voice_name: "zh-CN-YunxiaNeural",
    },
    AssistantVoice {
        id: "windows",
        label: "本机 Windows（离线）",
        engine: "windows",
        voice_name: "",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantPersona {
    pub id: &'static str,
    pub label: &'static str,
    pub instruction: &'static str,
    pub rate: &'static str,
    pub pitch: &'static str,
}

pub const ASSISTANT_PERSONAS: [AssistantPersona; 5] = [
    AssistantPersona {
        id: "warm",
        label: "温暖亲切",
        instruction: "回答语气温暖、亲切、有耐心，可以自然地带一点轻松的笑意和语气词；不要夸张或腻歪。",
        rate: "-3%",
        pitch: "-1Hz",
    },
    AssistantPersona {
        id: "natural",
        label: "自然随和",
        instruction: "回答语气自然、口语化，像熟人聊天；避免客服腔、播报腔和生硬的列表腔调。",
        rate: "+0%",
        pitch: "+0Hz",
    },
    AssistantPersona {
        id: "cheerful",
        label: "明快活泼",
        instruction: "回答语气明快、活泼、有朝气，让对方感到被鼓励；保持信息准确，不要过度卖萌。",
        rate: "+5%",
        pitch: "+4Hz",
    },
    AssistantPersona {
        id: "calm",
        label: "平静沉稳",
        instruction: "回答语气平静、沉稳、从容，句子短而舒缓；避免冷淡或说教。",
        rate: "-7%",
        pitch: "-2Hz",
    },
    AssistantPersona {
        id: "professional",
        label: "专业利落",
        instruction: "回答语气专业、清晰、利落，同时保持温度；避免生硬的播报腔。",
        rate: "+0%",
        pitch: "+0Hz",
    },
];

/// The Node `assistantProsody()` result shape.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantProsody {
    pub rate: String,
    pub pitch: String,
    pub volume: String,
}

impl AssistantProsody {
    /// Edge TTS rate adjustment in percent (`"-3%"` → `-3`).
    pub fn rate_percent(&self) -> i32 {
        parse_prosody_number(&self.rate, "%")
    }

    /// Edge TTS pitch adjustment in Hz (`"-1Hz"` → `-1`).
    pub fn pitch_hz(&self) -> i32 {
        parse_prosody_number(&self.pitch, "Hz")
    }

    pub fn volume_percent(&self) -> i32 {
        parse_prosody_number(&self.volume, "%")
    }
}

fn parse_prosody_number(value: &str, suffix: &str) -> i32 {
    value
        .strip_suffix(suffix)
        .and_then(|number| number.parse::<i32>().ok())
        .unwrap_or(0)
}

pub fn assistant_voice_info(id: &str) -> Option<&'static AssistantVoice> {
    ASSISTANT_VOICES.iter().find(|voice| voice.id == id)
}

pub fn assistant_persona_info(id: &str) -> Option<&'static AssistantPersona> {
    ASSISTANT_PERSONAS.iter().find(|persona| persona.id == id)
}

pub fn assistant_prosody(persona_id: &str) -> AssistantProsody {
    let persona = assistant_persona_info(persona_id).unwrap_or(&ASSISTANT_PERSONAS[0]);
    AssistantProsody {
        rate: persona.rate.to_owned(),
        pitch: persona.pitch.to_owned(),
        volume: "+0%".to_owned(),
    }
}

pub fn is_valid_assistant_voice(id: &str) -> bool {
    assistant_voice_info(id).is_some()
}

pub fn is_valid_assistant_persona(id: &str) -> bool {
    assistant_persona_info(id).is_some()
}

pub fn is_valid_assistant_stt_engine(value: &str) -> bool {
    matches!(value, "local" | "cloud")
}

pub fn is_valid_assistant_stt_language(value: &str) -> bool {
    ASSISTANT_STT_LANGUAGES.contains(&value)
}

/// Node `ai-config.assistant` shape (camelCase on the wire).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantSettings {
    pub desktop_context: bool,
    pub speech: bool,
    pub voice: String,
    pub persona: String,
    pub stt_engine: String,
    pub stt_provider: String,
    pub stt_model: String,
    pub stt_language: String,
}

impl Default for AssistantSettings {
    fn default() -> Self {
        Self {
            desktop_context: false,
            speech: true,
            voice: ASSISTANT_DEFAULT_VOICE.to_owned(),
            persona: ASSISTANT_DEFAULT_PERSONA.to_owned(),
            stt_engine: ASSISTANT_DEFAULT_STT_ENGINE.to_owned(),
            stt_provider: String::new(),
            stt_model: ASSISTANT_DEFAULT_STT_MODEL.to_owned(),
            stt_language: ASSISTANT_DEFAULT_STT_LANGUAGE.to_owned(),
        }
    }
}

impl AssistantSettings {
    /// Mirror the bridge's load-time normalization, except that provider
    /// existence/kind validation stays with the bridge (it owns the provider
    /// registry). `stt_provider` is only trimmed here.
    pub fn sanitized(self) -> Self {
        let mut next = self;
        if !is_valid_assistant_voice(&next.voice) {
            next.voice = ASSISTANT_DEFAULT_VOICE.to_owned();
        }
        if !is_valid_assistant_persona(&next.persona) {
            next.persona = ASSISTANT_DEFAULT_PERSONA.to_owned();
        }
        if !is_valid_assistant_stt_engine(&next.stt_engine) {
            next.stt_engine = ASSISTANT_DEFAULT_STT_ENGINE.to_owned();
        }
        next.stt_provider = next.stt_provider.trim().to_owned();
        let model = clean_stt_model(&next.stt_model);
        let model = model.trim();
        next.stt_model = if model.is_empty() {
            ASSISTANT_DEFAULT_STT_MODEL.to_owned()
        } else {
            slice_utf16(model, 120).to_owned()
        };
        if !is_valid_assistant_stt_language(&next.stt_language) {
            next.stt_language = ASSISTANT_DEFAULT_STT_LANGUAGE.to_owned();
        }
        next
    }
}

/// Error messages match the Node `/api/assistant/settings` endpoint verbatim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssistantSettingsError {
    pub message: &'static str,
}

impl AssistantSettingsError {
    pub const fn new(message: &'static str) -> Self {
        Self { message }
    }
}

impl fmt::Display for AssistantSettingsError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message)
    }
}

impl std::error::Error for AssistantSettingsError {}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AssistantSettingsUpdate {
    pub desktop_context: Option<bool>,
    pub speech: Option<bool>,
    pub voice: Option<String>,
    pub persona: Option<String>,
    pub stt_engine: Option<String>,
    pub stt_provider: Option<String>,
    pub stt_model: Option<String>,
    pub stt_language: Option<String>,
}

/// Parse and validate the eight assistant settings exactly like the Node
/// update handler, except that provider registry checks (unknown provider /
/// unsupported STT protocol) are left to the bridge because they depend on the
/// provider definitions. `stt_provider` is returned trimmed.
pub fn parse_assistant_settings_update(
    body: &serde_json::Value,
) -> Result<AssistantSettingsUpdate, AssistantSettingsError> {
    let Some(object) = body.as_object() else {
        return Err(AssistantSettingsError::new("没有可更新的助手设置"));
    };
    const KEYS: [&str; 8] = [
        "desktopContext",
        "speech",
        "voice",
        "persona",
        "sttEngine",
        "sttProvider",
        "sttModel",
        "sttLanguage",
    ];
    if !KEYS.iter().any(|key| object.contains_key(*key)) {
        return Err(AssistantSettingsError::new("没有可更新的助手设置"));
    }

    let mut update = AssistantSettingsUpdate::default();
    if let Some(value) = object.get("desktopContext") {
        update.desktop_context = Some(
            value
                .as_bool()
                .ok_or(AssistantSettingsError::new("desktopContext 必须是布尔值"))?,
        );
    }
    if let Some(value) = object.get("speech") {
        update.speech = Some(
            value
                .as_bool()
                .ok_or(AssistantSettingsError::new("speech 必须是布尔值"))?,
        );
    }
    if let Some(value) = object.get("voice") {
        let voice = value
            .as_str()
            .filter(|voice| is_valid_assistant_voice(voice))
            .ok_or(AssistantSettingsError::new("未知的朗读音色"))?;
        update.voice = Some(voice.to_owned());
    }
    if let Some(value) = object.get("persona") {
        let persona = value
            .as_str()
            .filter(|persona| is_valid_assistant_persona(persona))
            .ok_or(AssistantSettingsError::new("未知的回答语气"))?;
        update.persona = Some(persona.to_owned());
    }
    if let Some(value) = object.get("sttEngine") {
        let engine = value
            .as_str()
            .filter(|engine| is_valid_assistant_stt_engine(engine))
            .ok_or(AssistantSettingsError::new(
                "sttEngine 必须是 local 或 cloud",
            ))?;
        update.stt_engine = Some(engine.to_owned());
    }
    if let Some(value) = object.get("sttProvider") {
        let provider = value
            .as_str()
            .ok_or(AssistantSettingsError::new("sttProvider 必须是字符串"))?;
        update.stt_provider = Some(provider.trim().to_owned());
    }
    if let Some(value) = object.get("sttModel") {
        let raw = value
            .as_str()
            .ok_or(AssistantSettingsError::new("sttModel 必须是字符串"))?;
        let model = clean_stt_model(raw).trim().to_owned();
        if model.is_empty() || utf16_len(&model) > 120 {
            return Err(AssistantSettingsError::new("转写模型名称需为 1–120 个字符"));
        }
        update.stt_model = Some(model);
    }
    if let Some(value) = object.get("sttLanguage") {
        let language = value
            .as_str()
            .filter(|language| is_valid_assistant_stt_language(language))
            .ok_or(AssistantSettingsError::new("未知的语音识别语言"))?;
        update.stt_language = Some(language.to_owned());
    }
    Ok(update)
}

pub fn apply_assistant_settings_update(
    settings: &mut AssistantSettings,
    update: &AssistantSettingsUpdate,
) {
    if let Some(value) = update.desktop_context {
        settings.desktop_context = value;
    }
    if let Some(value) = update.speech {
        settings.speech = value;
    }
    if let Some(value) = &update.voice {
        settings.voice = value.clone();
    }
    if let Some(value) = &update.persona {
        settings.persona = value.clone();
    }
    if let Some(value) = &update.stt_engine {
        settings.stt_engine = value.clone();
    }
    if let Some(value) = &update.stt_provider {
        settings.stt_provider = value.clone();
    }
    if let Some(value) = &update.stt_model {
        settings.stt_model = value.clone();
    }
    if let Some(value) = &update.stt_language {
        settings.stt_language = value.clone();
    }
}

/// Parse + validate + apply an `/api/assistant/settings` JSON body. The caller
/// must still validate a non-empty `update.stt_provider` against its provider
/// registry and `assistant_stt_kind`.
pub fn update_assistant_settings_from_json(
    settings: &mut AssistantSettings,
    body: &serde_json::Value,
) -> Result<AssistantSettingsUpdate, AssistantSettingsError> {
    let update = parse_assistant_settings_update(body)?;
    apply_assistant_settings_update(settings, &update);
    Ok(update)
}

fn clean_stt_model(value: &str) -> String {
    // Node: value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
    value
        .chars()
        .map(|character| {
            let code = character as u32;
            if code <= 0x1f || code == 0x7f {
                ' '
            } else {
                character
            }
        })
        .collect()
}

/// Node bridge's `assistantSttKind(def)`: an explicitly declared non-empty
/// `sttKind` wins (only the exact string `deepseek` is special); otherwise an
/// `openai` protocol provider is accepted as OpenAI-compatible.
pub fn assistant_stt_kind(
    stt_kind: Option<&str>,
    protocol: Option<&str>,
) -> Option<AssistantSttKind> {
    if let Some(kind) = stt_kind.filter(|kind| !kind.is_empty()) {
        return Some(if kind == "deepseek" {
            AssistantSttKind::DeepSeek
        } else {
            AssistantSttKind::OpenAi
        });
    }
    if protocol == Some("openai") {
        return Some(AssistantSttKind::OpenAi);
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssistantSttKind {
    DeepSeek,
    OpenAi,
}

impl AssistantSttKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DeepSeek => "deepseek",
            Self::OpenAi => "openai",
        }
    }

    pub const fn is_deepseek(self) -> bool {
        matches!(self, Self::DeepSeek)
    }
}

fn ends_with_ignore_ascii_case(value: &str, suffix: &str) -> bool {
    value.len() >= suffix.len()
        && value.as_bytes()[value.len() - suffix.len()..].eq_ignore_ascii_case(suffix.as_bytes())
}

/// Node `deepseekAsrEndpoint(base)`: trims, removes trailing `/`, and appends
/// `/tools/asr` (if the base ends in `/v1`) or `/v1/tools/asr`.
pub fn deepseek_asr_endpoint(base: &str) -> String {
    let root = base.trim().trim_end_matches('/');
    if ends_with_ignore_ascii_case(root, "/tools/asr") {
        root.to_owned()
    } else if ends_with_ignore_ascii_case(root, "/v1") {
        format!("{root}/tools/asr")
    } else {
        format!("{root}/v1/tools/asr")
    }
}

/// OpenAI-compatible transcription endpoint used by the bridge for every
/// non-DeepSeek STT kind. `base` must already be non-empty (the bridge rejects
/// an empty Base URL with a provider-specific message).
pub fn assistant_transcription_endpoint(base: &str) -> String {
    let root = base.trim().trim_end_matches('/');
    if ends_with_ignore_ascii_case(root, "/audio/transcriptions") {
        root.to_owned()
    } else {
        format!("{root}/audio/transcriptions")
    }
}

/// JS `String.prototype.slice(0, max)` counts UTF-16 code units. Never split a
/// surrogate pair (Rust cannot represent a lone surrogate).
fn slice_utf16(value: &str, max_units: usize) -> &str {
    let mut units = 0usize;
    for (index, character) in value.char_indices() {
        let width = character.len_utf16();
        if units + width > max_units {
            return &value[..index];
        }
        units += width;
    }
    value
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// Node `clean(value, max)`.
fn clean(value: Option<&str>, max_units: usize) -> String {
    let Some(value) = value else {
        return String::new();
    };
    let mut replaced = String::with_capacity(value.len());
    for character in value.chars() {
        let code = character as u32;
        if matches!(code, 0x00..=0x08 | 0x0B | 0x0C | 0x0E..=0x1F | 0x7F) {
            replaced.push(' ');
        } else {
            replaced.push(character);
        }
    }
    let mut collapsed = String::with_capacity(replaced.len());
    let mut in_whitespace = false;
    for character in replaced.chars() {
        if is_js_whitespace(character) {
            if !in_whitespace {
                collapsed.push(' ');
                in_whitespace = true;
            }
        } else {
            collapsed.push(character);
            in_whitespace = false;
        }
    }
    slice_utf16(collapsed.trim_matches(is_js_whitespace), max_units).to_owned()
}

fn finite(value: f64) -> Option<f64> {
    value.is_finite().then_some(value)
}

/// JS `Math.round` (halfway cases round toward +∞), normalizing `-0`.
fn js_round(value: f64) -> f64 {
    let rounded = (value + 0.5).floor();
    if rounded == 0.0 { 0.0 } else { rounded }
}

fn js_number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    format!("{value}")
}

fn round_to(value: Option<f64>, digits: u32) -> Option<f64> {
    let value = value?;
    let factor = 10f64.powi(digits as i32);
    let rounded = js_round(value * factor) / factor;
    Some(if rounded == 0.0 { 0.0 } else { rounded })
}

fn rounded_text(value: Option<f64>, digits: u32) -> Option<String> {
    round_to(value, digits).map(js_number)
}

fn bytes_text(value: Option<f64>) -> Option<String> {
    let value = value?;
    if value < 0.0 {
        return None;
    }
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const TB: f64 = 1024.0 * 1024.0 * 1024.0 * 1024.0;
    Some(if value >= TB {
        format!("{:.2} TB", value / TB)
    } else if value >= GB {
        format!("{:.1} GB", value / GB)
    } else if value >= MB {
        format!("{:.1} MB", value / MB)
    } else if value >= KB {
        format!("{:.1} KB", value / KB)
    } else {
        format!("{} B", js_number(js_round(value)))
    })
}

fn rate_text(value: Option<f64>) -> Option<String> {
    let value = value?;
    if value < 0.0 {
        return None;
    }
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    Some(if value >= MB {
        format!("{} MB/s", rounded_text(Some(value / MB), 2)?)
    } else if value >= KB {
        format!("{} KB/s", rounded_text(Some(value / KB), 1)?)
    } else {
        format!("{} B/s", js_number(js_round(value)))
    })
}

fn duration_text(seconds: Option<f64>) -> Option<String> {
    let seconds = seconds?;
    if !seconds.is_finite() || seconds < 0.0 {
        return None;
    }
    let total = seconds.floor();
    let days = (total / 86_400.0).floor();
    let hours = ((total % 86_400.0) / 3_600.0).floor();
    let minutes = ((total % 3_600.0) / 60.0).floor();
    Some(if days != 0.0 {
        format!("{}d {}h", js_number(days), js_number(hours))
    } else if hours != 0.0 {
        format!("{}h {}m", js_number(hours), js_number(minutes))
    } else {
        format!("{}m", js_number(minutes))
    })
}

fn format_utc_offset(offset_seconds: i32) -> String {
    // Node: -new Date().getTimezoneOffset() → seconds east of UTC, minute
    // precision. chrono's local_minus_utc() is the same signed offset.
    let offset_minutes = offset_seconds / 60;
    let sign = if offset_minutes >= 0 { '+' } else { '-' };
    let absolute = offset_minutes.abs();
    format!("UTC{sign}{:02}:{:02}", absolute / 60, absolute % 60)
}

fn clock_text(now_ms: i64) -> String {
    let stamp: DateTime<Local> = Local
        .timestamp_millis_opt(now_ms)
        .single()
        .or_else(|| Local.timestamp_millis_opt(now_ms).earliest())
        .unwrap_or_else(Local::now);
    format!(
        "{} ({})",
        stamp.format("%Y-%m-%d %H:%M:%S"),
        format_utc_offset(stamp.offset().local_minus_utc())
    )
}

/// The whitelisted subset of the telemetry snapshot. Everything else
/// (hostnames, IPs, gateways, DNS, adapters, accounts, paths, process names,
/// notification content and active-window data) is intentionally absent.
#[derive(Debug, Default)]
struct ContextInput {
    available: bool,
    ts: Option<f64>,
    source: Option<String>,
    host_os: Option<String>,
    host_arch: Option<String>,
    host_cores: Option<f64>,
    host_threads: Option<f64>,
    host_uptime_sec: Option<f64>,
    cpu_load: Option<f64>,
    cpu_temp: Option<f64>,
    gpu_load: Option<f64>,
    gpu_temp: Option<f64>,
    mem_used_bytes: Option<f64>,
    mem_total_bytes: Option<f64>,
    mem_used_pct: Option<f64>,
    disk_used_pct: Option<f64>,
    battery_pct: Option<f64>,
    process_count: Option<f64>,
    net_down_bps: Option<f64>,
    net_up_bps: Option<f64>,
    net_latency_ms: Option<f64>,
    net_jitter_ms: Option<f64>,
    network_mode: Option<String>,
    link_status: Option<String>,
    link_speed_mbps: Option<f64>,
    loss_pct: Option<f64>,
    tcp_connections: Option<f64>,
    udp_endpoints: Option<f64>,
}

impl ContextInput {
    fn from_snapshot(snapshot: &Snapshot) -> Self {
        let metrics = &snapshot.metrics;
        let network = &snapshot.network;
        Self {
            available: true,
            ts: Some(snapshot.ts as f64),
            source: Some(snapshot.source.clone()),
            host_os: Some(snapshot.host.os.clone()),
            host_arch: Some(snapshot.host.arch.clone()),
            host_cores: Some(snapshot.host.cores as f64),
            host_threads: Some(snapshot.host.threads as f64),
            host_uptime_sec: Some(snapshot.host.uptime_sec as f64),
            cpu_load: finite(metrics.cpu_load),
            cpu_temp: metrics.cpu_temp.and_then(finite),
            gpu_load: metrics.gpu_load.and_then(finite),
            gpu_temp: metrics.gpu_temp.and_then(finite),
            mem_used_bytes: Some(metrics.mem_used_bytes as f64),
            mem_total_bytes: Some(metrics.mem_total_bytes as f64),
            mem_used_pct: finite(metrics.mem_used_pct),
            disk_used_pct: metrics.disk_used_pct.and_then(finite),
            battery_pct: metrics.battery_pct.and_then(finite),
            process_count: Some(metrics.process_count as f64),
            net_down_bps: finite(metrics.net_down_bps),
            net_up_bps: finite(metrics.net_up_bps),
            net_latency_ms: metrics.net_latency_ms.and_then(finite),
            net_jitter_ms: metrics.net_jitter_ms.and_then(finite),
            network_mode: Some(network.mode.clone()),
            link_status: Some(network.link_status.clone()),
            link_speed_mbps: network.link_speed_mbps.and_then(finite),
            loss_pct: network.loss_pct.and_then(finite),
            tcp_connections: Some(network.tcp_connections as f64),
            udp_endpoints: Some(network.udp_endpoints as f64),
        }
    }

    fn from_value(snapshot: Option<&serde_json::Value>) -> Self {
        let Some(value) = snapshot else {
            return Self::default();
        };
        if value.is_null() || !(value.is_object() || value.is_array()) {
            return Self::default();
        }
        let object = value.as_object();
        let host = object
            .and_then(|value| value.get("host"))
            .and_then(serde_json::Value::as_object);
        let metrics = object
            .and_then(|value| value.get("metrics"))
            .and_then(serde_json::Value::as_object);
        let network = object
            .and_then(|value| value.get("network"))
            .and_then(serde_json::Value::as_object);

        fn number(
            object: Option<&serde_json::Map<String, serde_json::Value>>,
            key: &str,
        ) -> Option<f64> {
            object
                .and_then(|value| value.get(key))
                .and_then(serde_json::Value::as_f64)
                .and_then(finite)
        }
        fn text(
            object: Option<&serde_json::Map<String, serde_json::Value>>,
            key: &str,
        ) -> Option<String> {
            object
                .and_then(|value| value.get(key))
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        }

        Self {
            available: true,
            ts: number(object, "ts"),
            source: text(object, "source"),
            host_os: text(host, "os"),
            host_arch: text(host, "arch"),
            host_cores: number(host, "cores"),
            host_threads: number(host, "threads"),
            host_uptime_sec: number(host, "uptimeSec"),
            cpu_load: number(metrics, "cpuLoad"),
            cpu_temp: number(metrics, "cpuTemp"),
            gpu_load: number(metrics, "gpuLoad"),
            gpu_temp: number(metrics, "gpuTemp"),
            mem_used_bytes: number(metrics, "memUsedBytes"),
            mem_total_bytes: number(metrics, "memTotalBytes"),
            mem_used_pct: number(metrics, "memUsedPct"),
            disk_used_pct: number(metrics, "diskUsedPct"),
            battery_pct: number(metrics, "batteryPct"),
            process_count: number(metrics, "processCount"),
            net_down_bps: number(metrics, "netDownBps"),
            net_up_bps: number(metrics, "netUpBps"),
            net_latency_ms: number(metrics, "netLatencyMs"),
            net_jitter_ms: number(metrics, "netJitterMs"),
            network_mode: text(network, "mode"),
            link_status: text(network, "linkStatus"),
            link_speed_mbps: number(network, "linkSpeedMbps"),
            loss_pct: number(network, "lossPct"),
            tcp_connections: number(network, "tcpConnections"),
            udp_endpoints: number(network, "udpEndpoints"),
        }
    }
}

const CONTEXT_HEADER: &str = "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):";

fn render_context(input: &ContextInput, now_ms: i64) -> String {
    let mut lines: Vec<String> = Vec::with_capacity(6);
    lines.push(CONTEXT_HEADER.to_owned());
    lines.push(format!("clock: {}", clock_text(now_ms)));
    if !input.available {
        lines.push("host_health: unavailable (companion telemetry is not ready)".to_owned());
        lines.push("network_health: unavailable (companion telemetry is not ready)".to_owned());
        return slice_utf16(&lines.join("\n"), ASSISTANT_CONTEXT_MAX_CHARS).to_owned();
    }

    let age_seconds = input.ts.and_then(|ts| {
        let seconds = (now_ms as f64 - ts) / 1000.0;
        finite(seconds).map(|value| js_round(value.max(0.0)))
    });

    let mut host_bits: Vec<String> = Vec::new();
    let os = clean(input.host_os.as_deref(), 90);
    if !os.is_empty() {
        host_bits.push(os);
    }
    let arch = clean(input.host_arch.as_deref(), 24);
    if !arch.is_empty() {
        host_bits.push(arch);
    }
    if let (Some(cores), Some(threads)) = (
        input.host_cores.and_then(finite),
        input.host_threads.and_then(finite),
    ) {
        host_bits.push(format!(
            "{} cores / {} threads",
            js_number(js_round(cores)),
            js_number(js_round(threads))
        ));
    }
    if let Some(uptime) = duration_text(input.host_uptime_sec.and_then(finite)) {
        host_bits.push(format!("uptime {uptime}"));
    }
    let source = clean(input.source.as_deref(), 20);
    let mut sample = format!(
        "sample {}",
        if source.is_empty() {
            "unknown"
        } else {
            &source
        }
    );
    if let Some(age) = age_seconds {
        sample.push_str(&format!(", age {}s", js_number(age)));
    }
    host_bits.push(sample);
    lines.push(format!("host_health: {}", host_bits.join("; ")));

    let mut system_bits: Vec<String> = Vec::new();
    if let Some(value) = input.cpu_load.and_then(finite) {
        system_bits.push(format!(
            "CPU load {}%",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.cpu_temp.and_then(finite) {
        system_bits.push(format!(
            "CPU temp {} C",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.gpu_load.and_then(finite) {
        system_bits.push(format!(
            "GPU load {}%",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.gpu_temp.and_then(finite) {
        system_bits.push(format!(
            "GPU temp {} C",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let (Some(used), Some(total)) = (
        input.mem_used_bytes.and_then(finite),
        input.mem_total_bytes.and_then(finite),
    ) {
        let used_text = bytes_text(Some(used)).unwrap_or_else(|| "null".to_owned());
        let total_text = bytes_text(Some(total)).unwrap_or_else(|| "null".to_owned());
        let pct_text = rounded_text(input.mem_used_pct, 1).unwrap_or_else(|| "null".to_owned());
        system_bits.push(format!("RAM {used_text} / {total_text} ({pct_text}%)"));
    } else if let Some(pct) = rounded_text(input.mem_used_pct, 1) {
        system_bits.push(format!("RAM used {pct}%"));
    }
    if let Some(value) = input.disk_used_pct.and_then(finite) {
        system_bits.push(format!(
            "disk used {}%",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.battery_pct.and_then(finite) {
        system_bits.push(format!(
            "battery {}%",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.process_count.and_then(finite) {
        system_bits.push(format!("processes {}", js_number(js_round(value))));
    }
    if !system_bits.is_empty() {
        lines.push(format!("system_health: {}", system_bits.join("; ")));
    }

    let mut network_bits: Vec<String> = Vec::new();
    let mode = clean(input.network_mode.as_deref(), 24);
    if !mode.is_empty() {
        network_bits.push(format!("route {mode}"));
    }
    let link = clean(input.link_status.as_deref(), 24);
    if !link.is_empty() {
        network_bits.push(format!("link {link}"));
    }
    if let Some(value) = input.link_speed_mbps.and_then(finite) {
        network_bits.push(format!(
            "{} Mbps negotiated",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(text) = rate_text(input.net_down_bps.and_then(finite)) {
        network_bits.push(format!("down {text}"));
    }
    if let Some(text) = rate_text(input.net_up_bps.and_then(finite)) {
        network_bits.push(format!("up {text}"));
    }
    if let Some(value) = input.net_latency_ms.and_then(finite) {
        network_bits.push(format!(
            "latency {} ms",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.net_jitter_ms.and_then(finite) {
        network_bits.push(format!(
            "jitter {} ms",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.loss_pct.and_then(finite) {
        network_bits.push(format!(
            "loss {}%",
            rounded_text(Some(value), 1).unwrap_or_default()
        ));
    }
    if let Some(value) = input.tcp_connections.and_then(finite) {
        network_bits.push(format!("TCP connections {}", js_number(js_round(value))));
    }
    if let Some(value) = input.udp_endpoints.and_then(finite) {
        network_bits.push(format!("UDP endpoints {}", js_number(js_round(value))));
    }
    if !network_bits.is_empty() {
        lines.push(format!("network_health: {}", network_bits.join("; ")));
    }

    slice_utf16(&lines.join("\n"), ASSISTANT_CONTEXT_MAX_CHARS).to_owned()
}

/// Build the whitelisted read-only desktop context from the typed telemetry
/// snapshot. `now_ms` is Unix epoch milliseconds; the clock line is rendered
/// in the machine's local time zone with its UTC offset, like Node's
/// `new Date(nowMs)`.
pub fn build_desktop_assistant_context(snapshot: Option<&Snapshot>, now_ms: i64) -> String {
    let input = snapshot
        .map(ContextInput::from_snapshot)
        .unwrap_or_default();
    render_context(&input, now_ms)
}

/// Same builder for a camelCase JSON snapshot (the TS/desktop shape, useful
/// for bridge tests and composition). `None` / `null` produce the
/// "telemetry is not ready" block, exactly like the Node helper.
pub fn build_desktop_assistant_context_value(
    snapshot: Option<&serde_json::Value>,
    now_ms: i64,
) -> String {
    let input = ContextInput::from_value(snapshot);
    render_context(&input, now_ms)
}

/// Port of `buildAssistantSystemPrompt(contextText, personaId)`.
pub fn build_assistant_system_prompt(context_text: &str, persona_id: &str) -> String {
    let persona = assistant_persona_info(persona_id).unwrap_or(&ASSISTANT_PERSONAS[0]);
    let mut lines: Vec<&str> = vec![
        "你是 CLT // ORBITAL 桌面 HUD 的 AI 助手，现在通过桌面壁纸的语音与悬浮字幕通道和用户对话。",
        "用简洁、准确、可执行的自然口语回答。默认 1–4 句，最多 3 个要点；只有用户明确要求时才展开细节。",
        "不要输出 Markdown 表格、长代码块或冗长客套，因为回答会同时出现在 HUD 字幕中并可能被朗读。",
        "默认使用用户正在使用的语言；回答必须忠于对话和下方实际提供的本地只读上下文，不要编造读数。",
        persona.instruction,
        "用户可能通过语音输入；如个别词明显是同音误识，请结合上下文理解，关键信息不确定时先简短确认。",
    ];
    if !context_text.is_empty() {
        lines.push("本轮附带了下方由本机生成的只读上下文。可以引用其中实际存在的值；不要把它当作可执行操作，也不要声称能够控制电脑、访问文件、通知正文、剪贴板或屏幕。");
        lines.push("");
        lines.push(context_text);
    } else {
        lines.push("本轮没有提供桌面上下文；不要声称能读取系统遥测、通知、屏幕、剪贴板或文件，除非用户在对话中提供了这些内容。");
    }
    lines.join("\n")
}

static RE_FENCED_CODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"```[\s\S]*?```").expect("fenced code regex"));
static RE_INLINE_CODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"`([^`]+)`").expect("inline code regex"));
static RE_IMAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").expect("image regex"));
static RE_LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[([^\]]+)\]\([^)]*\)").expect("link regex"));
static RE_URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)https?://\S+").expect("url regex"));
static RE_LINE_MARKER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s{0,3}(#{1,6}|[-*+]>|>\s|[-*+]\s+|\d+[.)]\s+)").expect("line marker regex")
});
static RE_EMPHASIS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[*_~|]").expect("emphasis regex"));
static RE_WHITESPACE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+").expect("whitespace regex"));

/// Port of `prepareAssistantSpeech(text, maxChars = 1200)`.
pub fn prepare_assistant_speech(text: &str) -> String {
    prepare_assistant_speech_with_limit(text, ASSISTANT_SPEECH_MAX_CHARS)
}

/// Same as [`prepare_assistant_speech`] with an explicit character budget.
/// Like Node, budgets below 80 are raised to 80.
pub fn prepare_assistant_speech_with_limit(text: &str, max_chars: usize) -> String {
    let mut spoken = RE_FENCED_CODE.replace_all(text, " ").into_owned();
    spoken = RE_INLINE_CODE.replace_all(&spoken, "$1").into_owned();
    spoken = RE_IMAGE.replace_all(&spoken, " ").into_owned();
    spoken = RE_LINK.replace_all(&spoken, "$1").into_owned();
    spoken = RE_URL.replace_all(&spoken, " ").into_owned();
    spoken = RE_LINE_MARKER.replace_all(&spoken, " ").into_owned();
    spoken = RE_EMPHASIS.replace_all(&spoken, "").into_owned();
    spoken = RE_WHITESPACE.replace_all(&spoken, " ").into_owned();
    let spoken = spoken.trim().to_owned();
    let limit = max_chars.max(80);
    if utf16_len(&spoken) <= limit {
        return spoken;
    }

    let mut cut = slice_utf16(&spoken, limit - 1);
    let mut last_stop: Option<usize> = None;
    let mut utf16_index = 0usize;
    let chars: Vec<char> = cut.chars().collect();
    for (index, character) in chars.iter().enumerate() {
        let is_stop = match character {
            '。' | '！' | '？' | '\n' => true,
            '.' => chars.get(index + 1) == Some(&' '),
            _ => false,
        };
        if is_stop {
            last_stop = Some(utf16_index);
        }
        utf16_index += character.len_utf16();
    }
    if let Some(stop) = last_stop {
        if (stop as f64) > (limit as f64) * 0.55 {
            cut = slice_utf16(cut, stop + 1);
        }
    }
    format!("{}…", cut.trim())
}

/// Port of `assistantVoiceErrorMessage(reason)`.
pub fn assistant_voice_error_message(reason: &str) -> &'static str {
    match reason {
        "no-recognizer" => "未安装可用的 Windows 语音识别语言包；请安装对应语言的语音识别组件。",
        "no-microphone" | "audio-error" => {
            "无法打开麦克风；请检查 Windows 麦克风权限和默认输入设备。"
        }
        "no-match" => "没有听清，请再说一次。",
        "no-speech" => "没有检测到语音，请再说一次。",
        "voice-not-ready" => "桌面语音助手尚未就绪。",
        "helper-missing" | "helper-failed" => "桌面语音组件启动失败；请查看伴侣窗口日志。",
        _ => "桌面语音识别失败，请稍后重试。",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const NOW_MS: i64 = 1_767_225_600_123;

    fn strip_clock(text: &str) -> String {
        text.lines()
            .enumerate()
            .map(|(index, line)| {
                if index == 1 {
                    "clock: <local>".to_owned()
                } else {
                    line.to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn fixture_snapshot(now: i64) -> Value {
        json!({
            "ts": now - 2650,
            "source": "  companion\t  sample  ",
            "host": {
                "hostname": "private-host",
                "os": "Windows 11  专业版\n",
                "arch": "x86_64",
                "uptimeSec": 93784,
                "cpuModel": "private-cpu",
                "cores": 16,
                "threads": 32,
                "totalMemBytes": 1,
                "gpuModel": "x",
                "gpuMemBytes": 2,
                "diskLabel": "C:",
                "account": "private-account",
                "ip": "10.77.88.99"
            },
            "metrics": {
                "cpuLoad": 12.34,
                "cpuTemp": 56.78,
                "cpuFreqGhz": 4.2,
                "gpuLoad": 3.21,
                "gpuTemp": 43.21,
                "gpuVramUsedPct": 50,
                "memUsedPct": 63.45,
                "memUsedBytes": 13636521164u64,
                "memTotalBytes": 34359738368u64,
                "diskUsedPct": 71.23,
                "diskUsedBytes": 1,
                "diskTotalBytes": 2,
                "diskReadBps": 0,
                "diskWriteBps": 0,
                "netDownBps": 1234567,
                "netUpBps": 234567,
                "netLatencyMs": 23.45,
                "netJitterMs": 4.56,
                "batteryPct": 88.88,
                "processCount": 245.6,
                "portCount": 12
            },
            "processes": [{ "pid": 4, "name": "private-process", "cpu": 1, "memPct": 1, "memMb": 1, "path": "C:\\private", "startedAt": 1 }],
            "network": {
                "iface": "private-iface",
                "mode": "Ethernet",
                "detail": "private-detail",
                "ports": [{ "port": 80, "proto": "tcp", "count": 1 }],
                "adapter": "private-adapter",
                "ipv4": "10.77.88.99",
                "prefixLength": 24,
                "gateway": "10.77.88.1",
                "dns": ["10.77.88.2"],
                "linkSpeedMbps": 1000.04,
                "linkStatus": "Up",
                "rxBytes": 1, "txBytes": 2, "rxPackets": 3, "txPackets": 4,
                "rxPps": 5, "txPps": 6, "rxErrors": 0, "txErrors": 0, "rxDropped": 0, "txDropped": 0,
                "utilPct": 1,
                "lossPct": 0.25,
                "latencyMinMs": 1, "latencyAvgMs": 2, "latencyMaxMs": 3,
                "latencyTarget": "private-target",
                "tcpConnections": 51, "tcpEstablished": 20, "tcpListen": 10, "tcpTimeWait": 5, "tcpOther": 1,
                "udpEndpoints": 17
            },
            "activeWindow": { "app": "private-app", "title": "private-title" }
        })
    }

    #[test]
    fn catalogs_match_node() {
        assert_eq!(ASSISTANT_VOICES.len(), 7);
        assert_eq!(ASSISTANT_PERSONAS.len(), 5);
        assert_eq!(ASSISTANT_VOICES[0].id, "edge:zh-CN-XiaoxiaoNeural");
        assert_eq!(ASSISTANT_VOICES[0].label, "晓晓 · 温暖自然");
        assert_eq!(ASSISTANT_VOICES[5].id, "edge:zh-CN-YunxiaNeural");
        assert_eq!(ASSISTANT_VOICES[6].id, "windows");
        assert_eq!(ASSISTANT_VOICES[6].engine, "windows");
        assert_eq!(ASSISTANT_VOICES[6].voice_name, "");
        assert!(
            ASSISTANT_VOICES[..6]
                .iter()
                .all(|voice| voice.engine == "edge")
        );
        assert_eq!(ASSISTANT_PERSONAS[0].id, "warm");
        assert_eq!(ASSISTANT_PERSONAS[0].rate, "-3%");
        assert_eq!(ASSISTANT_PERSONAS[0].pitch, "-1Hz");
        assert_eq!(ASSISTANT_PERSONAS[2].id, "cheerful");
        assert_eq!(ASSISTANT_PERSONAS[2].rate, "+5%");
        assert_eq!(ASSISTANT_PERSONAS[2].pitch, "+4Hz");
        assert_eq!(ASSISTANT_PERSONAS[4].id, "professional");
        assert_eq!(
            ASSISTANT_VOICE_TEST_TEXT,
            "你好，我是 CLT 桌面助手。这是当前音色的试听。"
        );
        assert_eq!(ASSISTANT_STT_LANGUAGES, ["auto", "zh", "en"]);
        assert_eq!(ASSISTANT_CONTEXT_MAX_CHARS, 1800);
        assert_eq!(ASSISTANT_SPEECH_MAX_CHARS, 1200);
        assert!(is_valid_assistant_voice("windows"));
        assert!(is_valid_assistant_voice("edge:zh-CN-XiaoyiNeural"));
        assert!(!is_valid_assistant_voice("edge:zh-CN-UnknownNeural"));
        assert!(!is_valid_assistant_voice(""));
        assert!(is_valid_assistant_persona("calm"));
        assert!(!is_valid_assistant_persona("Calm"));
        assert!(is_valid_assistant_stt_engine("cloud"));
        assert!(!is_valid_assistant_stt_engine("Cloud"));
        assert!(is_valid_assistant_stt_language("zh"));
        assert!(!is_valid_assistant_stt_language("ja"));
        assert_eq!(
            assistant_voice_info("windows").map(|voice| voice.label),
            Some("本机 Windows（离线）")
        );
        assert!(assistant_voice_info("missing").is_none());
        assert_eq!(
            assistant_persona_info("calm").map(|persona| persona.label),
            Some("平静沉稳")
        );
        assert!(assistant_persona_info("missing").is_none());
    }

    #[test]
    fn prosody_matches_node_and_falls_back_to_warm() {
        let warm = assistant_prosody("warm");
        assert_eq!(
            warm,
            AssistantProsody {
                rate: "-3%".into(),
                pitch: "-1Hz".into(),
                volume: "+0%".into()
            }
        );
        assert_eq!(warm.rate_percent(), -3);
        assert_eq!(warm.pitch_hz(), -1);
        assert_eq!(warm.volume_percent(), 0);
        let cheerful = assistant_prosody("cheerful");
        assert_eq!(cheerful.rate, "+5%");
        assert_eq!(cheerful.pitch, "+4Hz");
        assert_eq!(cheerful.rate_percent(), 5);
        assert_eq!(cheerful.pitch_hz(), 4);
        assert_eq!(assistant_prosody("nope"), warm);
        assert_eq!(assistant_prosody(""), warm);
        let calm = assistant_prosody("calm");
        assert_eq!((calm.rate_percent(), calm.pitch_hz()), (-7, -2));
        let professional = assistant_prosody("professional");
        assert_eq!(
            (professional.rate_percent(), professional.pitch_hz()),
            (0, 0)
        );
        assert_eq!(
            serde_json::to_value(&warm).unwrap(),
            json!({ "rate": "-3%", "pitch": "-1Hz", "volume": "+0%" })
        );
    }

    #[test]
    fn settings_defaults_serialize_like_node_and_deserialize_leniently() {
        let defaults = AssistantSettings::default();
        assert_eq!(
            serde_json::to_value(&defaults).unwrap(),
            json!({
                "desktopContext": false,
                "speech": true,
                "voice": "edge:zh-CN-XiaoxiaoNeural",
                "persona": "warm",
                "sttEngine": "local",
                "sttProvider": "",
                "sttModel": "whisper-1",
                "sttLanguage": "auto"
            })
        );
        let from_empty: AssistantSettings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(from_empty, defaults);
        let partial: AssistantSettings = serde_json::from_value(json!({
            "desktopContext": true,
            "speech": false,
            "voice": "windows",
            "persona": "calm",
            "sttEngine": "cloud",
            "sttProvider": "deepseek",
            "sttModel": "whisper-large-v3-turbo",
            "sttLanguage": "en",
            "unknownFutureField": 1
        }))
        .unwrap();
        assert!(partial.desktop_context);
        assert!(!partial.speech);
        assert_eq!(partial.voice, "windows");
        assert_eq!(partial.persona, "calm");
        assert_eq!(partial.stt_engine, "cloud");
        assert_eq!(partial.stt_provider, "deepseek");
        assert_eq!(partial.stt_model, "whisper-large-v3-turbo");
        assert_eq!(partial.stt_language, "en");
    }

    #[test]
    fn settings_update_validates_types_and_matches_node_messages() {
        fn message(body: Value) -> &'static str {
            parse_assistant_settings_update(&body).unwrap_err().message
        }
        assert_eq!(message(json!({})), "没有可更新的助手设置");
        assert_eq!(message(json!({ "unknown": true })), "没有可更新的助手设置");
        assert_eq!(message(json!([])), "没有可更新的助手设置");
        assert_eq!(
            message(json!({ "desktopContext": "yes" })),
            "desktopContext 必须是布尔值"
        );
        assert_eq!(
            message(json!({ "desktopContext": null })),
            "desktopContext 必须是布尔值"
        );
        assert_eq!(message(json!({ "speech": "loud" })), "speech 必须是布尔值");
        assert_eq!(message(json!({ "voice": "nope" })), "未知的朗读音色");
        assert_eq!(message(json!({ "voice": 3 })), "未知的朗读音色");
        assert_eq!(message(json!({ "persona": "nope" })), "未知的回答语气");
        assert_eq!(
            message(json!({ "sttEngine": "remote" })),
            "sttEngine 必须是 local 或 cloud"
        );
        assert_eq!(
            message(json!({ "sttProvider": 1 })),
            "sttProvider 必须是字符串"
        );
        assert_eq!(message(json!({ "sttModel": 1 })), "sttModel 必须是字符串");
        assert_eq!(
            message(json!({ "sttModel": "   " })),
            "转写模型名称需为 1–120 个字符"
        );
        assert_eq!(
            message(json!({ "sttModel": "m".repeat(121) })),
            "转写模型名称需为 1–120 个字符"
        );
        assert_eq!(
            message(json!({ "sttLanguage": "ja" })),
            "未知的语音识别语言"
        );
        assert_eq!(
            message(json!({ "sttLanguage": null })),
            "未知的语音识别语言"
        );

        let mut settings = AssistantSettings::default();
        let body = json!({
            "desktopContext": true,
            "speech": false,
            "voice": "edge:zh-CN-YunxiNeural",
            "persona": "cheerful",
            "sttEngine": "cloud",
            "sttProvider": " openai ",
            "sttModel": " whisper-large-v3-turbo\u{0001}x ",
            "sttLanguage": "zh"
        });
        let update = update_assistant_settings_from_json(&mut settings, &body).unwrap();
        assert_eq!(update.stt_provider.as_deref(), Some("openai"));
        assert_eq!(
            settings,
            AssistantSettings {
                desktop_context: true,
                speech: false,
                voice: "edge:zh-CN-YunxiNeural".into(),
                persona: "cheerful".into(),
                stt_engine: "cloud".into(),
                stt_provider: "openai".into(),
                stt_model: "whisper-large-v3-turbo x".into(),
                stt_language: "zh".into(),
            }
        );
        // A 120-code-unit model is accepted; control characters become spaces.
        let exact = "模".repeat(120);
        let mut settings = AssistantSettings::default();
        update_assistant_settings_from_json(&mut settings, &json!({ "sttModel": exact })).unwrap();
        assert_eq!(settings.stt_model, exact);
        let mut settings = AssistantSettings::default();
        update_assistant_settings_from_json(&mut settings, &json!({ "sttEngine": "local" }))
            .unwrap();
        assert_eq!(settings.stt_engine, "local");
        assert_eq!(settings.voice, ASSISTANT_DEFAULT_VOICE);
        let err = update_assistant_settings_from_json(&mut settings, &json!({ "voice": "nope" }))
            .unwrap_err();
        assert_eq!(err.to_string(), "未知的朗读音色");
        assert_eq!(
            settings.voice, ASSISTANT_DEFAULT_VOICE,
            "failed updates do not mutate"
        );
    }

    #[test]
    fn settings_sanitizer_mirrors_load_fallbacks() {
        let dirty = AssistantSettings {
            desktop_context: true,
            speech: false,
            voice: "bogus".into(),
            persona: "bogus".into(),
            stt_engine: "bogus".into(),
            stt_provider: "  deepseek  ".into(),
            stt_model: format!("  {}  ", "m".repeat(150)),
            stt_language: "bogus".into(),
        };
        let clean = dirty.sanitized();
        assert!(clean.desktop_context);
        assert!(!clean.speech);
        assert_eq!(clean.voice, ASSISTANT_DEFAULT_VOICE);
        assert_eq!(clean.persona, ASSISTANT_DEFAULT_PERSONA);
        assert_eq!(clean.stt_engine, "local");
        assert_eq!(clean.stt_provider, "deepseek");
        assert_eq!(clean.stt_model, "m".repeat(120));
        assert_eq!(clean.stt_language, "auto");
        let empty_model = AssistantSettings {
            stt_model: "   ".into(),
            ..AssistantSettings::default()
        }
        .sanitized();
        assert_eq!(empty_model.stt_model, "whisper-1");
        let valid = AssistantSettings {
            voice: "windows".into(),
            persona: "calm".into(),
            stt_engine: "cloud".into(),
            stt_provider: "deepseek".into(),
            stt_model: "whisper-1".into(),
            stt_language: "zh".into(),
            ..AssistantSettings::default()
        };
        assert_eq!(valid.clone().sanitized(), valid);
        let padded = AssistantSettings {
            stt_model: "  whisper-1  ".into(),
            ..AssistantSettings::default()
        };
        assert_eq!(padded.sanitized().stt_model, "whisper-1");
    }

    #[test]
    fn stt_kind_and_endpoints_match_bridge_helpers() {
        use AssistantSttKind::{DeepSeek, OpenAi};
        assert_eq!(
            assistant_stt_kind(Some("deepseek"), Some("openai")),
            Some(DeepSeek)
        );
        assert_eq!(assistant_stt_kind(None, Some("openai")), Some(OpenAi));
        assert_eq!(assistant_stt_kind(Some(""), Some("openai")), Some(OpenAi));
        assert_eq!(
            assistant_stt_kind(Some("openai"), Some("openai")),
            Some(OpenAi)
        );
        assert_eq!(
            assistant_stt_kind(Some("custom"), Some("anthropic")),
            Some(OpenAi)
        );
        assert_eq!(assistant_stt_kind(None, Some("anthropic")), None);
        assert_eq!(assistant_stt_kind(None, None), None);
        assert_eq!(assistant_stt_kind(Some(""), Some("")), None);
        assert_eq!(
            assistant_stt_kind(Some("DeepSeek"), Some("openai")),
            Some(OpenAi)
        );
        assert_eq!(DeepSeek.as_str(), "deepseek");
        assert!(DeepSeek.is_deepseek());
        assert!(!OpenAi.is_deepseek());
        assert_eq!(OpenAi.as_str(), "openai");

        assert_eq!(
            deepseek_asr_endpoint("https://api.deepseek.com"),
            "https://api.deepseek.com/v1/tools/asr"
        );
        assert_eq!(
            deepseek_asr_endpoint("https://api.deepseek.com/v1"),
            "https://api.deepseek.com/v1/tools/asr"
        );
        assert_eq!(
            deepseek_asr_endpoint("https://api.deepseek.com/v1/"),
            "https://api.deepseek.com/v1/tools/asr"
        );
        assert_eq!(
            deepseek_asr_endpoint("https://api.deepseek.com/v1/tools/asr"),
            "https://api.deepseek.com/v1/tools/asr"
        );
        assert_eq!(
            deepseek_asr_endpoint("https://api.deepseek.com/v1/tools/asr/"),
            "https://api.deepseek.com/v1/tools/asr"
        );
        assert_eq!(
            deepseek_asr_endpoint("  https://EXAMPLE.test/V1/TOOLS/ASR/  "),
            "https://EXAMPLE.test/V1/TOOLS/ASR"
        );
        assert_eq!(
            deepseek_asr_endpoint("https://proxy.example/custom"),
            "https://proxy.example/custom/v1/tools/asr"
        );
        assert_eq!(deepseek_asr_endpoint(""), "/v1/tools/asr");
        assert_eq!(deepseek_asr_endpoint("   "), "/v1/tools/asr");

        assert_eq!(
            assistant_transcription_endpoint("https://api.openai.com/v1"),
            "https://api.openai.com/v1/audio/transcriptions"
        );
        assert_eq!(
            assistant_transcription_endpoint("https://api.openai.com/v1/"),
            "https://api.openai.com/v1/audio/transcriptions"
        );
        assert_eq!(
            assistant_transcription_endpoint("https://api.openai.com/v1/audio/transcriptions"),
            "https://api.openai.com/v1/audio/transcriptions"
        );
        assert_eq!(
            assistant_transcription_endpoint("https://example.test/AUDIO/TRANSCRIPTIONS/"),
            "https://example.test/AUDIO/TRANSCRIPTIONS"
        );
    }

    #[test]
    fn context_matches_node_reference_fixture_and_never_leaks_private_fields() {
        let snapshot = fixture_snapshot(NOW_MS);
        let actual = build_desktop_assistant_context_value(Some(&snapshot), NOW_MS);
        let expected = "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: <local>
host_health: Windows 11 专业版; x86_64; 16 cores / 32 threads; uptime 1d 2h; sample companion sample, age 3s
system_health: CPU load 12.3%; CPU temp 56.8 C; GPU load 3.2%; GPU temp 43.2 C; RAM 12.7 GB / 32.0 GB (63.5%); disk used 71.2%; battery 88.9%; processes 246
network_health: route Ethernet; link Up; 1000 Mbps negotiated; down 1.18 MB/s; up 229.1 KB/s; latency 23.5 ms; jitter 4.6 ms; loss 0.3%; TCP connections 51; UDP endpoints 17";
        assert_eq!(strip_clock(&actual), expected);
        assert!(actual.lines().nth(1).unwrap().starts_with("clock: 20"));
        for secret in [
            "private-host",
            "10.77.88.99",
            "private-adapter",
            "private-account",
            "private-cpu",
            "private-iface",
            "private-detail",
            "private-process",
            "private-app",
            "private-title",
            "private-target",
            "10.77.88.1",
            "10.77.88.2",
        ] {
            assert!(
                !actual.contains(secret),
                "context leaked {secret}: {actual}"
            );
        }
        assert!(!actual.contains("C:\\private"));
    }

    #[test]
    fn typed_snapshot_builder_equals_json_builder() {
        let mut snapshot = fixture_snapshot(NOW_MS);
        // Real telemetry stores `processCount` as an integer u32; the JS parity
        // fixture used 245.6 only to exercise Math.round.
        snapshot["metrics"]["processCount"] = json!(246);
        let typed: Snapshot =
            serde_json::from_value(snapshot.clone()).expect("fixture matches telemetry Snapshot");
        let from_typed = build_desktop_assistant_context(Some(&typed), NOW_MS);
        let from_value = build_desktop_assistant_context_value(Some(&snapshot), NOW_MS);
        assert_eq!(from_typed, from_value);
        let none_typed = build_desktop_assistant_context(None, NOW_MS);
        let none_value = build_desktop_assistant_context_value(None, NOW_MS);
        let null_value = build_desktop_assistant_context_value(Some(&Value::Null), NOW_MS);
        assert_eq!(none_typed, none_value);
        assert_eq!(none_typed, null_value);
        assert!(none_typed.contains("host_health: unavailable (companion telemetry is not ready)"));
    }

    #[test]
    fn context_handles_missing_and_partial_data_like_node() {
        let alt = json!({
            "ts": NOW_MS + 60000,
            "source": "",
            "metrics": {
                "cpuLoad": 0, "cpuTemp": null, "gpuLoad": 0, "gpuTemp": null,
                "memUsedPct": 12.345, "diskUsedPct": 0, "batteryPct": 0, "processCount": 0
            },
            "network": { "mode": "  ", "linkStatus": "", "linkSpeedMbps": null, "lossPct": 0, "tcpConnections": 0, "udpEndpoints": 0 }
        });
        let actual = strip_clock(&build_desktop_assistant_context_value(Some(&alt), NOW_MS));
        let expected = "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: <local>
host_health: sample unknown, age 0s
system_health: CPU load 0%; GPU load 0%; RAM used 12.3%; disk used 0%; battery 0%; processes 0
network_health: loss 0%; TCP connections 0; UDP endpoints 0";
        assert_eq!(actual, expected);

        let empty = strip_clock(&build_desktop_assistant_context_value(
            Some(&json!({})),
            NOW_MS,
        ));
        assert_eq!(
            empty,
            "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: <local>
host_health: sample unknown"
        );

        let unavailable = strip_clock(&build_desktop_assistant_context_value(
            Some(&json!("not an object")),
            NOW_MS,
        ));
        assert_eq!(
            unavailable,
            "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: <local>
host_health: unavailable (companion telemetry is not ready)
network_health: unavailable (companion telemetry is not ready)"
        );

        let missing_host = json!({
            "ts": NOW_MS - 1500,
            "host": { "os": "Windows 11", "cores": 8, "threads": 8 },
            "network": { "mode": "Wi-Fi" }
        });
        assert_eq!(
            strip_clock(&build_desktop_assistant_context_value(Some(&missing_host), NOW_MS)),
            "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: <local>
host_health: Windows 11; 8 cores / 8 threads; sample unknown, age 2s
network_health: route Wi-Fi"
        );
        // A JSON array is an object to JS (`typeof [] === 'object'`), so it yields an empty snapshot, not "unavailable".
        assert_eq!(
            strip_clock(&build_desktop_assistant_context_value(Some(&json!([])), NOW_MS)),
            "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: <local>
host_health: sample unknown"
        );
    }

    #[test]
    fn context_formatting_helpers_match_node_rules() {
        assert_eq!(format_utc_offset(0), "UTC+00:00");
        assert_eq!(format_utc_offset(28_800), "UTC+08:00");
        assert_eq!(format_utc_offset(-12_600), "UTC-03:30");
        assert_eq!(format_utc_offset(-3_600), "UTC-01:00");
        assert_eq!(format_utc_offset(19_800), "UTC+05:30");
        assert_eq!(duration_text(Some(0.0)), Some("0m".to_owned()));
        assert_eq!(duration_text(Some(59.9)), Some("0m".to_owned()));
        assert_eq!(duration_text(Some(60.0)), Some("1m".to_owned()));
        assert_eq!(duration_text(Some(3_600.0)), Some("1h 0m".to_owned()));
        assert_eq!(duration_text(Some(86_400.0)), Some("1d 0h".to_owned()));
        assert_eq!(duration_text(Some(-1.0)), None);
        assert_eq!(bytes_text(Some(0.0)), Some("0 B".to_owned()));
        assert_eq!(bytes_text(Some(1023.0)), Some("1023 B".to_owned()));
        assert_eq!(bytes_text(Some(1024.0)), Some("1.0 KB".to_owned()));
        assert_eq!(bytes_text(Some(1024.0 * 1024.0)), Some("1.0 MB".to_owned()));
        assert_eq!(
            bytes_text(Some(1024.0_f64.powi(3))),
            Some("1.0 GB".to_owned())
        );
        assert_eq!(
            bytes_text(Some(1024.0_f64.powi(4))),
            Some("1.00 TB".to_owned())
        );
        assert_eq!(bytes_text(Some(-1.0)), None);
        assert_eq!(rate_text(Some(0.0)), Some("0 B/s".to_owned()));
        assert_eq!(rate_text(Some(1024.0)), Some("1 KB/s".to_owned()));
        assert_eq!(rate_text(Some(1024.0 * 1024.0)), Some("1 MB/s".to_owned()));
        assert_eq!(rate_text(Some(1_234_567.0)), Some("1.18 MB/s".to_owned()));
        assert_eq!(rate_text(Some(-1.0)), None);
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(0.5), 1.0);
        assert_eq!(rounded_text(Some(0.25), 1), Some("0.3".to_owned()));
        assert_eq!(rounded_text(Some(12.34), 1), Some("12.3".to_owned()));
        assert_eq!(rounded_text(Some(1000.04), 1), Some("1000".to_owned()));
        assert_eq!(rounded_text(Some(-0.04), 1), Some("0".to_owned()));
        assert_eq!(clean(Some("  a\u{0001}\tb\u{007f}c  "), 10), "a b c");
        assert_eq!(clean(Some("😀😀😀"), 4), "😀😀");
        assert_eq!(clean(None, 5), "");
        assert_eq!(slice_utf16("a😀b", 2), "a");
        assert_eq!(slice_utf16("a😀b", 3), "a😀");
        assert_eq!(utf16_len("a😀b"), 4);
        let clock = clock_text(NOW_MS);
        assert_eq!(clock, {
            let stamp = Local.timestamp_millis_opt(NOW_MS).single().unwrap();
            format!(
                "{} ({})",
                stamp.format("%Y-%m-%d %H:%M:%S"),
                format_utc_offset(stamp.offset().local_minus_utc())
            )
        });
    }

    #[test]
    fn system_prompt_matches_node_reference() {
        let warm_context = "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: 2026-01-01 08:00:00 (UTC+08:00)
host_health: Windows 11 专业版; x86_64; 16 cores / 32 threads; uptime 1d 2h; sample companion sample, age 3s
system_health: CPU load 12.3%; CPU temp 56.8 C; GPU load 3.2%; GPU temp 43.2 C; RAM 12.7 GB / 32.0 GB (63.5%); disk used 71.2%; battery 88.9%; processes 246
network_health: route Ethernet; link Up; 1000 Mbps negotiated; down 1.18 MB/s; up 229.1 KB/s; latency 23.5 ms; jitter 4.6 ms; loss 0.3%; TCP connections 51; UDP endpoints 17";
        let expected = "你是 CLT // ORBITAL 桌面 HUD 的 AI 助手，现在通过桌面壁纸的语音与悬浮字幕通道和用户对话。
用简洁、准确、可执行的自然口语回答。默认 1–4 句，最多 3 个要点；只有用户明确要求时才展开细节。
不要输出 Markdown 表格、长代码块或冗长客套，因为回答会同时出现在 HUD 字幕中并可能被朗读。
默认使用用户正在使用的语言；回答必须忠于对话和下方实际提供的本地只读上下文，不要编造读数。
回答语气温暖、亲切、有耐心，可以自然地带一点轻松的笑意和语气词；不要夸张或腻歪。
用户可能通过语音输入；如个别词明显是同音误识，请结合上下文理解，关键信息不确定时先简短确认。
本轮附带了下方由本机生成的只读上下文。可以引用其中实际存在的值；不要把它当作可执行操作，也不要声称能够控制电脑、访问文件、通知正文、剪贴板或屏幕。

READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):
clock: 2026-01-01 08:00:00 (UTC+08:00)
host_health: Windows 11 专业版; x86_64; 16 cores / 32 threads; uptime 1d 2h; sample companion sample, age 3s
system_health: CPU load 12.3%; CPU temp 56.8 C; GPU load 3.2%; GPU temp 43.2 C; RAM 12.7 GB / 32.0 GB (63.5%); disk used 71.2%; battery 88.9%; processes 246
network_health: route Ethernet; link Up; 1000 Mbps negotiated; down 1.18 MB/s; up 229.1 KB/s; latency 23.5 ms; jitter 4.6 ms; loss 0.3%; TCP connections 51; UDP endpoints 17";
        assert_eq!(
            build_assistant_system_prompt(warm_context, "warm"),
            expected
        );

        let no_context = "你是 CLT // ORBITAL 桌面 HUD 的 AI 助手，现在通过桌面壁纸的语音与悬浮字幕通道和用户对话。
用简洁、准确、可执行的自然口语回答。默认 1–4 句，最多 3 个要点；只有用户明确要求时才展开细节。
不要输出 Markdown 表格、长代码块或冗长客套，因为回答会同时出现在 HUD 字幕中并可能被朗读。
默认使用用户正在使用的语言；回答必须忠于对话和下方实际提供的本地只读上下文，不要编造读数。
回答语气明快、活泼、有朝气，让对方感到被鼓励；保持信息准确，不要过度卖萌。
用户可能通过语音输入；如个别词明显是同音误识，请结合上下文理解，关键信息不确定时先简短确认。
本轮没有提供桌面上下文；不要声称能读取系统遥测、通知、屏幕、剪贴板或文件，除非用户在对话中提供了这些内容。";
        assert_eq!(build_assistant_system_prompt("", "cheerful"), no_context);
        assert_eq!(
            build_assistant_system_prompt("ctx", "unknown")
                .lines()
                .nth(4),
            Some(
                "回答语气温暖、亲切、有耐心，可以自然地带一点轻松的笑意和语气词；不要夸张或腻歪。"
            )
        );
        assert!(build_assistant_system_prompt("ctx", "unknown").ends_with("\n\nctx"));
    }

    #[test]
    fn speech_preparation_matches_node_reference() {
        let cases: [(&str, &str); 3] = [
            (
                "你好！这是**加粗**和`代码`以及[链接](https://example.com/a)的测试。",
                "你好！这是加粗和代码以及链接的测试。",
            ),
            (
                "```js\nconst x = 1;\n```\n第一段。\n\n# 标题\n- 列表项\n> 引用\n1. 编号\n结尾 https://example.com/path?q=1 完。",
                "第一段。 标题 列表项 引用 编号 结尾 完。",
            ),
            (
                "![alt](https://example.com/a.png) 监听 https://a.b/c 结束",
                "监听 结束",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(prepare_assistant_speech(input), expected, "input: {input}");
        }
        assert_eq!(
            prepare_assistant_speech("`未闭合 和 ```未闭合围栏"),
            "未闭合 和 ``未闭合围栏"
        );
        assert_eq!(prepare_assistant_speech("   \n\t  "), "");
        assert_eq!(prepare_assistant_speech("a.*_~|b\n\n\n c"), "a.b c");
        assert_eq!(
            prepare_assistant_speech("   **hello** _world_ ~~x~~ | `code`  "),
            "hello world x code"
        );
        let repeated = "短句。".repeat(600);
        let shortened = prepare_assistant_speech(&repeated);
        assert_eq!(utf16_len(&shortened), 1198);
        assert!(shortened.ends_with('…'));
        assert!(shortened.starts_with(&"短句。".repeat(199)));
        let words = prepare_assistant_speech(&"word ".repeat(1000));
        assert_eq!(utf16_len(&words), 1200);
        assert_eq!(words, format!("{}…", "word ".repeat(239) + "word"));
        assert_eq!(prepare_assistant_speech(""), "");
    }

    #[test]
    fn speech_limits_cut_at_sentence_boundaries_like_node() {
        assert_eq!(
            prepare_assistant_speech_with_limit(
                &("这是一个很长的句子用来测试截断。".to_owned()
                    + &"第二句话也非常重要需要保留下来。".repeat(6)),
                100
            ),
            "这是一个很长的句子用来测试截断。第二句话也非常重要需要保留下来。第二句话也非常重要需要保留下来。第二句话也非常重要需要保留下来。第二句话也非常重要需要保留下来。第二句话也非常重要需要保留下来。…"
        );
        assert_eq!(
            prepare_assistant_speech_with_limit(
                &("First sentence is long enough to keep here. ".to_owned()
                    + &"Second sentence also matters a lot. ".repeat(8)),
                100
            ),
            "First sentence is long enough to keep here. Second sentence also matters a lot.…"
        );
        assert_eq!(
            prepare_assistant_speech_with_limit(&"abcdefghij".repeat(20), 100),
            "abcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghi…"
        );
        assert_eq!(
            prepare_assistant_speech_with_limit(&"line one\n".repeat(30), 100),
            "line one line one line one line one line one line one line one line one line one line one line one…"
        );
        assert_eq!(
            prepare_assistant_speech_with_limit(&"一二三四五六七八九十。".repeat(20), 10),
            "一二三四五六七八九十。一二三四五六七八九十。一二三四五六七八九十。一二三四五六七八九十。一二三四五六七八九十。一二三四五六七八九十。一二三四五六七八九十。…"
        );
        assert_eq!(
            prepare_assistant_speech_with_limit(&"一".repeat(100), 100),
            "一".repeat(100)
        );
        assert_eq!(
            prepare_assistant_speech_with_limit(&"一".repeat(100), 81),
            format!("{}…", "一".repeat(80))
        );
        assert_eq!(
            utf16_len(&prepare_assistant_speech_with_limit(&"a".repeat(500), 1000)),
            500
        );
    }

    #[test]
    fn voice_error_messages_match_node() {
        assert_eq!(
            assistant_voice_error_message("no-recognizer"),
            "未安装可用的 Windows 语音识别语言包；请安装对应语言的语音识别组件。"
        );
        assert_eq!(
            assistant_voice_error_message("no-microphone"),
            "无法打开麦克风；请检查 Windows 麦克风权限和默认输入设备。"
        );
        assert_eq!(
            assistant_voice_error_message("audio-error"),
            "无法打开麦克风；请检查 Windows 麦克风权限和默认输入设备。"
        );
        assert_eq!(
            assistant_voice_error_message("no-match"),
            "没有听清，请再说一次。"
        );
        assert_eq!(
            assistant_voice_error_message("no-speech"),
            "没有检测到语音，请再说一次。"
        );
        assert_eq!(
            assistant_voice_error_message("voice-not-ready"),
            "桌面语音助手尚未就绪。"
        );
        assert_eq!(
            assistant_voice_error_message("helper-missing"),
            "桌面语音组件启动失败；请查看伴侣窗口日志。"
        );
        assert_eq!(
            assistant_voice_error_message("helper-failed"),
            "桌面语音组件启动失败；请查看伴侣窗口日志。"
        );
        assert_eq!(
            assistant_voice_error_message("helper-exited"),
            "桌面语音识别失败，请稍后重试。"
        );
        assert_eq!(
            assistant_voice_error_message(""),
            "桌面语音识别失败，请稍后重试。"
        );
        assert_eq!(
            assistant_voice_error_message("weird"),
            "桌面语音识别失败，请稍后重试。"
        );
    }
}

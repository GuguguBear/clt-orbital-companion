//! Native Windows desktop voice runtime for the CLT // ORBITAL assistant.
//!
//! Equivalent behavior to `ai/assistantVoice.mjs` (DesktopVoice) and the
//! `hotkey` / `listen` / `record` / `speak` / `playaudio` modes of
//! `ai/assistant-voice.ps1`, implemented in-process. No PowerShell, Node
//! helper, or external process is spawned at runtime.
//!
//! Public surface (see [`VoiceRuntime`]):
//! * [`VoiceRuntime::start`] launches the dedicated hotkey/tray thread and
//!   emits [`VoiceEvent::Ready`].
//! * [`VoiceRuntime::listen`] starts one-shot local dictation or a cloud WAV
//!   recording, emitting `listen-ready` then `transcript` or `recorded` (or a
//!   `voice-error` with an honest reason).
//! * [`VoiceRuntime::speak`] runs local SAPI or Edge neural TTS on a worker
//!   thread, emitting `speak-start` / `speak-end` with engine, fallback and
//!   fallbackReason.
//! * [`VoiceRuntime::cancel_listening`], [`VoiceRuntime::stop_speaking`] and
//!   [`VoiceRuntime::shutdown`] provide cancellation with generation/settle
//!   semantics like the Node implementation.
//!
//! Events arrive on the `tokio::sync::mpsc::UnboundedReceiver` returned by
//! [`VoiceRuntime::new`]. The bridge owns providers, conversation state and
//! cloud upload; this module only produces transcripts or WAV metadata.

#![cfg(windows)]

mod audio;
mod edge;
mod sapi;
mod tray;

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::assistant::{ASSISTANT_VOICE_TEST_TEXT, assistant_prosody};

pub const ASSISTANT_HOTKEY_LABEL: &str = "Ctrl+Alt+Space";
pub const ASSISTANT_TALK_MENU_LABEL: &str = "Talk to AI (Ctrl+Alt+Space)";
pub const ASSISTANT_QUIT_MENU_LABEL: &str = "Quit CLT assistant voice";
pub const ASSISTANT_TRAY_TOOLTIP: &str = "CLT // ORBITAL - AI assistant (Ctrl+Alt+Space)";

pub const NEURAL_COOLDOWN_MS: u64 = 2 * 60 * 1000;
pub const STALE_TEMP_AGE_MS: u64 = 24 * 60 * 60 * 1000;
const TTS_DIR_PREFIX: &str = "clt-tts-";
const TRANSCRIPT_MAX_CHARS: usize = 4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ListenEngine {
    Local,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HotkeySource {
    Hotkey,
    Tray,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpeechEngine {
    Edge,
    Windows,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoiceErrorSource {
    Hotkey,
    Listen,
    Speak,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceReady {
    pub hotkey: String,
    pub hotkey_registered: bool,
    pub culture: String,
    pub recognizers: usize,
    pub voices: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptEvent {
    pub text: String,
    pub confidence: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingMeta {
    pub path: PathBuf,
    pub duration_ms: u64,
    pub rate: u32,
    pub bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceErrorInfo {
    pub source: VoiceErrorSource,
    pub reason: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

impl VoiceErrorInfo {
    fn new(source: VoiceErrorSource, reason: &str, detail: impl Into<String>) -> Self {
        Self {
            source,
            reason: reason.to_owned(),
            detail: detail.into(),
        }
    }
}

/// Payload of `speak-start` and the identity fields of `speak-end`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechInfo {
    /// Requested voice id (e.g. `edge:zh-CN-XiaoxiaoNeural` or `windows`).
    pub voice: String,
    pub engine: SpeechEngine,
    pub fallback: bool,
    pub fallback_reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechEnd {
    pub ok: bool,
    /// Empty on success; `speech-failed` on failure.
    pub reason: String,
    #[serde(flatten)]
    pub info: SpeechInfo,
}

/// Events emitted by [`VoiceRuntime`], mirroring the Node event names and
/// payload fields. Serializes to `{ "type": "speak-end", ...camelCase }` for
/// bridges that forward events as JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum VoiceEvent {
    Ready(VoiceReady),
    Hotkey {
        source: HotkeySource,
    },
    ListenReady {
        culture: String,
        engine: ListenEngine,
    },
    Transcript(TranscriptEvent),
    Recorded(RecordingMeta),
    VoiceError(VoiceErrorInfo),
    SpeakStart(SpeechInfo),
    SpeakEnd(SpeechEnd),
}

// ---------------------------------------------------------------------------
// Temp artifact helpers (Node assistantVoice.mjs exports).
// ---------------------------------------------------------------------------

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn is_hex_byte(byte: u8) -> bool {
    byte.is_ascii_hexdigit()
}

fn is_uuid_shape(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (index, byte) in bytes.iter().enumerate() {
        let expected_hyphen = matches!(index, 8 | 13 | 18 | 23);
        if expected_hyphen {
            if *byte != b'-' {
                return false;
            }
        } else if !is_hex_byte(*byte) {
            return false;
        }
    }
    true
}

/// `^clt-assistant-<uuid>\.wav$` (case-insensitive, like the Node regex `/i`).
fn is_recording_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("clt-assistant-") else {
        return false;
    };
    let Some(uuid) = rest.strip_suffix(".wav") else {
        return false;
    };
    is_uuid_shape(uuid)
}

fn normalize_path(path: &Path) -> PathBuf {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    normalized
}

fn paths_equal(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

/// Secure random path in the OS temp directory for a cloud-STT recording.
pub fn assistant_temp_recording_path() -> PathBuf {
    std::env::temp_dir().join(format!("clt-assistant-{}.wav", uuid::Uuid::new_v4()))
}

/// True only for a `clt-assistant-<uuid>.wav` directly inside the resolved
/// temp directory. The file does not need to exist (Node parity).
pub fn is_assistant_temp_recording_path(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if !is_recording_file_name(name) {
        return false;
    }
    let normalized = normalize_path(path);
    let Some(parent) = normalized.parent() else {
        return false;
    };
    paths_equal(parent, &normalize_path(&std::env::temp_dir()))
}

/// Remove only this program's own stale temp artifacts inside `directory`:
/// `clt-assistant-<uuid>.wav` files and `clt-tts-*` directories older than
/// `max_age_ms`. Symlinks and mismatched file types are never touched. Returns
/// the number of removed entries. Mirrors
/// `cleanupStaleAssistantTempArtifacts(options)`.
pub fn cleanup_stale_assistant_temp_artifacts_in(
    directory: &Path,
    max_age_ms: u64,
    now_ms: u64,
) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let recording = is_recording_file_name(name);
        let tts_dir = name.starts_with(TTS_DIR_PREFIX);
        if !recording && !tts_dir {
            continue;
        }
        let full = entry.path();
        let Ok(metadata) = std::fs::symlink_metadata(&full) else {
            continue;
        };
        let file_type = metadata.file_type();
        if file_type.is_symlink() {
            continue;
        }
        if recording && !file_type.is_file() {
            continue;
        }
        if tts_dir && !file_type.is_dir() {
            continue;
        }
        let modified_ms = metadata
            .modified()
            .ok()
            .map(|time| {
                time.duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0)
            })
            .unwrap_or(0);
        // Node: `if (now() - info.mtimeMs < maxAgeMs) continue;` (future mtimes skipped too).
        if (now_ms as i128 - modified_ms as i128) < max_age_ms as i128 {
            continue;
        }
        let result = if file_type.is_dir() {
            std::fs::remove_dir_all(&full)
        } else {
            std::fs::remove_file(&full)
        };
        if result.is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Default stale cleanup: the OS temp directory, 24 h age gate, current time.
/// The runtime also calls this in the background on [`VoiceRuntime::start`].
pub fn cleanup_stale_assistant_temp_artifacts() -> usize {
    cleanup_stale_assistant_temp_artifacts_in(
        &std::env::temp_dir(),
        STALE_TEMP_AGE_MS,
        now_unix_ms(),
    )
}

/// Per-utterance TTS directory; removed automatically when dropped.
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn create() -> Result<Self, String> {
        let base = std::env::temp_dir();
        for _ in 0..4 {
            let path = base.join(format!("{TTS_DIR_PREFIX}{}", uuid::Uuid::new_v4()));
            match std::fs::create_dir(&path) {
                Ok(()) => return Ok(Self { path }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(format!("create TTS temp dir: {error}")),
            }
        }
        Err("create TTS temp dir: repeated name collision".to_owned())
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

// ---------------------------------------------------------------------------
// Pure speech routing / cooldown helpers.
// ---------------------------------------------------------------------------

/// Node regex `/^[A-Za-z0-9-]{4,64}$/` for the name after `edge:`.
pub fn valid_edge_voice_name(name: &str) -> bool {
    (4..=64).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SpeechRoute {
    Local,
    Edge,
    LocalFallback { reason: &'static str },
}

/// Mirrors the branch order of DesktopVoice.speak: invalid `edge:` names fall
/// back with `invalid-voice` even while the neural cooldown is active.
fn plan_speech_route(voice_id: &str, cooling_down: bool, bypass_cooldown: bool) -> SpeechRoute {
    if let Some(name) = voice_id.strip_prefix("edge:") {
        if !valid_edge_voice_name(name) {
            return SpeechRoute::LocalFallback {
                reason: "invalid-voice",
            };
        }
        if !bypass_cooldown && cooling_down {
            return SpeechRoute::LocalFallback { reason: "cooldown" };
        }
        return SpeechRoute::Edge;
    }
    SpeechRoute::Local
}

/// Node `_isNeuralCoolingDown` / `_noteNeuralSuccess` / `_noteNeuralFailure`
/// state with an injectable clock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeuralCooldown {
    cooldown_ms: u64,
    until_ms: u64,
}

impl NeuralCooldown {
    pub fn new(cooldown_ms: u64) -> Self {
        Self {
            cooldown_ms,
            until_ms: 0,
        }
    }

    pub fn is_cooling(&self, now_ms: u64) -> bool {
        self.until_ms > now_ms
    }

    pub fn note_success(&mut self) {
        self.until_ms = 0;
    }

    pub fn note_failure(&mut self, now_ms: u64) {
        self.until_ms = if self.cooldown_ms > 0 {
            now_ms.saturating_add(self.cooldown_ms)
        } else {
            0
        };
    }

    #[allow(dead_code)]
    pub fn cooldown_ms(&self) -> u64 {
        self.cooldown_ms
    }

    #[allow(dead_code)]
    pub fn until_ms(&self) -> u64 {
        self.until_ms
    }
}

/// `text.replace(/\s+/g, ' ').trim().slice(0, 4000)` for recognized phrases.
fn normalize_transcript(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_utf16(&collapsed, TRANSCRIPT_MAX_CHARS)
}

fn truncate_utf16(value: &str, max_units: usize) -> String {
    let mut units = 0usize;
    for (index, character) in value.char_indices() {
        let width = character.len_utf16();
        if units + width > max_units {
            return value[..index].to_owned();
        }
        units += width;
    }
    value.to_owned()
}

// ---------------------------------------------------------------------------
// Runtime state.
// ---------------------------------------------------------------------------

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn register_worker(registry: &Mutex<Vec<JoinHandle<()>>>, handle: JoinHandle<()>) {
    let mut handles = lock(registry);
    handles.retain(|handle| !handle.is_finished());
    handles.push(handle);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListenPhase {
    Active,
    Settled,
    HandedOff,
    Canceled,
}

struct ListenShared {
    #[allow(dead_code)]
    id: u64,
    engine: ListenEngine,
    /// Caller-owned output path for cloud recordings (always generated or
    /// validated here, never accepted from a worker result).
    file: Option<PathBuf>,
    phase: Mutex<ListenPhase>,
    canceled: AtomicBool,
}

struct RuntimeInner {
    events: UnboundedSender<VoiceEvent>,
    closing: AtomicBool,
    started: AtomicBool,
    listen_serial: Mutex<()>,
    speech_serial: Mutex<()>,
    listen: Mutex<Option<Arc<ListenShared>>>,
    next_listen_id: AtomicU64,
    speak_generation: AtomicU64,
    cooldown: Mutex<NeuralCooldown>,
    tray_hwnd: AtomicIsize,
    listen_workers: Mutex<Vec<JoinHandle<()>>>,
    speech_workers: Mutex<Vec<JoinHandle<()>>>,
}

impl RuntimeInner {
    fn new(events: UnboundedSender<VoiceEvent>, cooldown_ms: u64) -> Self {
        Self {
            events,
            closing: AtomicBool::new(false),
            started: AtomicBool::new(false),
            listen_serial: Mutex::new(()),
            speech_serial: Mutex::new(()),
            listen: Mutex::new(None),
            next_listen_id: AtomicU64::new(0),
            speak_generation: AtomicU64::new(0),
            cooldown: Mutex::new(NeuralCooldown::new(cooldown_ms)),
            tray_hwnd: AtomicIsize::new(0),
            listen_workers: Mutex::new(Vec::new()),
            speech_workers: Mutex::new(Vec::new()),
        }
    }

    /// Emit unless the runtime is closing (Node suppresses events after dispose).
    fn emit(&self, event: VoiceEvent) {
        if self.closing.load(Ordering::SeqCst) {
            return;
        }
        let _ = self.events.send(event);
    }

    fn is_current_speech(&self, generation: u64) -> bool {
        !self.closing.load(Ordering::SeqCst)
            && self.speak_generation.load(Ordering::SeqCst) == generation
    }

    fn emit_if_current_speech(&self, generation: u64, event: VoiceEvent) -> bool {
        if self.is_current_speech(generation) {
            self.emit(event);
            true
        } else {
            false
        }
    }

    fn cooldown_is_cooling(&self) -> bool {
        lock(&self.cooldown).is_cooling(now_unix_ms())
    }

    fn note_neural_success(&self) {
        lock(&self.cooldown).note_success();
    }

    fn note_neural_failure(&self) {
        lock(&self.cooldown).note_failure(now_unix_ms());
    }

    fn register_speech_worker(&self, handle: JoinHandle<()>) {
        register_worker(&self.speech_workers, handle);
    }

    fn register_listen_worker(&self, handle: JoinHandle<()>) {
        register_worker(&self.listen_workers, handle);
    }

    fn clear_listen_slot(&self, shared: &Arc<ListenShared>) {
        let mut slot = lock(&self.listen);
        if slot
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, shared))
        {
            *slot = None;
        }
    }

    fn listen_ready(&self, shared: &Arc<ListenShared>, culture: &str) -> bool {
        let phase = lock(&shared.phase);
        if *phase != ListenPhase::Active {
            return false;
        }
        self.emit(VoiceEvent::ListenReady {
            culture: culture.to_owned(),
            engine: shared.engine,
        });
        true
    }

    /// Settle a listen attempt with a terminal event. Does nothing after
    /// cancellation or when another attempt is already active.
    fn finish_listen(&self, shared: &Arc<ListenShared>, event: VoiceEvent) {
        {
            let mut phase = lock(&shared.phase);
            if *phase != ListenPhase::Active {
                return;
            }
            *phase = ListenPhase::Settled;
            self.emit(event);
        }
        self.clear_listen_slot(shared);
    }

    /// Hand a finished cloud recording to the bridge. Returns false if the
    /// attempt was canceled or the runtime is closing; the caller then deletes
    /// the file. On success the bridge owns the file.
    fn handoff_recording(&self, shared: &Arc<ListenShared>, meta: RecordingMeta) -> bool {
        {
            let mut phase = lock(&shared.phase);
            if *phase != ListenPhase::Active || self.closing.load(Ordering::SeqCst) {
                *phase = ListenPhase::Canceled;
                return false;
            }
            *phase = ListenPhase::HandedOff;
            let _ = self.events.send(VoiceEvent::Recorded(meta));
        }
        self.clear_listen_slot(shared);
        true
    }

    fn cancel_listen_shared(&self, shared: &Arc<ListenShared>) {
        let file_to_remove = {
            let mut phase = lock(&shared.phase);
            shared.canceled.store(true, Ordering::SeqCst);
            if *phase == ListenPhase::Active {
                *phase = ListenPhase::Canceled;
                shared.file.clone()
            } else {
                None
            }
        };
        if let Some(file) = file_to_remove {
            let _ = std::fs::remove_file(file);
        }
    }
}

/// Desktop voice runtime handle. Not `Clone`; wrap in an `Arc` if several
/// bridge tasks need to issue commands. Dropping it calls [`Self::shutdown`].
pub struct VoiceRuntime {
    inner: Arc<RuntimeInner>,
    tray_thread: Mutex<Option<JoinHandle<()>>>,
}

impl VoiceRuntime {
    /// Create a runtime and the event receiver for its `tokio` unbounded
    /// channel. Events are emitted from Win32 and audio worker threads; the
    /// receiver can be awaited from any task.
    pub fn new() -> (Self, UnboundedReceiver<VoiceEvent>) {
        let (sender, receiver) = unbounded_channel();
        (Self::with_sender(sender), receiver)
    }

    /// Create a runtime that emits into an existing event channel (useful for
    /// a bridge adapter that re-maps events into its own enum).
    pub fn with_sender(events: UnboundedSender<VoiceEvent>) -> Self {
        Self {
            inner: Arc::new(RuntimeInner::new(events, NEURAL_COOLDOWN_MS)),
            tray_thread: Mutex::new(None),
        }
    }

    /// Bring up the dedicated hotkey + standalone tray thread. Used by the
    /// low-level live diagnostic/standalone voice runtime. The companion uses
    /// [`Self::start_embedded`] so there is only one notification-area icon.
    /// `parent_pid` (when set) is watched every 2.5 s and exits the helper
    /// when the process is gone; pass `None` to disable the watchdog.
    pub fn start(&self, parent_pid: Option<u32>) -> bool {
        self.start_mode(parent_pid, true)
    }

    /// Start the hotkey window for a companion that already owns the single
    /// tray icon. No second assistant tray icon is registered; global
    /// Ctrl+Alt+Space, the HUD AI button and the AI console remain usable.
    pub fn start_embedded(&self) -> bool {
        self.start_mode(None, false)
    }

    fn start_mode(&self, parent_pid: Option<u32>, show_tray: bool) -> bool {
        if self.inner.closing.load(Ordering::SeqCst)
            || self.inner.started.swap(true, Ordering::SeqCst)
        {
            return false;
        }
        // Best-effort stale-artifact cleanup, like the bridge's startup sweep.
        let _ = thread::Builder::new()
            .name("clt-voice-cleanup".to_owned())
            .spawn(|| {
                let _ = cleanup_stale_assistant_temp_artifacts();
            });
        let inner = self.inner.clone();
        let pid = parent_pid.unwrap_or(0);
        match thread::Builder::new()
            .name("clt-voice-tray".to_owned())
            .spawn(move || tray::run(inner, pid, show_tray))
        {
            Ok(handle) => {
                *lock(&self.tray_thread) = Some(handle);
                true
            }
            Err(error) => {
                self.inner.started.store(false, Ordering::SeqCst);
                self.inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo::new(
                    VoiceErrorSource::Hotkey,
                    "helper-failed",
                    format!("tray worker: {error}"),
                )));
                false
            }
        }
    }

    /// Non-blocking one-shot listen. `Local` runs Windows SAPI dictation;
    /// `Cloud` records a WAV and emits `recorded` metadata for the bridge to
    /// upload (never a transcript). `preallocated_output` is honored only when
    /// it passes [`is_assistant_temp_recording_path`]; otherwise a fresh secure
    /// temp path is generated. Returns false if closing or the worker could
    /// not be spawned. A second call cancels the previous attempt first.
    pub fn listen(&self, engine: ListenEngine, preallocated_output: Option<PathBuf>) -> bool {
        if self.inner.closing.load(Ordering::SeqCst) {
            return false;
        }
        let _serial = lock(&self.inner.listen_serial);
        self.cancel_listening_locked();

        let file = match engine {
            ListenEngine::Local => None,
            ListenEngine::Cloud => Some(match preallocated_output {
                Some(path) if is_assistant_temp_recording_path(&path) => normalize_path(&path),
                _ => assistant_temp_recording_path(),
            }),
        };
        let id = self.inner.next_listen_id.fetch_add(1, Ordering::SeqCst) + 1;
        let shared = Arc::new(ListenShared {
            id,
            engine,
            file,
            phase: Mutex::new(ListenPhase::Active),
            canceled: AtomicBool::new(false),
        });
        *lock(&self.inner.listen) = Some(shared.clone());

        let worker_inner = self.inner.clone();
        let worker_shared = shared.clone();
        let spawned = thread::Builder::new()
            .name("clt-voice-listen".to_owned())
            .spawn(move || {
                listen_worker(&worker_inner, &worker_shared);
                worker_inner.clear_listen_slot(&worker_shared);
            });
        match spawned {
            Ok(handle) => {
                self.inner.register_listen_worker(handle);
                true
            }
            Err(error) => {
                self.inner.cancel_listen_shared(&shared);
                self.inner.clear_listen_slot(&shared);
                self.inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo::new(
                    VoiceErrorSource::Listen,
                    "helper-failed",
                    format!("listen worker: {error}"),
                )));
                false
            }
        }
    }

    /// Alias matching the Node `DesktopVoice.startListening` name.
    #[allow(dead_code)]
    pub fn start_listening(
        &self,
        engine: ListenEngine,
        preallocated_output: Option<PathBuf>,
    ) -> bool {
        self.listen(engine, preallocated_output)
    }

    /// Cancel the active listen attempt. Sets the settle phase under a lock so
    /// no `transcript` / `recorded` / `voice-error` can race out afterwards,
    /// and removes an un-handed-off temp WAV.
    pub fn cancel_listening(&self) {
        let _serial = lock(&self.inner.listen_serial);
        self.cancel_listening_locked();
    }

    fn cancel_listening_locked(&self) {
        let previous = lock(&self.inner.listen).take();
        if let Some(previous) = previous {
            self.inner.cancel_listen_shared(&previous);
        }
    }

    /// Start speaking on a worker thread. `voice_id` empty/unknown means the
    /// local Windows voice (Node default `windows`); `edge:<name>` uses Edge
    /// neural TTS with persona prosody. `bypass_cooldown` mirrors the 75 s
    /// audition path. Returns false for empty text, acceptance failure, or
    /// when closing. Progress arrives via `speak-start` / `speak-end`.
    pub fn speak(&self, text: &str, voice_id: &str, persona: &str, bypass_cooldown: bool) -> bool {
        let _serial = lock(&self.inner.speech_serial);
        if self.inner.closing.load(Ordering::SeqCst) {
            return false;
        }
        let value = text.trim();
        if value.is_empty() {
            return false;
        }
        // Node: `typeof options.voice === 'string' ? options.voice : 'windows'`.
        let voice = if voice_id.is_empty() {
            "windows"
        } else {
            voice_id
        };
        self.stop_speaking_locked();
        let generation = self.inner.speak_generation.load(Ordering::SeqCst);
        let cooling_down = self.inner.cooldown_is_cooling();
        match plan_speech_route(voice, cooling_down, bypass_cooldown) {
            SpeechRoute::Local => self.start_local_speech(value, voice, generation, false, ""),
            SpeechRoute::LocalFallback { reason } => {
                self.start_local_speech(value, voice, generation, true, reason)
            }
            SpeechRoute::Edge => self.start_edge_speech(value, voice, persona, generation),
        }
    }

    fn start_local_speech(
        &self,
        text: &str,
        voice: &str,
        generation: u64,
        fallback: bool,
        fallback_reason: &str,
    ) -> bool {
        let info = SpeechInfo {
            voice: voice.to_owned(),
            engine: SpeechEngine::Windows,
            fallback,
            fallback_reason: fallback_reason.to_owned(),
        };
        // Gate the worker until speak-start has been emitted from this call,
        // so events can never arrive out of order.
        let (gate_sender, gate_receiver) = std::sync::mpsc::channel::<()>();
        let worker_inner = self.inner.clone();
        let worker_text = text.to_owned();
        let worker_info = info.clone();
        let spawned = thread::Builder::new()
            .name("clt-voice-speak".to_owned())
            .spawn(move || {
                let _ = gate_receiver.recv();
                finish_local_speech(&worker_inner, &worker_text, generation, worker_info);
            });
        match spawned {
            Ok(handle) => {
                self.inner.register_speech_worker(handle);
                self.inner
                    .emit_if_current_speech(generation, VoiceEvent::SpeakStart(info));
                let _ = gate_sender.send(());
                true
            }
            Err(error) => {
                self.inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo::new(
                    VoiceErrorSource::Speak,
                    "helper-failed",
                    format!("speech worker: {error}"),
                )));
                false
            }
        }
    }

    fn start_edge_speech(&self, text: &str, voice: &str, persona: &str, generation: u64) -> bool {
        let worker_inner = self.inner.clone();
        let worker_text = text.to_owned();
        let worker_voice = voice.to_owned();
        let worker_persona = persona.to_owned();
        let spawned = thread::Builder::new()
            .name("clt-voice-edge".to_owned())
            .spawn(move || {
                run_edge_speech(
                    &worker_inner,
                    &worker_text,
                    &worker_voice,
                    &worker_persona,
                    generation,
                );
            });
        match spawned {
            Ok(handle) => {
                self.inner.register_speech_worker(handle);
                true
            }
            Err(error) => {
                self.inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo::new(
                    VoiceErrorSource::Speak,
                    "helper-failed",
                    format!("neural speech worker: {error}"),
                )));
                false
            }
        }
    }

    /// Invalidate the current speech generation (stopping Edge synthesis
    /// between network messages and stopping playback within ~20 ms) and
    /// suppress any further `speak-start` / `speak-end` for it. Returns
    /// immediately. Safe to call at any time.
    pub fn stop_speaking(&self) {
        let _serial = lock(&self.inner.speech_serial);
        self.stop_speaking_locked();
    }

    fn stop_speaking_locked(&self) {
        self.inner.speak_generation.fetch_add(1, Ordering::SeqCst);
    }

    /// True when Edge neural TTS is compiled into this binary. The Node bridge
    /// exposed `edgeTtsAvailable` from an import probe; the native runtime
    /// always ships the implementation, so this is a constant true (network
    /// failures still fall back per-utterance and surface via speak-end).
    pub fn edge_tts_available(&self) -> bool {
        true
    }

    /// Audition the current voice with the Node helper's test sentence,
    /// bypassing the neural failure cooldown like `/api/assistant/test-speech`.
    #[allow(dead_code)]
    pub fn speak_test(&self, voice_id: &str, persona: &str) -> bool {
        self.speak(ASSISTANT_VOICE_TEST_TEXT, voice_id, persona, true)
    }

    #[allow(dead_code)]
    pub fn is_started(&self) -> bool {
        self.inner.started.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn is_closing(&self) -> bool {
        self.inner.closing.load(Ordering::SeqCst)
    }

    /// Cancel listening and speech, tear down the tray icon/hotkey window,
    /// and join the tray thread. Worker threads observe cancellation and exit
    /// on their own; further events are suppressed. Idempotent.
    pub fn shutdown(&self) {
        let already_closing = self.inner.closing.swap(true, Ordering::SeqCst);
        if !already_closing {
            self.cancel_listening();
            self.stop_speaking();
            tray::request_quit(self.inner.tray_hwnd.load(Ordering::SeqCst));
        } else {
            // A concurrent/previous shutdown may still need the final join.
            tray::request_quit(self.inner.tray_hwnd.load(Ordering::SeqCst));
        }
        let current = thread::current().id();
        let handle = lock(&self.tray_thread).take();
        if let Some(handle) = handle {
            if handle.thread().id() != current {
                let _ = handle.join();
            }
        }
    }
}

impl Default for VoiceRuntime {
    fn default() -> Self {
        Self::new().0
    }
}

impl Drop for VoiceRuntime {
    fn drop(&mut self) {
        self.shutdown();
    }
}

// ---------------------------------------------------------------------------
// Listen worker.
// ---------------------------------------------------------------------------

fn listen_worker(inner: &Arc<RuntimeInner>, shared: &Arc<ListenShared>) {
    match shared.engine {
        ListenEngine::Local => {
            let mut on_ready = |culture: &str| inner.listen_ready(shared, culture);
            match sapi::recognize_once(&shared.canceled, &mut on_ready) {
                sapi::RecognizeOutcome::Transcript { text, confidence } => {
                    let text = normalize_transcript(&text);
                    if text.is_empty() {
                        inner.finish_listen(
                            shared,
                            VoiceEvent::VoiceError(VoiceErrorInfo::new(
                                VoiceErrorSource::Listen,
                                "no-match",
                                "The recognized phrase was empty.",
                            )),
                        );
                    } else {
                        inner.finish_listen(
                            shared,
                            VoiceEvent::Transcript(TranscriptEvent { text, confidence }),
                        );
                    }
                }
                sapi::RecognizeOutcome::Error { reason, detail } => {
                    inner.finish_listen(
                        shared,
                        VoiceEvent::VoiceError(VoiceErrorInfo::new(
                            VoiceErrorSource::Listen,
                            reason,
                            detail,
                        )),
                    );
                }
                sapi::RecognizeOutcome::Canceled => {}
            }
        }
        ListenEngine::Cloud => {
            if shared.canceled.load(Ordering::SeqCst) {
                return;
            }
            if audio::input_device_count() == 0 {
                inner.finish_listen(
                    shared,
                    VoiceEvent::VoiceError(VoiceErrorInfo::new(
                        VoiceErrorSource::Listen,
                        "no-microphone",
                        "No capture device is available.",
                    )),
                );
                return;
            }
            if !inner.listen_ready(shared, "") {
                return;
            }
            match audio::record_cloud_wav(&shared.canceled, audio::RecordTuning::default()) {
                audio::RecordOutcome::Captured(recorded) => {
                    let Some(path) = shared.file.clone() else {
                        inner.finish_listen(
                            shared,
                            VoiceEvent::VoiceError(VoiceErrorInfo::new(
                                VoiceErrorSource::Listen,
                                "audio-error",
                                "No output path was provided.",
                            )),
                        );
                        return;
                    };
                    match audio::write_wav_create_new(&path, recorded.rate, &recorded.pcm) {
                        Ok(()) => {
                            let meta = RecordingMeta {
                                path: path.clone(),
                                duration_ms: recorded.duration_ms,
                                rate: recorded.rate,
                                bytes: recorded.pcm.len(),
                            };
                            if !inner.handoff_recording(shared, meta) {
                                let _ = std::fs::remove_file(&path);
                            }
                        }
                        Err(error) => {
                            let _ = std::fs::remove_file(&path);
                            inner.finish_listen(
                                shared,
                                VoiceEvent::VoiceError(VoiceErrorInfo::new(
                                    VoiceErrorSource::Listen,
                                    "audio-error",
                                    error,
                                )),
                            );
                        }
                    }
                }
                audio::RecordOutcome::Failed(failure) => {
                    inner.finish_listen(
                        shared,
                        VoiceEvent::VoiceError(VoiceErrorInfo::new(
                            VoiceErrorSource::Listen,
                            failure.reason,
                            failure.detail,
                        )),
                    );
                }
                audio::RecordOutcome::Canceled => {}
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Speech workers.
// ---------------------------------------------------------------------------

enum LocalSpeechError {
    Canceled,
    Failed(String),
}

fn synthesize_and_play_local(
    inner: &Arc<RuntimeInner>,
    text: &str,
    generation: u64,
) -> Result<(), LocalSpeechError> {
    let dir = TempDir::create().map_err(LocalSpeechError::Failed)?;
    let wav_path = dir.path().join("speech.wav");
    // SAPI synthesis itself cannot be interrupted mid-utterance; it renders
    // far faster than real time. Cancellation is checked before playback, and
    // playback stops on the generation token within one poll interval.
    sapi::synthesize_local_to_wav(text, &wav_path).map_err(LocalSpeechError::Failed)?;
    if !inner.is_current_speech(generation) {
        return Err(LocalSpeechError::Canceled);
    }
    match audio::play_audio_file(&wav_path, &|| !inner.is_current_speech(generation)) {
        audio::PlaybackOutcome::Finished => Ok(()),
        audio::PlaybackOutcome::Canceled => Err(LocalSpeechError::Canceled),
        audio::PlaybackOutcome::Failed(error) => Err(LocalSpeechError::Failed(error)),
    }
}

fn finish_local_speech(inner: &Arc<RuntimeInner>, text: &str, generation: u64, info: SpeechInfo) {
    match synthesize_and_play_local(inner, text, generation) {
        Ok(()) => {
            inner.emit_if_current_speech(
                generation,
                VoiceEvent::SpeakEnd(SpeechEnd {
                    ok: true,
                    reason: String::new(),
                    info,
                }),
            );
        }
        Err(LocalSpeechError::Canceled) => {}
        Err(LocalSpeechError::Failed(error)) => {
            tracing::warn!("[ai-voice] local speech failed: {error}");
            inner.emit_if_current_speech(
                generation,
                VoiceEvent::SpeakEnd(SpeechEnd {
                    ok: false,
                    reason: "speech-failed".to_owned(),
                    info,
                }),
            );
        }
    }
}

/// Synthetic local fallback used by the Edge path. Emits `speak-start` with
/// the Windows engine and fallback metadata, then settles with `speak-end`.
fn run_local_fallback(
    inner: &Arc<RuntimeInner>,
    text: &str,
    generation: u64,
    requested_voice: &str,
    fallback_reason: &str,
) {
    let info = SpeechInfo {
        voice: requested_voice.to_owned(),
        engine: SpeechEngine::Windows,
        fallback: true,
        fallback_reason: fallback_reason.to_owned(),
    };
    if !inner.emit_if_current_speech(generation, VoiceEvent::SpeakStart(info.clone())) {
        return;
    }
    finish_local_speech(inner, text, generation, info);
}

fn run_edge_speech(
    inner: &Arc<RuntimeInner>,
    text: &str,
    requested_voice: &str,
    persona: &str,
    generation: u64,
) {
    let Some(voice_name) = requested_voice.strip_prefix("edge:") else {
        return;
    };
    let prosody = assistant_prosody(persona);
    let canceled = || !inner.is_current_speech(generation);
    let edge_info = SpeechInfo {
        voice: requested_voice.to_owned(),
        engine: SpeechEngine::Edge,
        fallback: false,
        fallback_reason: String::new(),
    };
    match edge::synthesize_edge(voice_name, text, &prosody, &canceled) {
        Ok(mp3) => {
            // Node notes neural success as soon as synthesis succeeds, even if
            // the generation was superseded while the request was finishing.
            inner.note_neural_success();
            if !inner.is_current_speech(generation) {
                return;
            }
            let dir = match TempDir::create() {
                Ok(dir) => dir,
                Err(error) => {
                    tracing::warn!("[ai-voice] edge audio temp dir failed: {error}");
                    run_local_fallback(inner, text, generation, requested_voice, "playback-failed");
                    return;
                }
            };
            let path = dir.path().join("speech.mp3");
            if let Err(error) = std::fs::write(&path, &mp3) {
                tracing::warn!("[ai-voice] edge audio write failed: {error}");
                run_local_fallback(inner, text, generation, requested_voice, "playback-failed");
                return;
            }
            if !inner.emit_if_current_speech(generation, VoiceEvent::SpeakStart(edge_info.clone()))
            {
                return;
            }
            match audio::play_audio_file(&path, &canceled) {
                audio::PlaybackOutcome::Finished => {
                    inner.emit_if_current_speech(
                        generation,
                        VoiceEvent::SpeakEnd(SpeechEnd {
                            ok: true,
                            reason: String::new(),
                            info: edge_info,
                        }),
                    );
                }
                audio::PlaybackOutcome::Canceled => {}
                audio::PlaybackOutcome::Failed(error) => {
                    tracing::warn!("[ai-voice] edge audio playback failed: {error}");
                    inner.emit_if_current_speech(
                        generation,
                        VoiceEvent::SpeakEnd(SpeechEnd {
                            ok: false,
                            reason: "speech-failed".to_owned(),
                            info: edge_info,
                        }),
                    );
                }
            }
        }
        Err(edge::EdgeSynthError::Canceled) => {}
        Err(error) => {
            // Node returns before noting cooldown if the generation changed.
            if !inner.is_current_speech(generation) {
                return;
            }
            inner.note_neural_failure();
            tracing::warn!(
                "[ai-voice] neural TTS unavailable, falling back to the local voice ({})",
                error.describe()
            );
            run_local_fallback(inner, text, generation, requested_voice, "synthesis-failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    fn temp_test_dir(label: &str) -> PathBuf {
        let dir = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join(format!("clt-voice-test-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn set_mtime(path: &Path, time: SystemTime) {
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // FILE_WRITE_ATTRIBUTES + FILE_FLAG_BACKUP_SEMANTICS also works for directories.
            let file = std::fs::OpenOptions::new()
                .access_mode(0x0100)
                .custom_flags(0x0200_0000)
                .open(path)
                .unwrap();
            file.set_modified(time).unwrap();
        }
        #[cfg(not(windows))]
        {
            let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
            file.set_modified(time).unwrap();
        }
    }

    #[test]
    fn temp_recording_path_pattern_is_strict() {
        let generated = assistant_temp_recording_path();
        let name = generated.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with("clt-assistant-"));
        assert!(name.ends_with(".wav"));
        assert!(is_assistant_temp_recording_path(&generated));
        let temp = std::env::temp_dir();
        let valid = uuid::Uuid::new_v4();
        assert!(is_assistant_temp_recording_path(
            &temp.join(format!("clt-assistant-{valid}.wav"))
        ));
        let upper = format!("CLT-ASSISTANT-{}.WAV", valid.to_string().to_uppercase());
        assert!(is_assistant_temp_recording_path(&temp.join(upper)));
        assert!(!is_assistant_temp_recording_path(
            &temp.join("clt-assistant-not-a-uuid.wav")
        ));
        assert!(!is_assistant_temp_recording_path(
            &temp.join("clt-assistant-00000000-0000-0000-0000-00000000000g.wav")
        ));
        assert!(!is_assistant_temp_recording_path(&temp.join(
            "clt-assistant-00000000-0000-0000-0000-000000000000.wav.tmp"
        )));
        assert!(!is_assistant_temp_recording_path(&PathBuf::from(
            "C:\\Windows\\win.ini"
        )));
        assert!(!is_assistant_temp_recording_path(
            &temp
                .join("nested")
                .join(format!("clt-assistant-{valid}.wav"))
        ));
        let separate = temp_test_dir("pattern");
        assert!(!is_assistant_temp_recording_path(
            &separate.join(format!("clt-assistant-{valid}.wav"))
        ));
        let _ = std::fs::remove_dir_all(&separate);
        // `tmp/../<valid>` resolves to the parent of tmp, not tmp itself.
        let escaped = temp.join("..").join(format!("clt-assistant-{valid}.wav"));
        assert!(!is_assistant_temp_recording_path(&escaped));
        // `tmp/./<valid>` resolves back into tmp and is accepted.
        let dotted = temp.join(".").join(format!("clt-assistant-{valid}.wav"));
        assert!(is_assistant_temp_recording_path(&dotted));
    }

    #[test]
    fn stale_cleanup_only_removes_own_old_artifacts() {
        let dir = temp_test_dir("cleanup");
        let now = now_unix_ms();
        let old = SystemTime::UNIX_EPOCH + Duration::from_millis(now - 25 * 60 * 60 * 1000);
        let recent = SystemTime::UNIX_EPOCH + Duration::from_millis(now - 60 * 1000);
        let uuid = uuid::Uuid::new_v4();

        let old_recording = dir.join(format!("clt-assistant-{uuid}.wav"));
        let new_recording = dir.join(format!("clt-assistant-{}.wav", uuid::Uuid::new_v4()));
        let invalid_recording = dir.join("clt-assistant-not-a-uuid.wav");
        let unrelated = dir.join("other-program.tmp");
        let old_tts_dir = dir.join(format!("clt-tts-{uuid}"));
        let old_tts_file = dir.join("clt-tts-not-a-directory");
        let new_tts_dir = dir.join(format!("clt-tts-{}", uuid::Uuid::new_v4()));
        for file in [
            &old_recording,
            &new_recording,
            &invalid_recording,
            &unrelated,
            &old_tts_file,
        ] {
            std::fs::write(file, b"data").unwrap();
        }
        std::fs::create_dir_all(old_tts_dir.join("nested")).unwrap();
        std::fs::write(old_tts_dir.join("nested").join("audio.mp3"), b"mp3").unwrap();
        std::fs::create_dir_all(&new_tts_dir).unwrap();
        std::fs::write(new_tts_dir.join("audio.mp3"), b"mp3").unwrap();
        // Node's age gate uses each entry's own mtime; set directory mtimes too.
        for path in [
            &old_recording,
            &invalid_recording,
            &unrelated,
            &old_tts_file,
            &old_tts_dir.join("nested").join("audio.mp3"),
            &old_tts_dir.join("nested"),
            &old_tts_dir,
        ] {
            set_mtime(path, old);
        }
        set_mtime(&new_recording, recent);
        set_mtime(&new_tts_dir.join("audio.mp3"), recent);
        set_mtime(&new_tts_dir, recent);
        let removed = cleanup_stale_assistant_temp_artifacts_in(&dir, STALE_TEMP_AGE_MS, now);
        assert_eq!(
            removed,
            2,
            "old recording + old tts directory (recording exists={}, tts dir exists={})",
            old_recording.exists(),
            old_tts_dir.exists()
        );
        assert!(!old_recording.exists());
        assert!(!old_tts_dir.exists());
        assert!(new_recording.exists(), "age gate keeps recent recordings");
        assert!(new_tts_dir.exists(), "age gate keeps recent tts dirs");
        assert!(
            invalid_recording.exists(),
            "non-UUID recordings are never touched"
        );
        assert!(unrelated.exists());
        assert!(
            old_tts_file.exists(),
            "clt-tts-* files (not dirs) are never touched"
        );
        // A zero age gate removes the recent owned artifacts too.
        let removed = cleanup_stale_assistant_temp_artifacts_in(&dir, 0, now);
        assert_eq!(removed, 2);
        assert!(!new_recording.exists());
        assert!(!new_tts_dir.exists());
        assert!(invalid_recording.exists());
        assert!(unrelated.exists());
        assert_eq!(
            cleanup_stale_assistant_temp_artifacts_in(&dir.join("missing"), 0, now),
            0
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn edge_voice_names_follow_node_regex() {
        assert!(valid_edge_voice_name("zh-CN-XiaoxiaoNeural"));
        assert!(valid_edge_voice_name("abcd"));
        assert!(valid_edge_voice_name(&"a".repeat(64)));
        assert!(!valid_edge_voice_name(&"a".repeat(65)));
        assert!(!valid_edge_voice_name("abc"));
        assert!(!valid_edge_voice_name(""));
        assert!(!valid_edge_voice_name("zh_CN-Xiaoxiao"));
        assert!(!valid_edge_voice_name("zh CN"));
        assert!(!valid_edge_voice_name("zh/CN"));
        assert!(!valid_edge_voice_name("晓晓Neural"));
    }

    #[test]
    fn speech_route_matches_desktop_voice_branch_order() {
        assert_eq!(
            plan_speech_route("windows", false, false),
            SpeechRoute::Local
        );
        assert_eq!(
            plan_speech_route("anything-else", true, false),
            SpeechRoute::Local
        );
        assert_eq!(
            plan_speech_route("edge:zh-CN-XiaoxiaoNeural", false, false),
            SpeechRoute::Edge
        );
        assert_eq!(
            plan_speech_route("edge:zh-CN-XiaoxiaoNeural", true, true),
            SpeechRoute::Edge
        );
        assert_eq!(
            plan_speech_route("edge:zh-CN-XiaoxiaoNeural", true, false),
            SpeechRoute::LocalFallback { reason: "cooldown" }
        );
        assert_eq!(
            plan_speech_route("edge:bad voice", true, false),
            SpeechRoute::LocalFallback {
                reason: "invalid-voice"
            },
            "invalid-voice is checked before cooldown"
        );
        assert_eq!(
            plan_speech_route("edge:", false, false),
            SpeechRoute::LocalFallback {
                reason: "invalid-voice"
            }
        );
        assert_eq!(
            plan_speech_route("EDGE:zh-CN-XiaoxiaoNeural", false, false),
            SpeechRoute::Local
        );
    }

    #[test]
    fn neural_cooldown_matches_two_minute_node_window() {
        assert_eq!(NEURAL_COOLDOWN_MS, 120_000);
        let mut cooldown = NeuralCooldown::new(NEURAL_COOLDOWN_MS);
        assert!(!cooldown.is_cooling(1_000));
        cooldown.note_failure(1_000);
        assert_eq!(cooldown.until_ms(), 121_000);
        assert!(cooldown.is_cooling(1_000));
        assert!(cooldown.is_cooling(120_999));
        assert!(
            !cooldown.is_cooling(121_000),
            "expires at now + cooldown exactly like Node > now"
        );
        cooldown.note_success();
        assert!(!cooldown.is_cooling(1_000));
        assert_eq!(cooldown.until_ms(), 0);
        let mut disabled = NeuralCooldown::new(0);
        disabled.note_failure(500);
        assert_eq!(disabled.until_ms(), 0);
        assert!(!disabled.is_cooling(500));
        cooldown.note_failure(u64::MAX - 10);
        assert_eq!(
            cooldown.until_ms(),
            u64::MAX,
            "saturates instead of overflowing"
        );
    }

    #[test]
    fn transcript_normalization_collapses_whitespace_and_clips() {
        assert_eq!(normalize_transcript("  hello \n\t world  "), "hello world");
        assert_eq!(normalize_transcript("你好\u{3000}世界"), "你好 世界");
        assert_eq!(normalize_transcript("   "), "");
        assert_eq!(normalize_transcript("a\u{0001}b"), "a\u{0001}b");
        assert_eq!(
            truncate_utf16(&"a".repeat(4100), TRANSCRIPT_MAX_CHARS),
            "a".repeat(4000)
        );
        let emoji = "😀".repeat(2001); // 4002 UTF-16 units
        let clipped = truncate_utf16(&emoji, TRANSCRIPT_MAX_CHARS);
        assert_eq!(clipped.encode_utf16().count(), 4000);
        assert_eq!(clipped, "😀".repeat(2000));
    }

    #[test]
    fn event_json_shapes_line_up_with_node_bridge_fields() {
        let ready = VoiceEvent::Ready(VoiceReady {
            hotkey: ASSISTANT_HOTKEY_LABEL.to_owned(),
            hotkey_registered: true,
            culture: "zh-CN".to_owned(),
            recognizers: 1,
            voices: 3,
        });
        assert_eq!(
            serde_json::to_value(&ready).unwrap(),
            serde_json::json!({
                "type": "ready",
                "hotkey": "Ctrl+Alt+Space",
                "hotkeyRegistered": true,
                "culture": "zh-CN",
                "recognizers": 1,
                "voices": 3
            })
        );
        assert_eq!(
            serde_json::to_value(VoiceEvent::Hotkey {
                source: HotkeySource::Tray
            })
            .unwrap(),
            serde_json::json!({ "type": "hotkey", "source": "tray" })
        );
        assert_eq!(
            serde_json::to_value(VoiceEvent::ListenReady {
                culture: "zh-CN".into(),
                engine: ListenEngine::Local
            })
            .unwrap(),
            serde_json::json!({ "type": "listen-ready", "culture": "zh-CN", "engine": "local" })
        );
        assert_eq!(
            serde_json::to_value(VoiceEvent::Transcript(TranscriptEvent {
                text: "你好".into(),
                confidence: Some(0.75)
            }))
            .unwrap(),
            serde_json::json!({ "type": "transcript", "text": "你好", "confidence": 0.75 })
        );
        assert_eq!(
            serde_json::to_value(VoiceEvent::Recorded(RecordingMeta {
                path: PathBuf::from("C:\\Temp\\clt-assistant-test.wav"),
                duration_ms: 2100,
                rate: 16_000,
                bytes: 67_200,
            }))
            .unwrap(),
            serde_json::json!({
                "type": "recorded",
                "path": "C:\\Temp\\clt-assistant-test.wav",
                "durationMs": 2100,
                "rate": 16000,
                "bytes": 67200
            })
        );
        let error = VoiceEvent::VoiceError(VoiceErrorInfo::new(
            VoiceErrorSource::Listen,
            "no-speech",
            "no speech detected",
        ));
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({
                "type": "voice-error",
                "source": "listen",
                "reason": "no-speech",
                "detail": "no speech detected"
            })
        );
        let info = SpeechInfo {
            voice: "edge:zh-CN-XiaoxiaoNeural".into(),
            engine: SpeechEngine::Windows,
            fallback: true,
            fallback_reason: "synthesis-failed".into(),
        };
        assert_eq!(
            serde_json::to_value(VoiceEvent::SpeakStart(info.clone())).unwrap(),
            serde_json::json!({
                "type": "speak-start",
                "voice": "edge:zh-CN-XiaoxiaoNeural",
                "engine": "windows",
                "fallback": true,
                "fallbackReason": "synthesis-failed"
            })
        );
        let end = SpeechEnd {
            ok: false,
            reason: "speech-failed".into(),
            info,
        };
        assert_eq!(
            serde_json::to_value(VoiceEvent::SpeakEnd(end)).unwrap(),
            serde_json::json!({
                "type": "speak-end",
                "ok": false,
                "reason": "speech-failed",
                "voice": "edge:zh-CN-XiaoxiaoNeural",
                "engine": "windows",
                "fallback": true,
                "fallbackReason": "synthesis-failed"
            })
        );
        // Round-trips through Deserialize as well.
        let parsed: VoiceEvent = serde_json::from_value(serde_json::json!({
            "type": "speak-end", "ok": true, "reason": "",
            "voice": "windows", "engine": "windows", "fallback": false, "fallbackReason": ""
        }))
        .unwrap();
        assert!(matches!(
            parsed,
            VoiceEvent::SpeakEnd(SpeechEnd { ok: true, .. })
        ));
    }

    #[test]
    fn runtime_rejects_commands_before_ready_and_marks_closing() {
        let (runtime, mut receiver) = VoiceRuntime::new();
        assert!(runtime.edge_tts_available());
        assert!(!runtime.is_started());
        assert!(
            !runtime.speak("   ", "windows", "warm", false),
            "empty text is rejected"
        );
        assert!(
            receiver.try_recv().is_err(),
            "no events for an empty utterance"
        );
        assert!(runtime.listen(ListenEngine::Local, None));
        runtime.cancel_listening();
        // The canceled local attempt must not emit a transcript/error afterwards.
        std::thread::sleep(Duration::from_millis(250));
        while let Ok(event) = receiver.try_recv() {
            assert!(
                !matches!(event, VoiceEvent::Transcript(_) | VoiceEvent::Recorded(_)),
                "canceled listen must not settle: {event:?}"
            );
        }
        runtime.shutdown();
        assert!(runtime.is_closing());
        assert!(!runtime.listen(ListenEngine::Local, None));
        assert!(!runtime.speak("hello", "windows", "warm", false));
        assert!(!runtime.start(None), "cannot start after shutdown");
    }

    #[test]
    fn listen_phase_blocks_events_after_cancel_and_keeps_handed_off_files() {
        let (sender, mut receiver) = unbounded_channel();
        let inner = RuntimeInner::new(sender, NEURAL_COOLDOWN_MS);
        let dir = temp_test_dir("phase");

        // Canceled active attempt: no ready/final/handoff events, temp file removed.
        let canceled_path = dir.join("canceled.wav");
        std::fs::write(&canceled_path, b"partial").unwrap();
        let canceled = Arc::new(ListenShared {
            id: 1,
            engine: ListenEngine::Cloud,
            file: Some(canceled_path.clone()),
            phase: Mutex::new(ListenPhase::Active),
            canceled: AtomicBool::new(false),
        });
        *lock(&inner.listen) = Some(canceled.clone());
        inner.cancel_listen_shared(&canceled);
        assert!(canceled.canceled.load(Ordering::SeqCst));
        assert_eq!(*lock(&canceled.phase), ListenPhase::Canceled);
        assert!(
            !canceled_path.exists(),
            "cancel removes an un-handed-off temp WAV"
        );
        assert!(!inner.listen_ready(&canceled, ""));
        let meta = RecordingMeta {
            path: canceled_path.clone(),
            duration_ms: 0,
            rate: 16_000,
            bytes: 0,
        };
        assert!(!inner.handoff_recording(&canceled, meta.clone()));
        inner.finish_listen(
            &canceled,
            VoiceEvent::Transcript(TranscriptEvent {
                text: "late".into(),
                confidence: None,
            }),
        );
        assert!(
            receiver.try_recv().is_err(),
            "canceled attempt stays silent"
        );

        // Active attempt handed off: event delivered, slot cleared, file kept.
        let file = dir.join("kept.wav");
        std::fs::write(&file, b"wav").unwrap();
        let active = Arc::new(ListenShared {
            id: 2,
            engine: ListenEngine::Cloud,
            file: Some(file.clone()),
            phase: Mutex::new(ListenPhase::Active),
            canceled: AtomicBool::new(false),
        });
        *lock(&inner.listen) = Some(active.clone());
        let kept_meta = RecordingMeta {
            path: file.clone(),
            duration_ms: 42,
            rate: 16_000,
            bytes: 3,
        };
        assert!(inner.handoff_recording(&active, kept_meta.clone()));
        assert_eq!(*lock(&active.phase), ListenPhase::HandedOff);
        assert!(
            lock(&inner.listen).is_none(),
            "handoff clears the active slot"
        );
        match receiver.try_recv() {
            Ok(VoiceEvent::Recorded(recorded)) => assert_eq!(recorded, kept_meta),
            other => panic!("expected recorded event, got {other:?}"),
        }
        // A handed-off recording is owned by the bridge: cancellation must not
        // delete its file or emit further events.
        inner.cancel_listen_shared(&active);
        assert!(file.exists());
        assert!(!inner.handoff_recording(&active, kept_meta));
        inner.finish_listen(
            &active,
            VoiceEvent::Transcript(TranscriptEvent {
                text: "late".into(),
                confidence: None,
            }),
        );
        assert!(receiver.try_recv().is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "live Windows diagnostics: registers the global hotkey and tray icon briefly"]
    fn live_ready_event_and_shutdown() {
        let (runtime, mut receiver) = VoiceRuntime::new();
        assert!(runtime.start(None));
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        let mut ready = None;
        while std::time::Instant::now() < deadline {
            match receiver.try_recv() {
                Ok(VoiceEvent::Ready(info)) => {
                    ready = Some(info);
                    break;
                }
                Ok(other) => println!("event before ready: {other:?}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        let ready = ready.expect("tray thread should emit Ready");
        println!("voice ready: {ready:?}");
        assert_eq!(ready.hotkey, "Ctrl+Alt+Space");
        let started = std::time::Instant::now();
        runtime.shutdown();
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "shutdown must join promptly"
        );
    }

    #[test]
    #[ignore = "live Windows diagnostics: synthesizes and audibly plays a short local SAPI utterance"]
    fn live_local_speech_round_trip() {
        let (runtime, mut receiver) = VoiceRuntime::new();
        assert!(runtime.speak("你好，这是本机离线语音测试。", "windows", "warm", false));
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let mut saw_start = false;
        let mut saw_end = false;
        while std::time::Instant::now() < deadline && !saw_end {
            match receiver.try_recv() {
                Ok(VoiceEvent::SpeakStart(info)) => {
                    println!("speak-start: {info:?}");
                    saw_start = true;
                }
                Ok(VoiceEvent::SpeakEnd(end)) => {
                    println!("speak-end: {end:?}");
                    assert!(end.ok, "local speech should finish: {end:?}");
                    assert_eq!(end.info.engine, SpeechEngine::Windows);
                    saw_end = true;
                }
                Ok(other) => println!("event: {other:?}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        assert!(saw_start && saw_end);
        runtime.shutdown();
    }

    #[test]
    #[ignore = "live network/audio diagnostics: synthesizes and audibly plays a short Edge neural utterance"]
    fn live_edge_speech_round_trip() {
        let (runtime, mut receiver) = VoiceRuntime::new();
        assert!(runtime.edge_tts_available());
        assert!(runtime.speak(
            "你好，这是 CLT 云端自然语音测试。",
            "edge:zh-CN-XiaoxiaoNeural",
            "warm",
            false
        ));
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        let mut saw_start = false;
        let mut saw_end = false;
        while std::time::Instant::now() < deadline && !saw_end {
            match receiver.try_recv() {
                Ok(VoiceEvent::SpeakStart(info)) => {
                    println!("speak-start: {info:?}");
                    assert_eq!(info.engine, SpeechEngine::Edge);
                    assert!(!info.fallback);
                    saw_start = true;
                }
                Ok(VoiceEvent::SpeakEnd(end)) => {
                    println!("speak-end: {end:?}");
                    assert!(end.ok, "edge speech should finish: {end:?}");
                    assert_eq!(end.info.engine, SpeechEngine::Edge);
                    saw_end = true;
                }
                Ok(other) => println!("event: {other:?}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        assert!(saw_start && saw_end);
        runtime.shutdown();
    }

    #[test]
    #[ignore = "live audio diagnostics: opens the default microphone for one cloud capture attempt (speak or stay silent)"]
    fn live_cloud_listen_capture_or_honest_error() {
        let (runtime, mut receiver) = VoiceRuntime::new();
        assert!(runtime.listen(ListenEngine::Cloud, None));
        let deadline = std::time::Instant::now() + Duration::from_secs(25);
        let mut listened_ready = false;
        let mut settled = false;
        while std::time::Instant::now() < deadline && !settled {
            match receiver.try_recv() {
                Ok(VoiceEvent::ListenReady { culture, engine }) => {
                    println!("listen-ready: engine={engine:?} culture={culture:?}");
                    assert_eq!(engine, ListenEngine::Cloud);
                    assert!(culture.is_empty());
                    listened_ready = true;
                }
                Ok(VoiceEvent::Recorded(meta)) => {
                    println!("recorded: {meta:?}");
                    assert!(listened_ready);
                    assert!(is_assistant_temp_recording_path(&meta.path));
                    assert!(audio::CLOUD_RECORD_RATES.contains(&meta.rate));
                    let bytes = std::fs::read(&meta.path).unwrap();
                    assert_eq!(bytes.len(), meta.bytes + 44);
                    assert_eq!(&bytes[..4], b"RIFF");
                    assert_eq!(&bytes[8..12], b"WAVE");
                    assert_eq!(
                        u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
                        meta.rate
                    );
                    // The test owns the handed-off file: clean it up.
                    let _ = std::fs::remove_file(&meta.path);
                    settled = true;
                }
                Ok(VoiceEvent::VoiceError(error)) => {
                    println!("honest listen error: {error:?}");
                    assert_eq!(error.source, VoiceErrorSource::Listen);
                    assert!(matches!(
                        error.reason.as_str(),
                        "no-microphone" | "no-speech" | "audio-error"
                    ));
                    settled = true;
                }
                Ok(other) => println!("event: {other:?}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        runtime.cancel_listening();
        runtime.shutdown();
        assert!(
            settled,
            "cloud listen must settle with recorded metadata or an honest error"
        );
    }
}

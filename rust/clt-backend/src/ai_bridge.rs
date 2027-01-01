//! Rust port of the local AI Bridge (`ai/bridge.mjs`).
//!
//! A loopback-only (`127.0.0.1`) HTTP + WebSocket service that owns provider
//! credentials and talks to external model APIs on behalf of the wallpaper HUD.
//! It serves the existing AI console (`ai/admin.html`, `admin.css`, `admin.js`
//! and the same-origin fonts), exposes the same `/api/*` endpoints as the Node
//! bridge, streams chat as NDJSON and broadcasts the HUD `clt-ai` protocol over
//! `/ws`.
//!
//! Layout:
//! * this file: service lifecycle, configuration/persistence, provider registry
//!   and refresh, HTTP routing/static assets, WebSocket protocol and payloads;
//! * [`assistant`]: desktop assistant orchestration (history, prompts, voice
//!   phase machine, cloud STT upload, speech/audition);
//! * [`chat`]: the single-active-chat streaming engine;
//! * [`text`]: pure helpers (redaction, validation, cached model sanitising,
//!   assistant prompt/context builders, temp-file helpers).
//!
//! Security invariants: credentials never appear in API/WS payloads, logs or
//! error messages; `/api/*` requires the shared token (constant-time compare);
//! untrusted `Origin` headers are rejected for API, static and WS requests; only
//! the seven allow-listed console fonts are served.
//!
//! Voice integration: the bridge owns all assistant orchestration that does not
//! need audio hardware. A desktop voice module implements [`VoiceRuntime`]
//! (commands: start, start/cancel listening, speak, stop speaking, dispose) and
//! reports events by sending [`VoiceEvent`] values on the channel supplied via
//! `BridgeOptions::voice_events` (or by calling [`AiBridge::handle_voice_event`]
//! directly). Without a runtime the assistant is honestly reported as not
//! ready, while settings, STT metadata and conversation reset still work.

#[path = "ai_bridge/assistant.rs"]
mod assistant;
#[path = "ai_bridge/chat.rs"]
mod chat;
#[path = "ai_bridge/text.rs"]
mod text;

#[allow(unused_imports)]
pub use text::DisabledVoice;
pub use text::{
    AI_BRIDGE_SERVER, AI_BRIDGE_VERSION, CachedModel, HttpError, LastSpeech, ListenOptions,
    SpeakEventInfo, SpeakOptions, VoiceEvent, VoiceReadyInfo, VoiceRuntime, origin_allowed,
    token_matches,
};
use self::assistant::cleanup_stale_assistant_temp_artifacts;
use text::*;

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::time::Duration;

use anyhow::{Context as _, anyhow, bail};
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::ws::{CloseFrame, Message as WsMessage, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::header;
use axum::http::{HeaderMap, Method};
use axum::response::Response;
use axum::routing::any;
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{Map, Value, json};
use tokio::sync::{Mutex, mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::ai_providers::{
    self, ChatMessage, PROVIDER_DEFS, ProviderDef, ProviderError, get_provider_def,
};

/* -------------------------------------------------------------------------- */
/* Public options                                                              */
/* -------------------------------------------------------------------------- */

/// Options for [`start_ai_bridge`]. Mirrors the Node `startAiBridge(options)`
/// object; `token` is mandatory and the bridge always binds `127.0.0.1`.
pub struct BridgeOptions {
    /// Loopback port; `0` asks the OS for an ephemeral port (useful in tests).
    pub port: u16,
    /// Shared local token; must be non-empty.
    pub token: String,
    /// Data directory for `ai-config.json` / `ai-models.json`. Defaults to
    /// `CLT_AI_DATA_DIR` (from `env`) else `%APPDATA%\CLT-ORBITAL`.
    pub data_dir: Option<PathBuf>,
    /// Directory holding `admin.html`, `admin.css`, `admin.js` and
    /// `assets/fonts/*`. If omitted it is resolved from `CLT_AI_ASSET_DIR`, the
    /// executable directory, the current directory and finally the build-time
    /// repository `ai/` directory (see [`resolve_assets_dir`]).
    pub assets_dir: Option<PathBuf>,
    /// Environment used for provider key/base fallbacks and the data-dir /
    /// refresh-interval variables. Defaults to a snapshot of `std::env::vars()`.
    pub env: Option<HashMap<String, String>>,
    pub verbose: bool,
    /// Enable desktop assistant mode (voice runtime, assistant chat prompt).
    pub assistant: bool,
    /// Explicit refresh interval (clamped 50 ms .. 30 days; 0 -> 6 h default).
    /// When `None`, the `CLT_AI_MODEL_REFRESH_MS` env value is used (min 60 s).
    pub refresh_interval_ms: Option<u64>,
    /// HUD idle delay after done/error (capped at 10 minutes; default 10 s).
    pub idle_after_done_ms: Option<u64>,
    /// Desktop voice command sink (`voice.rs`).
    pub voice: Option<Arc<dyn VoiceRuntime>>,
    /// Desktop voice event source; the bridge spawns a task consuming it when
    /// `assistant` mode is enabled.
    pub voice_events: Option<mpsc::UnboundedReceiver<VoiceEvent>>,
    /// Optional callback returning the companion telemetry snapshot used only
    /// for the opt-in read-only assistant context.
    pub get_desktop_snapshot: Option<Arc<dyn Fn() -> Option<Value> + Send + Sync>>,
    /// Diagnostics sink (always-on startup lines and verbose refresh lines).
    pub log: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    /// Warning sink.
    pub warn: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    /// Temp directory for assistant recordings (defaults to the OS temp dir).
    pub temp_dir: Option<PathBuf>,
    /// Allowlisted native desktop actions (console/chat/voice + rules).
    pub actions: Option<Arc<crate::actions::ActionEngine>>,
}

impl Default for BridgeOptions {
    fn default() -> Self {
        Self {
            port: 17891,
            token: String::new(),
            data_dir: None,
            assets_dir: None,
            env: None,
            verbose: false,
            assistant: false,
            refresh_interval_ms: None,
            idle_after_done_ms: None,
            voice: None,
            voice_events: None,
            get_desktop_snapshot: None,
            log: None,
            warn: None,
            temp_dir: None,
            actions: None,
        }
    }
}

impl fmt::Debug for BridgeOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BridgeOptions")
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("data_dir", &self.data_dir)
            .field("assets_dir", &self.assets_dir)
            .field("verbose", &self.verbose)
            .field("assistant", &self.assistant)
            .finish_non_exhaustive()
    }
}

/* -------------------------------------------------------------------------- */
/* Internal state                                                              */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct ProviderEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssistantSettings {
    desktop_context: bool,
    speech: bool,
    voice: String,
    persona: String,
    stt_engine: String,
    stt_provider: String,
    stt_model: String,
    stt_language: String,
}

impl Default for AssistantSettings {
    fn default() -> Self {
        Self {
            desktop_context: false,
            speech: true,
            voice: DEFAULT_ASSISTANT_VOICE.to_string(),
            persona: DEFAULT_ASSISTANT_PERSONA.to_string(),
            stt_engine: "local".to_string(),
            stt_provider: String::new(),
            stt_model: DEFAULT_ASSISTANT_STT_MODEL.to_string(),
            stt_language: "auto".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConfigFile {
    version: u32,
    active_provider: String,
    active_model: String,
    providers: BTreeMap<String, ProviderEntry>,
    assistant: AssistantSettings,
}

impl ConfigFile {
    fn empty() -> Self {
        Self {
            version: 1,
            active_provider: String::new(),
            active_model: String::new(),
            providers: BTreeMap::new(),
            assistant: AssistantSettings::default(),
        }
    }
}

#[derive(Debug, Default)]
struct ProviderRuntime {
    models: Vec<CachedModel>,
    updated_at: Option<i64>,
    last_attempt_at: Option<i64>,
    error: String,
    refreshing: bool,
}

#[derive(Debug, Clone)]
struct BridgeState {
    phase: &'static str,
    provider: String,
    model: String,
    user_text: String,
    assistant_text: String,
    error: String,
}

impl BridgeState {
    fn idle(provider: String, model: String) -> Self {
        Self {
            phase: "idle",
            provider,
            model,
            user_text: String::new(),
            assistant_text: String::new(),
            error: String::new(),
        }
    }
}

#[derive(Debug, Clone)]
struct ResolvedProvider {
    key: String,
    key_source: &'static str,
    env_key_name: String,
    base_url: String,
    base_url_source: &'static str,
    env_base_name: String,
    stored_base_url: String,
    has_stored_key: bool,
}

/// Per-chat cancellation state shared between the active-chat slot, `/api/stop`
/// and the response-body drop guard.
struct ChatCancel {
    stop_requested: AtomicBool,
    client_gone: AtomicBool,
    finished: AtomicBool,
    tx: watch::Sender<bool>,
}

impl ChatCancel {
    fn new() -> (Arc<Self>, watch::Receiver<bool>) {
        let (tx, rx) = watch::channel(false);
        (
            Arc::new(Self {
                stop_requested: AtomicBool::new(false),
                client_gone: AtomicBool::new(false),
                finished: AtomicBool::new(false),
                tx,
            }),
            rx,
        )
    }

    fn request_stop(&self) {
        self.stop_requested.store(true, Ordering::SeqCst);
        let _ = self.tx.send(true);
    }

    fn request_client_gone(&self) {
        self.client_gone.store(true, Ordering::SeqCst);
        let _ = self.tx.send(true);
    }

    fn is_requested(&self) -> bool {
        self.stop_requested.load(Ordering::SeqCst) || self.client_gone.load(Ordering::SeqCst)
    }
}

struct ActiveChat {
    id: u64,
    assistant: bool,
    #[allow(dead_code)]
    provider: String,
    #[allow(dead_code)]
    model: String,
    #[allow(dead_code)]
    key: String,
    cancel: Arc<ChatCancel>,
}

/// Cancellation token for assistant turns / cloud transcription uploads.
struct TurnCancel {
    cancelled: AtomicBool,
    tx: watch::Sender<bool>,
}

impl TurnCancel {
    fn new() -> (Arc<Self>, watch::Receiver<bool>) {
        let (tx, rx) = watch::channel(false);
        (
            Arc::new(Self {
                cancelled: AtomicBool::new(false),
                tx,
            }),
            rx,
        )
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let _ = self.tx.send(true);
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone)]
struct SttTarget {
    ok: bool,
    message: String,
    engine: &'static str,
    kind: &'static str,
    #[allow(dead_code)]
    provider_id: String,
    #[allow(dead_code)]
    provider_name: String,
    key: String,
    endpoint: String,
    model: String,
    language: String,
}

impl SttTarget {
    fn failed(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            message: message.into(),
            engine: "cloud",
            kind: "",
            provider_id: String::new(),
            provider_name: String::new(),
            key: String::new(),
            endpoint: String::new(),
            model: String::new(),
            language: "auto".to_string(),
        }
    }

    fn local() -> Self {
        Self {
            ok: true,
            message: String::new(),
            engine: "local",
            kind: "",
            provider_id: String::new(),
            provider_name: String::new(),
            key: String::new(),
            endpoint: String::new(),
            model: String::new(),
            language: "auto".to_string(),
        }
    }
}

#[derive(Debug, Clone)]
struct PendingTurn {
    voice: String,
    persona: String,
    stt_target: SttTarget,
    recording_path: Option<PathBuf>,
}

#[derive(Debug, Clone)]
struct PendingSpeech {
    requested_voice: String,
    #[allow(dead_code)]
    requested_engine: String,
}

struct SpeechTest {
    id: u64,
    tx: oneshot::Sender<Result<(), VoiceTestError>>,
}

#[derive(Debug, Clone)]
struct TurnStyle {
    voice: String,
    persona: String,
}

struct ActiveTurn {
    id: u64,
    cancel: Arc<TurnCancel>,
    style: TurnStyle,
}

#[derive(Debug, Clone)]
struct VoiceTestError {
    status: u16,
    message: String,
}

impl VoiceTestError {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

#[derive(Default)]
struct AssistantState {
    history: Vec<ChatMessage>,
    voice_ready: bool,
    hotkey: String,
    hotkey_registered: bool,
    culture: String,
    recognizers: u32,
    voices: u32,
    voice_error: String,
    listening: bool,
    speaking: bool,
    pending_turn: Option<PendingTurn>,
    pending_speech: Option<PendingSpeech>,
    speech_test: Option<SpeechTest>,
    last_speech: Option<LastSpeech>,
    edge_tts_available: Option<bool>,
    transcribe_cancel: Option<Arc<TurnCancel>>,
    turn: Option<ActiveTurn>,
    speak_token: u64,
    next_turn_id: u64,
    next_speech_test_id: u64,
}

struct Inner {
    config: ConfigFile,
    state: BridgeState,
    providers: Vec<ProviderRuntime>,
    assistant: AssistantState,
    active_chat: Option<ActiveChat>,
    clients: BTreeMap<u64, mpsc::Sender<String>>,
    idle_token: u64,
    next_chat_id: u64,
    last_persist_error: Option<String>,
}

impl Inner {
    fn new() -> Self {
        Self {
            config: ConfigFile::empty(),
            state: BridgeState::idle(String::new(), String::new()),
            providers: (0..PROVIDER_DEFS.len())
                .map(|_| ProviderRuntime::default())
                .collect(),
            assistant: AssistantState::default(),
            active_chat: None,
            clients: BTreeMap::new(),
            idle_token: 0,
            next_chat_id: 0,
            last_persist_error: None,
        }
    }

    /// Broadcast one serialized envelope to every connected HUD client. Slow or
    /// dead clients are skipped/removed (the Node bridge's `bufferedAmount`
    /// guard); a fresh client always receives hello+state on connect.
    fn broadcast(&mut self, text: &str) {
        let mut dead = Vec::new();
        for (id, sender) in self.clients.iter() {
            match sender.try_send(text.to_string()) {
                Ok(()) => {}
                Err(mpsc::error::TrySendError::Full(_)) => {}
                Err(mpsc::error::TrySendError::Closed(_)) => dead.push(*id),
            }
        }
        for id in dead {
            self.clients.remove(&id);
        }
    }
}

struct Asset {
    body: Bytes,
    content_type: &'static str,
}

/* -------------------------------------------------------------------------- */
/* Public payload shapes (must match ai/admin.js and the Node bridge)          */
/* -------------------------------------------------------------------------- */

#[derive(Serialize)]
struct ServerInfo {
    name: &'static str,
    version: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderSnapshot {
    id: String,
    name: String,
    region: String,
    protocol: String,
    model_list_kind: String,
    note: String,
    docs_url: String,
    editable_base_url: bool,
    allow_no_key: bool,
    stt_kind: String,
    env_keys: Vec<String>,
    env_base_names: Vec<String>,
    base_url: String,
    base_url_source: &'static str,
    stored_base_url: String,
    key_source: &'static str,
    key_present: bool,
    key_mask: String,
    stored_key_present: bool,
    env_key_name: String,
    env_base_name: String,
    models: Vec<CachedModel>,
    model_count: usize,
    updated_at: Option<i64>,
    last_attempt_at: Option<i64>,
    error: String,
    refreshing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LastSpeechPayload {
    requested_voice: String,
    engine: String,
    fallback: bool,
    fallback_reason: String,
    ok: Option<bool>,
    interrupted: bool,
    at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssistantPayload {
    enabled: bool,
    voice_ready: bool,
    hotkey: String,
    hotkey_registered: bool,
    culture: String,
    recognizers: u32,
    voices: u32,
    listening: bool,
    speaking: bool,
    testing_speech: bool,
    busy: bool,
    desktop_context: bool,
    speech: bool,
    voice: String,
    persona: String,
    stt_engine: String,
    stt_provider: String,
    stt_model: String,
    stt_language: String,
    stt_ready: bool,
    stt_message: String,
    edge_tts_available: Option<bool>,
    last_speech: Option<LastSpeechPayload>,
    history_messages: usize,
    error: String,
}

#[derive(Serialize)]
struct AssistantResponse {
    ok: bool,
    assistant: AssistantPayload,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProvidersPayload {
    ok: bool,
    server: ServerInfo,
    active_provider: String,
    active_model: String,
    active_provider_name: String,
    phase: String,
    busy: bool,
    providers: Vec<ProviderSnapshot>,
    refresh_interval_ms: u64,
    updated_at: i64,
    assistant: AssistantPayload,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusPayload {
    ok: bool,
    server: &'static str,
    version: &'static str,
    active_provider: String,
    active_model: String,
    phase: String,
    busy: bool,
    refresh_interval_ms: u64,
    capabilities: Vec<&'static str>,
    assistant: AssistantPayload,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StopPayload {
    ok: bool,
    stopped: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PresenceIgnoredPayload {
    ok: bool,
    ignored: bool,
    busy: bool,
}

/* -------------------------------------------------------------------------- */
/* AiBridge                                                                    */
/* -------------------------------------------------------------------------- */

pub struct AiBridge {
    token: String,
    #[allow(dead_code)]
    requested_port: u16,
    port: AtomicU16,
    local_addr: std::sync::Mutex<Option<SocketAddr>>,
    data_dir: PathBuf,
    config_path: PathBuf,
    cache_path: PathBuf,
    temp_dir: PathBuf,
    env: HashMap<String, String>,
    verbose: bool,
    log_fn: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    warn_fn: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    assistant_requested: bool,
    voice: Option<Arc<dyn VoiceRuntime>>,
    get_desktop_snapshot: Option<Arc<dyn Fn() -> Option<Value> + Send + Sync>>,
    refresh_interval_ms: u64,
    idle_after_done_ms: u64,
    assets: HashMap<String, Asset>,
    client: reqwest::Client,
    inner: Mutex<Inner>,
    persist_gate: Mutex<()>,
    provider_gates: Vec<Arc<Mutex<()>>>,
    closing: AtomicBool,
    next_client_id: AtomicU64,
    shutdown_tx: watch::Sender<bool>,
    server_task: Mutex<Option<JoinHandle<()>>>,
    refresh_task: Mutex<Option<JoinHandle<()>>>,
    initial_refresh: Mutex<Option<JoinHandle<()>>>,
    voice_task: Mutex<Option<JoinHandle<()>>>,
    voice_events: Mutex<Option<mpsc::UnboundedReceiver<VoiceEvent>>>,
    actions: Option<Arc<crate::actions::ActionEngine>>,
}

impl AiBridge {
    #[allow(dead_code)]
    pub fn version() -> &'static str {
        AI_BRIDGE_VERSION
    }

    /// Actual bound loopback port (resolved after `start_ai_bridge`).
    pub fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn local_addr(&self) -> Option<SocketAddr> {
        *self.local_addr.lock().ok()?
    }

    #[allow(dead_code)]
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn is_closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }

    pub fn now(&self) -> i64 {
        chrono::Utc::now().timestamp_millis()
    }

    fn log_line(&self, line: &str) {
        if let Some(log) = &self.log_fn {
            log(line);
        } else {
            tracing::info!(target: "ai_bridge", "{line}");
        }
    }

    fn warn_line(&self, line: &str) {
        if let Some(warn) = &self.warn_fn {
            warn(line);
        } else {
            tracing::warn!(target: "ai_bridge", "{line}");
        }
    }

    /// Await the startup model refresh (the Node bridge exposes this as
    /// `bridge.initialRefresh`). Safe to call more than once.
    #[allow(dead_code)]
    pub async fn wait_initial_refresh(&self) {
        let handle = self.initial_refresh.lock().await.take();
        if let Some(handle) = handle {
            let _ = handle.await;
        }
    }

    #[allow(dead_code)]
    pub async fn last_persist_error(&self) -> Option<String> {
        self.inner.lock().await.last_persist_error.clone()
    }

    /// Stop the bridge: cancel any active chat/turn, dispose the voice runtime,
    /// close HUD sockets, stop timers and shut the HTTP server down (bounded to
    /// 500 ms like the Node `close()`).
    pub async fn close(self: &Arc<Self>) {
        if self.closing.swap(true, Ordering::SeqCst) {
            return;
        }
        {
            let mut inner = self.inner.lock().await;
            inner.idle_token = inner.idle_token.wrapping_add(1);
            inner.clients.clear();
        }
        let _ = self.stop_chat().await;
        self.cancel_assistant_activity_for_close().await;
        let _ = self.shutdown_tx.send(true);
        for handle in [
            self.refresh_task.lock().await.take(),
            self.initial_refresh.lock().await.take(),
            self.voice_task.lock().await.take(),
        ] {
            if let Some(handle) = handle {
                handle.abort();
            }
        }
        let server = self.server_task.lock().await.take();
        if let Some(mut handle) = server {
            if tokio::time::timeout(Duration::from_millis(500), &mut handle)
                .await
                .is_err()
            {
                handle.abort();
            }
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Startup                                                                     */
/* -------------------------------------------------------------------------- */

fn absolutize(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

/// `defaultAiDataDir(env)`: `CLT_AI_DATA_DIR` (trimmed) wins, then
/// `%APPDATA%\CLT-ORBITAL`, then `%USERPROFILE%\AppData\Roaming\CLT-ORBITAL`
/// (or the home directory equivalent).
pub fn default_ai_data_dir(env: &HashMap<String, String>) -> PathBuf {
    if let Some(override_dir) = env.get("CLT_AI_DATA_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return absolutize(Path::new(trimmed));
        }
    }
    let base = match env.get("APPDATA") {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => match env.get("USERPROFILE") {
            Some(value) if !value.is_empty() => {
                PathBuf::from(value).join("AppData").join("Roaming")
            }
            _ => match env.get("HOME") {
                Some(value) if !value.is_empty() => {
                    PathBuf::from(value).join("AppData").join("Roaming")
                }
                _ => PathBuf::from("."),
            },
        },
    };
    absolutize(&base.join("CLT-ORBITAL"))
}

fn assets_dir_usable(dir: &Path) -> bool {
    dir.join("admin.html").is_file()
        && dir.join("admin.css").is_file()
        && dir.join("admin.js").is_file()
}

/// Resolve the console asset directory. Order:
/// 1. explicit `BridgeOptions::assets_dir`;
/// 2. `CLT_AI_ASSET_DIR` from the bridge environment;
/// 3. next to the executable: `<exe>/ai`, `<exe>/resources/ai`, `<exe>/../ai`,
///    `<exe>/../resources/ai`;
/// 4. the current directory: `<cwd>/ai`, `<cwd>/resources/ai`, `<cwd>/../ai`;
/// 5. the repository layout `CARGO_MANIFEST_DIR/../../ai` (development builds).
///
/// The first directory containing `admin.html`, `admin.css` and `admin.js` is
/// used; loading then verifies the seven allow-listed font files exist.
pub fn resolve_assets_dir(
    explicit: Option<&Path>,
    env: &HashMap<String, String>,
) -> anyhow::Result<PathBuf> {
    if let Some(dir) = explicit {
        if assets_dir_usable(dir) {
            return Ok(absolutize(dir));
        }
        bail!(
            "AI console assets not found in {} (expected admin.html, admin.css, admin.js and assets/fonts/*)",
            dir.display()
        );
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(value) = env.get("CLT_AI_ASSET_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed);
            if assets_dir_usable(&dir) {
                return Ok(absolutize(&dir));
            }
            bail!(
                "CLT_AI_ASSET_DIR does not contain the AI console assets: {}",
                dir.display()
            );
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("ai"));
            candidates.push(exe_dir.join("resources").join("ai"));
            if let Some(parent) = exe_dir.parent() {
                candidates.push(parent.join("ai"));
                candidates.push(parent.join("resources").join("ai"));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("ai"));
        candidates.push(cwd.join("resources").join("ai"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("ai"));
        }
    }
    candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ai"));
    for candidate in candidates {
        if assets_dir_usable(&candidate) {
            return Ok(absolutize(&candidate));
        }
    }
    bail!(
        "AI console assets not found (expected admin.html, admin.css, admin.js and assets/fonts/*; set CLT_AI_ASSET_DIR or pass assets_dir)"
    )
}

fn load_assets(dir: &Path) -> anyhow::Result<HashMap<String, Asset>> {
    let read = |relative: &str| -> anyhow::Result<Vec<u8>> {
        std::fs::read(dir.join(relative))
            .with_context(|| format!("read AI console asset {relative} from {}", dir.display()))
    };
    let mut assets: HashMap<String, Asset> = HashMap::new();
    let html_source =
        String::from_utf8(read("admin.html")?).context("admin.html must be valid UTF-8")?;
    let html = html_source
        .replace("__CLT_VERSION__", AI_BRIDGE_VERSION)
        .into_bytes();
    let html = Bytes::from(html);
    for path in ["/", "/index.html", "/admin.html"] {
        assets.insert(
            path.to_string(),
            Asset {
                body: html.clone(),
                content_type: "text/html; charset=utf-8",
            },
        );
    }
    assets.insert(
        "/admin.css".to_string(),
        Asset {
            body: Bytes::from(read("admin.css")?),
            content_type: "text/css; charset=utf-8",
        },
    );
    assets.insert(
        "/admin.js".to_string(),
        Asset {
            body: Bytes::from(read("admin.js")?),
            content_type: "text/javascript; charset=utf-8",
        },
    );
    for name in CONSOLE_FONT_FILES {
        let body = read(&format!("assets/fonts/{name}"))
            .with_context(|| format!("missing console font {name}"))?;
        assets.insert(
            format!("/assets/fonts/{name}"),
            Asset {
                body: Bytes::from(body),
                content_type: "font/woff2",
            },
        );
    }
    Ok(assets)
}

async fn create_data_dir(dir: &Path) -> std::io::Result<()> {
    tokio::fs::create_dir_all(dir).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tokio::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).await;
    }
    Ok(())
}

async fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    let now = chrono::Utc::now().timestamp_millis();
    let temp = format!(
        "{}.{}.{}.{}.tmp",
        path.display(),
        std::process::id(),
        now,
        uuid::Uuid::new_v4().simple()
    );
    let temp_path = PathBuf::from(&temp);
    let result = async {
        tokio::fs::write(&temp_path, text.as_bytes()).await?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = tokio::fs::set_permissions(
                &temp_path,
                std::fs::Permissions::from_mode(0o600),
            )
            .await;
        }
        tokio::fs::rename(&temp_path, path).await?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).await;
        }
        Ok::<(), std::io::Error>(())
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&temp_path).await;
    }
    result
}

/// Start the loopback AI Bridge. Resolves once the HTTP server is listening;
/// startup model discovery continues in the background (`wait_initial_refresh`).
pub async fn start_ai_bridge(options: BridgeOptions) -> anyhow::Result<Arc<AiBridge>> {
    if options.token.is_empty() {
        bail!("AI Bridge requires a non-empty token");
    }
    let env = options
        .env
        .clone()
        .unwrap_or_else(|| std::env::vars().collect());
    let data_dir = match &options.data_dir {
        Some(dir) => absolutize(dir),
        None => default_ai_data_dir(&env),
    };
    let assets_dir = resolve_assets_dir(options.assets_dir.as_deref(), &env)?;
    let assets = load_assets(&assets_dir)?;
    let refresh_interval_ms = match options.refresh_interval_ms {
        Some(value) => resolve_explicit_interval(value),
        None => resolve_refresh_interval(env.get("CLT_AI_MODEL_REFRESH_MS").map(String::as_str)),
    };
    let idle_after_done_ms = resolve_idle_after_done_ms(options.idle_after_done_ms);
    let assistant_requested =
        options.assistant || options.voice.is_some() || options.voice_events.is_some();
    let client = reqwest::Client::builder()
        .no_proxy()
        .build()
        .context("build AI provider HTTP client")?;
    let (shutdown_tx, _) = watch::channel(false);
    let config_path = data_dir.join("ai-config.json");
    let cache_path = data_dir.join("ai-models.json");
    let temp_dir = options
        .temp_dir
        .clone()
        .map(|dir| absolutize(&dir))
        .unwrap_or_else(std::env::temp_dir);
    let provider_gates = (0..PROVIDER_DEFS.len())
        .map(|_| Arc::new(Mutex::new(())))
        .collect();
    let bridge = Arc::new(AiBridge {
        token: options.token,
        requested_port: options.port,
        port: AtomicU16::new(options.port),
        local_addr: std::sync::Mutex::new(None),
        data_dir,
        config_path,
        cache_path,
        temp_dir,
        env,
        verbose: options.verbose,
        log_fn: options.log,
        warn_fn: options.warn,
        assistant_requested,
        voice: options.voice,
        get_desktop_snapshot: options.get_desktop_snapshot,
        refresh_interval_ms,
        idle_after_done_ms,
        assets,
        client,
        inner: Mutex::new(Inner::new()),
        persist_gate: Mutex::new(()),
        provider_gates,
        closing: AtomicBool::new(false),
        next_client_id: AtomicU64::new(1),
        shutdown_tx,
        server_task: Mutex::new(None),
        refresh_task: Mutex::new(None),
        initial_refresh: Mutex::new(None),
        voice_task: Mutex::new(None),
        voice_events: Mutex::new(options.voice_events),
        actions: options.actions,
    });

    // Best-effort cleanup of stale assistant temp artifacts (24 h gate, only
    // names generated by this program). Never blocks startup.
    let removed = cleanup_stale_assistant_temp_artifacts(
        &bridge.temp_dir,
        24 * 60 * 60 * 1000,
        bridge.now(),
    )
    .await;
    if removed > 0 && bridge.verbose {
        bridge.log_line(&format!(
            "[ai] removed {removed} stale assistant temp artifact(s) older than 24h"
        ));
    }
    if bridge.assistant_requested {
        if let Some(voice) = &bridge.voice {
            bridge.inner.lock().await.assistant.edge_tts_available = voice.edge_tts_available();
        }
    }
    bridge.load_state().await;
    if let Err(err) = create_data_dir(&bridge.data_dir).await {
        bridge.warn_line(&format!(
            "[ai] cannot create local AI data directory ({:?}); settings will not persist",
            err.kind()
        ));
    }

    let address = SocketAddr::from(([127, 0, 0, 1], options.port));
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
            bail!("AI Bridge port {} is already in use", options.port);
        }
        Err(err) => return Err(anyhow!("failed to bind AI Bridge on {address}: {err}")),
    };
    let local = listener.local_addr()?;
    bridge.port.store(local.port(), Ordering::SeqCst);
    if let Ok(mut guard) = bridge.local_addr.lock() {
        *guard = Some(local);
    }

    let router = build_router(Arc::clone(&bridge));
    let mut server_shutdown = bridge.shutdown_tx.subscribe();
    let server_task = tokio::spawn(async move {
        let result = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                if !*server_shutdown.borrow() {
                    let _ = server_shutdown.changed().await;
                }
            })
            .await;
        if let Err(err) = result {
            tracing::warn!(target: "ai_bridge", "HTTP server error: {err}");
        }
    });
    *bridge.server_task.lock().await = Some(server_task);

    bridge.log_line(&format!(
        "[ai] CLT // ORBITAL AI Bridge {AI_BRIDGE_VERSION}"
    ));
    bridge.log_line(&format!(
        "[ai] console: http://127.0.0.1:{}/  (local shared token required)",
        local.port()
    ));
    bridge.log_line(&format!(
        "[ai] HUD: ws://127.0.0.1:{}/ws  ·  model refresh every {} min",
        local.port(),
        ((bridge.refresh_interval_ms as f64) / 60_000.0).round() as i64
    ));

    let timer_bridge = Arc::clone(&bridge);
    let interval = bridge.refresh_interval_ms;
    let refresh_task = tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(interval)).await;
            if timer_bridge.is_closing() {
                break;
            }
            let busy = { timer_bridge.inner.lock().await.active_chat.is_some() };
            if busy {
                continue;
            }
            timer_bridge.refresh_configured("scheduled").await;
        }
    });
    *bridge.refresh_task.lock().await = Some(refresh_task);

    let init_bridge = Arc::clone(&bridge);
    let init_task = tokio::spawn(async move {
        init_bridge.refresh_configured("startup").await;
    });
    *bridge.initial_refresh.lock().await = Some(init_task);

    bridge.start_assistant_voice().await;
    bridge.start_voice_event_loop().await;
    Ok(bridge)
}

/* -------------------------------------------------------------------------- */
/* State loading / parsing                                                     */
/* -------------------------------------------------------------------------- */

fn is_version_one(value: &Value) -> bool {
    value
        .get("version")
        .and_then(Value::as_f64)
        .is_some_and(|version| version == 1.0)
}

/// `loadState()` config section: sanitise persisted config exactly like Node.
fn parse_config_value(raw: Option<&Value>) -> ConfigFile {
    let mut config = ConfigFile::empty();
    let Some(raw) = raw.filter(|value| value.is_object() && is_version_one(value)) else {
        return config;
    };
    config.active_provider = raw
        .get("activeProvider")
        .and_then(Value::as_str)
        .filter(|id| get_provider_def(id).is_some())
        .unwrap_or("")
        .to_string();
    config.active_model = match raw.get("activeModel") {
        Some(Value::String(text)) if !text.is_empty() => take_chars(text.trim(), 200),
        _ => String::new(),
    };
    if config.active_provider.is_empty() {
        config.active_model.clear();
    }
    if let Some(stored) = raw.get("providers").and_then(Value::as_object) {
        for def in PROVIDER_DEFS {
            let Some(entry_raw) = stored.get(def.id).and_then(Value::as_object) else {
                continue;
            };
            let mut entry = ProviderEntry::default();
            if let Some(api_key) = entry_raw.get("apiKey").and_then(Value::as_str) {
                let trimmed = api_key.trim();
                if !trimmed.is_empty()
                    && trimmed.chars().count() <= MAX_KEY_CHARS
                    && !trimmed.chars().any(is_control_char)
                {
                    entry.api_key = Some(trimmed.to_string());
                }
            }
            if def.editable_base_url {
                if let Some(base_url) = entry_raw.get("baseUrl").and_then(Value::as_str) {
                    if !base_url.trim().is_empty() {
                        if let Ok(valid) = validate_base_url(base_url) {
                            entry.base_url = Some(valid);
                        }
                    }
                }
            }
            if entry.api_key.is_some() || entry.base_url.is_some() {
                config.providers.insert(def.id.to_string(), entry);
            }
        }
    }
    if let Some(stored) = raw.get("assistant").and_then(Value::as_object) {
        let assistant = &mut config.assistant;
        assistant.desktop_context = stored.get("desktopContext") == Some(&Value::Bool(true));
        assistant.speech = stored.get("speech") != Some(&Value::Bool(false));
        if let Some(voice) = stored.get("voice").and_then(Value::as_str) {
            if is_valid_assistant_voice(voice) {
                assistant.voice = voice.to_string();
            }
        }
        if let Some(persona) = stored.get("persona").and_then(Value::as_str) {
            if is_valid_assistant_persona(persona) {
                assistant.persona = persona.to_string();
            }
        }
        if let Some(engine) = stored.get("sttEngine").and_then(Value::as_str) {
            if engine == "local" || engine == "cloud" {
                assistant.stt_engine = engine.to_string();
            }
        }
        match stored.get("sttProvider") {
            Some(Value::String(provider))
                if provider.is_empty() || get_provider_def(provider).is_some() =>
            {
                assistant.stt_provider = provider.clone();
            }
            _ => {}
        }
        if let Some(model) = stored.get("sttModel").and_then(Value::as_str) {
            if !model.trim().is_empty() {
                let cleaned: String = model
                    .chars()
                    .map(|ch| if is_control_char(ch) { ' ' } else { ch })
                    .collect();
                let cleaned = cleaned.trim();
                assistant.stt_model = take_chars(cleaned, MAX_STT_MODEL_CHARS);
            }
        }
        if let Some(language) = stored.get("sttLanguage").and_then(Value::as_str) {
            if is_valid_stt_language(language) {
                assistant.stt_language = language.to_string();
            }
        }
    }
    config
}

/// `loadState()` cache section: sanitise each provider entry.
fn parse_cache_providers(raw: Option<&Value>) -> Vec<ProviderRuntime> {
    let mut providers: Vec<ProviderRuntime> = (0..PROVIDER_DEFS.len())
        .map(|_| ProviderRuntime::default())
        .collect();
    let Some(raw) = raw.filter(|value| value.is_object() && is_version_one(value)) else {
        return providers;
    };
    let Some(stored) = raw.get("providers").and_then(Value::as_object) else {
        return providers;
    };
    for (index, def) in PROVIDER_DEFS.iter().enumerate() {
        let Some(entry) = stored.get(def.id).and_then(Value::as_object) else {
            continue;
        };
        let runtime = &mut providers[index];
        runtime.models = sanitize_cached_models(entry.get("models").unwrap_or(&Value::Null));
        runtime.updated_at = entry
            .get("updatedAt")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .and_then(js_round_i64);
        runtime.last_attempt_at = entry
            .get("lastAttemptAt")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .and_then(js_round_i64);
        runtime.error = entry
            .get("error")
            .and_then(Value::as_str)
            .map(|text| redact_text(text, ""))
            .unwrap_or_default();
    }
    providers
}

impl AiBridge {
    async fn read_json_file(&self, path: &Path, label: &str) -> Option<Value> {
        let text = match tokio::fs::read_to_string(path).await {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
            Err(err) => {
                self.warn_line(&format!(
                    "[ai] cannot read {label}; using an empty state ({:?})",
                    err.kind()
                ));
                return None;
            }
        };
        match serde_json::from_str::<Value>(&text) {
            Ok(value) => Some(value),
            Err(_) => {
                // Keep the unreadable file for manual recovery instead of
                // silently erasing it.
                let backup = format!("{}.corrupt-{}.bak", path.display(), self.now());
                let _ = tokio::fs::copy(path, &backup).await;
                self.warn_line(&format!(
                    "[ai] {label} is not valid JSON; kept as a .corrupt backup and using an empty state"
                ));
                None
            }
        }
    }

    async fn load_state(self: &Arc<Self>) {
        let raw_config = self.read_json_file(&self.config_path, "config").await;
        let config = parse_config_value(raw_config.as_ref());
        let raw_cache = self.read_json_file(&self.cache_path, "model cache").await;
        let providers = parse_cache_providers(raw_cache.as_ref());
        {
            let mut inner = self.inner.lock().await;
            inner.config = config;
            inner.providers = providers;
            inner.state = BridgeState::idle(
                inner.config.active_provider.clone(),
                inner.config.active_model.clone(),
            );
        }
        self.ensure_active_selection(true, false).await;
    }

    fn capture_state_texts(&self, inner: &Inner) -> (String, String) {
        let config_text = serde_json::to_string_pretty(&inner.config)
            .unwrap_or_else(|_| "{\"version\":1}".to_string());
        let mut providers = BTreeMap::new();
        for (index, def) in PROVIDER_DEFS.iter().enumerate() {
            let runtime = &inner.providers[index];
            providers.insert(
                def.id.to_string(),
                CacheEntry {
                    models: runtime.models.clone(),
                    updated_at: runtime.updated_at,
                    last_attempt_at: runtime.last_attempt_at,
                    error: runtime.error.clone(),
                },
            );
        }
        let cache = CacheFile { version: 1, providers };
        let cache_text = serde_json::to_string_pretty(&cache)
            .unwrap_or_else(|_| "{\"version\":1,\"providers\":{}}".to_string());
        (config_text, cache_text)
    }

    async fn write_state_files(&self, config_text: &str, cache_text: &str) -> std::io::Result<()> {
        tokio::fs::create_dir_all(&self.data_dir).await?;
        write_atomic(&self.config_path, config_text).await?;
        write_atomic(&self.cache_path, cache_text).await?;
        Ok(())
    }
}

#[derive(Serialize)]
struct CacheFile {
    version: u32,
    providers: BTreeMap<String, CacheEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheEntry {
    models: Vec<CachedModel>,
    updated_at: Option<i64>,
    last_attempt_at: Option<i64>,
    error: String,
}

/* -------------------------------------------------------------------------- */
/* Provider resolution, selection and refresh                                  */
/* -------------------------------------------------------------------------- */

fn provider_index(id: &str) -> Option<usize> {
    PROVIDER_DEFS.iter().position(|def| def.id == id)
}

impl AiBridge {
    fn resolve_provider(&self, inner: &Inner, def: &ProviderDef) -> ResolvedProvider {
        let stored = inner.config.providers.get(def.id);
        let mut key = String::new();
        let mut key_source: &'static str = "none";
        let mut env_key_name = String::new();
        if let Some(entry) = stored {
            if let Some(value) = &entry.api_key {
                if !value.is_empty() {
                    key = value.clone();
                    key_source = "stored";
                }
            }
        }
        if key.is_empty() {
            for name in def.env_keys {
                let value = self
                    .env
                    .get(*name)
                    .map(|value| value.trim())
                    .filter(|value| !value.is_empty());
                if let Some(value) = value {
                    key = value.to_string();
                    key_source = "env";
                    env_key_name = (*name).to_string();
                    break;
                }
            }
        }
        let mut env_base_value = String::new();
        let mut env_base_name = String::new();
        for name in def.env_base {
            let value = self
                .env
                .get(*name)
                .map(|value| value.trim())
                .filter(|value| !value.is_empty());
            if let Some(value) = value {
                env_base_value = value.trim_end_matches('/').to_string();
                env_base_name = (*name).to_string();
                break;
            }
        }
        let stored_base = stored
            .and_then(|entry| entry.base_url.clone())
            .filter(|value| !value.is_empty());
        let (base_url, base_url_source): (String, &'static str) = if let Some(value) = &stored_base
        {
            (value.clone(), "stored")
        } else if !env_base_value.is_empty() {
            (env_base_value.clone(), "env")
        } else if !def.base_url.is_empty() {
            (def.base_url.to_string(), "default")
        } else {
            (String::new(), "none")
        };
        ResolvedProvider {
            key,
            key_source,
            env_key_name,
            base_url,
            base_url_source,
            env_base_name,
            stored_base_url: stored_base.unwrap_or_default(),
            has_stored_key: stored.and_then(|entry| entry.api_key.as_ref()).is_some(),
        }
    }

    fn can_call_provider(&self, def: &ProviderDef, resolved: &ResolvedProvider) -> bool {
        if def.id == "ollama" {
            return !resolved.base_url.is_empty();
        }
        if def.allow_no_key {
            return !resolved.base_url.is_empty();
        }
        !resolved.key.is_empty() && !resolved.base_url.is_empty()
    }

    fn auto_refresh_targets(&self, inner: &Inner) -> Vec<&'static str> {
        let mut out = Vec::new();
        for def in PROVIDER_DEFS {
            let resolved = self.resolve_provider(inner, def);
            if resolved.base_url.is_empty() {
                continue;
            }
            if def.id == "ollama" {
                out.push(def.id);
            } else if !resolved.key.is_empty() {
                out.push(def.id);
            } else if def.allow_no_key
                && (!resolved.stored_base_url.is_empty() || resolved.base_url_source == "env")
            {
                out.push(def.id);
            }
        }
        out
    }

    fn candidate_score(def: &ProviderDef, resolved: &ResolvedProvider) -> u8 {
        if resolved.key_source == "stored" || resolved.key_source == "env" {
            return 0;
        }
        if def.allow_no_key {
            return 1;
        }
        if def.id == "ollama" {
            return 2;
        }
        3
    }

    /// `ensureActiveSelection` core, applied while holding the state lock.
    fn ensure_active_selection_inner(&self, inner: &mut Inner) -> bool {
        let mut changed = false;
        let mut configured = if inner.config.active_provider.is_empty() {
            None
        } else {
            provider_index(&inner.config.active_provider)
        };
        if !inner.config.active_provider.is_empty() && configured.is_none() {
            inner.config.active_provider.clear();
            inner.config.active_model.clear();
            changed = true;
        }
        if inner.config.active_provider.is_empty() {
            let mut candidates: Vec<(usize, u8, String)> = Vec::new();
            for (index, def) in PROVIDER_DEFS.iter().enumerate() {
                let resolved = self.resolve_provider(inner, def);
                if !self.can_call_provider(def, &resolved) {
                    continue;
                }
                let Some(first) = inner.providers[index]
                    .models
                    .iter()
                    .find(|model| model.kind == "chat")
                else {
                    continue;
                };
                candidates.push((index, Self::candidate_score(def, &resolved), first.id.clone()));
            }
            // Stable sort by score keeps PROVIDER_DEFS order for ties.
            candidates.sort_by_key(|candidate| candidate.1);
            if let Some((index, _, model_id)) = candidates.first() {
                inner.config.active_provider = PROVIDER_DEFS[*index].id.to_string();
                inner.config.active_model = model_id.clone();
                changed = true;
            }
        } else if let Some(index) = configured.take() {
            if inner.config.active_model.is_empty() {
                let def = &PROVIDER_DEFS[index];
                let resolved = self.resolve_provider(inner, def);
                if self.can_call_provider(def, &resolved) {
                    if let Some(first) = inner.providers[index]
                        .models
                        .iter()
                        .find(|model| model.kind == "chat")
                    {
                        inner.config.active_model = first.id.clone();
                        changed = true;
                    }
                }
            }
        }
        if !changed {
            return false;
        }
        if inner.active_chat.is_none() {
            inner.state.provider = inner.config.active_provider.clone();
            inner.state.model = inner.config.active_model.clone();
        }
        true
    }

    async fn ensure_active_selection(self: &Arc<Self>, persist: bool, broadcast: bool) -> bool {
        let _gate = if persist {
            Some(self.persist_gate.lock().await)
        } else {
            None
        };
        let mut inner = self.inner.lock().await;
        if !self.ensure_active_selection_inner(&mut inner) {
            return false;
        }
        if broadcast {
            let hello = self.build_hello(&inner);
            let state = self.build_state(&inner);
            inner.broadcast(&hello);
            inner.broadcast(&state);
        }
        if persist {
            let (config_text, cache_text) = self.capture_state_texts(&inner);
            if let Err(err) = self.write_state_files(&config_text, &cache_text).await {
                inner.last_persist_error = Some(err.to_string());
            }
        }
        true
    }

    /// Refresh one provider (`refreshProvider`). Concurrent callers coalesce: a
    /// caller that arrives while a refresh is running waits and receives the
    /// resulting snapshot instead of starting another network request.
    async fn refresh_provider(
        self: &Arc<Self>,
        id: &'static str,
        reason: &'static str,
    ) -> Result<ProviderSnapshot, HttpError> {
        let Some(index) = provider_index(id) else {
            return Err(HttpError::new(404, "未知的模型厂商"));
        };
        let gate = Arc::clone(&self.provider_gates[index]);
        let Ok(_guard) = gate.try_lock() else {
            // Another refresh is in flight: coalesce by waiting for it.
            let _wait = gate.lock().await;
            let inner = self.inner.lock().await;
            return Ok(self.build_provider_snapshot(&inner, index));
        };
        if self.is_closing() {
            let inner = self.inner.lock().await;
            return Ok(self.build_provider_snapshot(&inner, index));
        }
        let def = &PROVIDER_DEFS[index];
        let (base_url, key) = {
            let mut inner = self.inner.lock().await;
            let runtime = &mut inner.providers[index];
            runtime.refreshing = true;
            runtime.last_attempt_at = Some(self.now());
            let resolved = self.resolve_provider(&inner, def);
            (resolved.base_url, resolved.key)
        };

        let outcome: Result<Vec<ai_providers::ModelInfo>, ProviderError> = if base_url.is_empty() {
            Err(ProviderError::Config("尚未配置 Base URL".to_string()))
        } else if key.is_empty() && !def.allow_no_key && def.id != "custom" && def.id != "ollama" {
            Err(ProviderError::Config("尚未配置 API Key".to_string()))
        } else {
            ai_providers::list_models(&self.client, def, &base_url, &key, MODEL_TIMEOUT_SECS)
                .await
        };

        let snapshot = {
            let _gate = self.persist_gate.lock().await;
            let mut inner = self.inner.lock().await;
            match outcome {
                Ok(models) => {
                    let cached = sanitize_model_infos(&models);
                    let runtime = &mut inner.providers[index];
                    if self.verbose {
                        let count = cached.len();
                        self.log_line(&format!(
                            "[ai] {id}: {count} models refreshed ({reason})"
                        ));
                    }
                    runtime.models = cached;
                    runtime.updated_at = Some(self.now());
                    runtime.error.clear();
                }
                Err(err) => {
                    let message = clean_error(&err.to_string(), &key);
                    if self.verbose {
                        self.warn_line(&format!("[ai] {id}: refresh failed ({message})"));
                    }
                    inner.providers[index].error = message;
                }
            }
            inner.providers[index].refreshing = false;
            if !self.is_closing() {
                self.ensure_active_selection_inner(&mut inner);
                let (config_text, cache_text) = self.capture_state_texts(&inner);
                if let Err(err) = self.write_state_files(&config_text, &cache_text).await {
                    inner.last_persist_error = Some(err.to_string());
                }
                if !self.is_closing() && inner.active_chat.is_none() {
                    inner.state.provider = inner.config.active_provider.clone();
                    inner.state.model = inner.config.active_model.clone();
                }
            }
            self.build_provider_snapshot(&inner, index)
        };
        if !self.is_closing() {
            self.ensure_active_selection(true, true).await;
        }
        Ok(snapshot)
    }

    async fn refresh_configured(self: &Arc<Self>, reason: &'static str) {
        let ids = {
            let inner = self.inner.lock().await;
            self.auto_refresh_targets(&inner)
        };
        let futures = ids.into_iter().map(|id| {
            let bridge = Arc::clone(self);
            async move {
                let _ = bridge.refresh_provider(id, reason).await;
            }
        });
        futures_util::future::join_all(futures).await;
        self.ensure_active_selection(true, true).await;
    }

    async fn set_active(self: &Arc<Self>, body: &Value) -> Result<ProvidersPayload, HttpError> {
        let _gate = self.persist_gate.lock().await;
        let mut inner = self.inner.lock().await;
        if inner.active_chat.is_some() {
            return Err(HttpError::new(409, "请先停止当前回答，再切换厂商或模型"));
        }
        let (Some(provider), Some(model)) = (
            body.get("provider").and_then(Value::as_str),
            body.get("model").and_then(Value::as_str),
        ) else {
            return Err(HttpError::new(400, "需要 provider 和 model"));
        };
        let Some(def) = get_provider_def(provider) else {
            return Err(HttpError::new(
                400,
                "该模型不在厂商当前可用列表中，请先刷新模型列表",
            ));
        };
        let Some(index) = provider_index(def.id) else {
            return Err(HttpError::new(
                400,
                "该模型不在厂商当前可用列表中，请先刷新模型列表",
            ));
        };
        let Some(selected) = inner.providers[index]
            .models
            .iter()
            .find(|entry| entry.id == model)
            .cloned()
        else {
            return Err(HttpError::new(
                400,
                "该模型不在厂商当前可用列表中，请先刷新模型列表",
            ));
        };
        if selected.kind != "chat" {
            return Err(HttpError::new(400, "只能选择文本对话（chat）模型"));
        }
        let resolved = self.resolve_provider(&inner, def);
        if !self.can_call_provider(def, &resolved) {
            return Err(HttpError::new(
                409,
                "该厂商尚未配置可用的 API Key 或 Base URL",
            ));
        }
        if inner.config.active_provider != def.id || inner.config.active_model != selected.id {
            inner.config.active_provider = def.id.to_string();
            inner.config.active_model = selected.id.clone();
            let (config_text, cache_text) = self.capture_state_texts(&inner);
            if let Err(err) = self.write_state_files(&config_text, &cache_text).await {
                inner.last_persist_error = Some(err.to_string());
                return Err(HttpError::new(
                    500,
                    "无法写入本地 AI 配置，请检查数据目录权限",
                ));
            }
            inner.idle_token = inner.idle_token.wrapping_add(1);
            inner.state = BridgeState::idle(def.id.to_string(), selected.id.clone());
            let hello = self.build_hello(&inner);
            let state = self.build_state(&inner);
            inner.broadcast(&hello);
            inner.broadcast(&state);
        }
        Ok(self.build_providers_payload(&inner))
    }

    async fn update_provider(
        self: &Arc<Self>,
        id: &str,
        body: &Value,
    ) -> Result<ProviderSnapshot, HttpError> {
        let Some(def) = get_provider_def(id) else {
            return Err(HttpError::new(404, "未知的模型厂商"));
        };
        let Some(index) = provider_index(id) else {
            return Err(HttpError::new(404, "未知的模型厂商"));
        };
        {
            let _gate = self.persist_gate.lock().await;
            let mut inner = self.inner.lock().await;
            if inner.active_chat.is_some() {
                return Err(HttpError::new(409, "请先停止当前回答，再修改厂商配置"));
            }
            let current = inner.config.providers.get(id).cloned().unwrap_or_default();
            let mut next_key = current.api_key.clone().unwrap_or_default();
            let mut next_base = current.base_url.clone().unwrap_or_default();
            let mut changed = false;
            if body.get("clearKey") == Some(&Value::Bool(true)) {
                if !next_key.is_empty() {
                    next_key.clear();
                    changed = true;
                }
            } else if let Some(value) = body.get("apiKey") {
                let value = validate_key(value)?;
                if value != next_key {
                    next_key = value;
                    changed = true;
                }
            }
            if body.get("clearBaseUrl") == Some(&Value::Bool(true)) {
                if !next_base.is_empty() {
                    next_base.clear();
                    changed = true;
                }
            } else if let Some(value) = body.get("baseUrl") {
                let Some(text) = value.as_str() else {
                    return Err(HttpError::new(400, "Base URL 必须是字符串"));
                };
                let value = validate_base_url(text)?;
                if value != next_base {
                    next_base = value;
                    changed = true;
                }
            }
            if !changed {
                return Ok(self.build_provider_snapshot(&inner, index));
            }
            if next_key.is_empty() && next_base.is_empty() {
                inner.config.providers.remove(id);
            } else {
                inner.config.providers.insert(
                    id.to_string(),
                    ProviderEntry {
                        api_key: if next_key.is_empty() {
                            None
                        } else {
                            Some(next_key)
                        },
                        base_url: if next_base.is_empty() {
                            None
                        } else {
                            Some(next_base)
                        },
                    },
                );
            }
            {
                let runtime = &mut inner.providers[index];
                runtime.models.clear();
                runtime.updated_at = None;
                runtime.error.clear();
                runtime.last_attempt_at = None;
            }
            if inner.config.active_provider == id {
                inner.config.active_model.clear();
            }
            if inner.active_chat.is_none() {
                inner.state.provider = inner.config.active_provider.clone();
                inner.state.model = inner.config.active_model.clone();
            }
            let (config_text, cache_text) = self.capture_state_texts(&inner);
            if let Err(err) = self.write_state_files(&config_text, &cache_text).await {
                inner.last_persist_error = Some(err.to_string());
                return Err(HttpError::new(
                    500,
                    "无法写入本地 AI 配置，请检查数据目录权限",
                ));
            }
            let hello = self.build_hello(&inner);
            let state = self.build_state(&inner);
            inner.broadcast(&hello);
            inner.broadcast(&state);
        }
        let resolved = {
            let inner = self.inner.lock().await;
            self.resolve_provider(&inner, def)
        };
        let should_refresh = !resolved.base_url.is_empty()
            && (def.id == "ollama" || def.allow_no_key || !resolved.key.is_empty());
        if should_refresh {
            let _ = self.refresh_provider(def.id, "configuration").await;
            self.ensure_active_selection(false, false).await;
            {
                let _gate = self.persist_gate.lock().await;
                let mut inner = self.inner.lock().await;
                let (config_text, cache_text) = self.capture_state_texts(&inner);
                if let Err(err) = self.write_state_files(&config_text, &cache_text).await {
                    inner.last_persist_error = Some(err.to_string());
                }
            }
            self.ensure_active_selection(true, true).await;
        } else {
            self.ensure_active_selection(true, true).await;
        }
        let inner = self.inner.lock().await;
        Ok(self.build_provider_snapshot(&inner, index))
    }
}

/* -------------------------------------------------------------------------- */
/* Snapshots and payload builders                                              */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    fn capabilities(&self, inner: &Inner) -> Vec<&'static str> {
        let mut out = vec!["chat", "models", "voice-browser"];
        if inner.assistant.voice_ready {
            out.push("desktop-voice");
        }
        out
    }

    fn build_provider_snapshot(&self, inner: &Inner, index: usize) -> ProviderSnapshot {
        let def = &PROVIDER_DEFS[index];
        let resolved = self.resolve_provider(inner, def);
        let runtime = &inner.providers[index];
        ProviderSnapshot {
            id: def.id.to_string(),
            name: def.name.to_string(),
            region: def.region.to_string(),
            protocol: def.protocol.to_string(),
            model_list_kind: def.model_list_kind.to_string(),
            note: def.note.to_string(),
            docs_url: def.docs_url.to_string(),
            editable_base_url: def.editable_base_url,
            allow_no_key: def.allow_no_key || def.id == "ollama",
            stt_kind: assistant_stt_kind(def).to_string(),
            env_keys: def.env_keys.iter().map(|name| (*name).to_string()).collect(),
            env_base_names: def
                .env_base
                .iter()
                .map(|name| (*name).to_string())
                .collect(),
            base_url: resolved.base_url.clone(),
            base_url_source: resolved.base_url_source,
            stored_base_url: resolved.stored_base_url.clone(),
            key_source: resolved.key_source,
            key_present: !resolved.key.is_empty(),
            key_mask: mask_secret(&resolved.key),
            stored_key_present: resolved.has_stored_key,
            env_key_name: resolved.env_key_name.clone(),
            env_base_name: resolved.env_base_name.clone(),
            models: runtime.models.clone(),
            model_count: runtime.models.len(),
            updated_at: runtime.updated_at,
            last_attempt_at: runtime.last_attempt_at,
            error: runtime.error.clone(),
            refreshing: runtime.refreshing,
        }
    }

    fn build_last_speech(last: &LastSpeech) -> LastSpeechPayload {
        let requested = if last.requested_voice.is_empty() {
            "windows"
        } else {
            last.requested_voice.as_str()
        };
        LastSpeechPayload {
            requested_voice: take_chars(requested, 80),
            engine: if last.engine == "edge" {
                "edge".to_string()
            } else {
                "windows".to_string()
            },
            fallback: last.fallback,
            fallback_reason: take_chars(&last.fallback_reason, 40),
            ok: last.ok,
            interrupted: last.interrupted,
            at: last.at,
        }
    }

    fn build_assistant_payload(&self, inner: &Inner) -> AssistantPayload {
        let a = &inner.assistant;
        let stt = self.resolve_assistant_stt_target(inner);
        let enabled = self.assistant_requested;
        AssistantPayload {
            enabled,
            voice_ready: a.voice_ready,
            hotkey: a.hotkey.clone(),
            hotkey_registered: a.hotkey_registered,
            culture: a.culture.clone(),
            recognizers: a.recognizers,
            voices: a.voices,
            listening: a.listening,
            speaking: a.speaking,
            testing_speech: a.speech_test.is_some(),
            busy: inner.active_chat.is_some()
                || a.turn.is_some()
                || a.listening
                || a.speaking
                || a.speech_test.is_some(),
            desktop_context: inner.config.assistant.desktop_context,
            speech: inner.config.assistant.speech,
            voice: inner.config.assistant.voice.clone(),
            persona: inner.config.assistant.persona.clone(),
            stt_engine: inner.config.assistant.stt_engine.clone(),
            stt_provider: inner.config.assistant.stt_provider.clone(),
            stt_model: inner.config.assistant.stt_model.clone(),
            stt_language: inner.config.assistant.stt_language.clone(),
            stt_ready: stt.ok,
            stt_message: if stt.ok {
                String::new()
            } else {
                take_chars(&stt.message, 240)
            },
            edge_tts_available: if enabled {
                a.edge_tts_available
            } else {
                None
            },
            last_speech: if enabled {
                a.last_speech.as_ref().map(Self::build_last_speech)
            } else {
                None
            },
            history_messages: a.history.len(),
            error: if enabled {
                a.voice_error.clone()
            } else {
                String::new()
            },
        }
    }

    fn build_providers_payload(&self, inner: &Inner) -> ProvidersPayload {
        let active_def = get_provider_def(&inner.config.active_provider);
        ProvidersPayload {
            ok: true,
            server: ServerInfo {
                name: AI_BRIDGE_SERVER,
                version: AI_BRIDGE_VERSION,
            },
            active_provider: inner.config.active_provider.clone(),
            active_model: inner.config.active_model.clone(),
            active_provider_name: active_def
                .map(|def| def.name.to_string())
                .unwrap_or_default(),
            phase: inner.state.phase.to_string(),
            busy: inner.active_chat.is_some(),
            providers: (0..PROVIDER_DEFS.len())
                .map(|index| self.build_provider_snapshot(inner, index))
                .collect(),
            refresh_interval_ms: self.refresh_interval_ms,
            updated_at: self.now(),
            assistant: self.build_assistant_payload(inner),
        }
    }

    fn build_status_payload(&self, inner: &Inner) -> StatusPayload {
        StatusPayload {
            ok: true,
            server: AI_BRIDGE_SERVER,
            version: AI_BRIDGE_VERSION,
            active_provider: inner.config.active_provider.clone(),
            active_model: inner.config.active_model.clone(),
            phase: inner.state.phase.to_string(),
            busy: inner.active_chat.is_some(),
            refresh_interval_ms: self.refresh_interval_ms,
            capabilities: self.capabilities(inner),
            assistant: self.build_assistant_payload(inner),
        }
    }

    async fn providers_payload(self: &Arc<Self>) -> ProvidersPayload {
        let inner = self.inner.lock().await;
        self.build_providers_payload(&inner)
    }

    async fn status_payload(self: &Arc<Self>) -> StatusPayload {
        let inner = self.inner.lock().await;
        self.build_status_payload(&inner)
    }

    async fn assistant_response(self: &Arc<Self>) -> AssistantResponse {
        let inner = self.inner.lock().await;
        AssistantResponse {
            ok: true,
            assistant: self.build_assistant_payload(&inner),
        }
    }

    async fn assistant_payload(self: &Arc<Self>) -> AssistantPayload {
        let inner = self.inner.lock().await;
        self.build_assistant_payload(&inner)
    }
}

/* -------------------------------------------------------------------------- */
/* HUD envelopes and state helpers                                             */
/* -------------------------------------------------------------------------- */

impl AiBridge {
    fn build_hello(&self, inner: &Inner) -> String {
        let def = get_provider_def(&inner.config.active_provider);
        json!({
            "protocol": "clt-ai",
            "v": 1,
            "type": "hello",
            "ts": self.now(),
            "data": {
                "server": AI_BRIDGE_SERVER,
                "version": AI_BRIDGE_VERSION,
                "capabilities": self.capabilities(inner),
                "activeProvider": inner.config.active_provider,
                "activeModel": inner.config.active_model,
                "providerName": def.map(|def| def.name).unwrap_or(""),
            }
        })
        .to_string()
    }

    fn build_state(&self, inner: &Inner) -> String {
        let state = &inner.state;
        let provider = if state.provider.is_empty() {
            inner.config.active_provider.as_str()
        } else {
            state.provider.as_str()
        };
        let model = if state.model.is_empty() {
            inner.config.active_model.as_str()
        } else {
            state.model.as_str()
        };
        let assistant_active =
            inner.assistant.listening || inner.assistant.speaking || inner.assistant.turn.is_some();
        json!({
            "protocol": "clt-ai",
            "v": 1,
            "type": "state",
            "ts": self.now(),
            "data": {
                "phase": state.phase,
                "provider": provider,
                "model": model,
                "userText": state.user_text,
                "assistantText": state.assistant_text,
                "error": state.error,
                "assistantAvailable": inner.assistant.voice_ready,
                "assistantActive": assistant_active,
            }
        })
        .to_string()
    }

    async fn clear_idle_timer(&self) {
        let mut inner = self.inner.lock().await;
        inner.idle_token = inner.idle_token.wrapping_add(1);
    }

    async fn schedule_idle(self: &Arc<Self>) {
        let token = {
            let mut inner = self.inner.lock().await;
            inner.idle_token = inner.idle_token.wrapping_add(1);
            if self.is_closing() {
                return;
            }
            inner.idle_token
        };
        let bridge = Arc::clone(self);
        let delay_ms = self.idle_after_done_ms;
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            let mut inner = bridge.inner.lock().await;
            if inner.idle_token != token || bridge.is_closing() {
                return;
            }
            if inner.active_chat.is_some() {
                return;
            }
            inner.state = BridgeState::idle(
                inner.config.active_provider.clone(),
                inner.config.active_model.clone(),
            );
            let envelope = bridge.build_state(&inner);
            inner.broadcast(&envelope);
        });
    }
}

struct PhasePatch {
    provider: Option<String>,
    model: Option<String>,
    user_text: Option<String>,
    assistant_text: Option<String>,
    error: Option<String>,
}

impl AiBridge {
    /// `setPhase` core. Applies the patch, broadcasts (when requested) and
    /// leaves idle-timer side effects to the caller (`set_phase` / presence).
    fn apply_phase_to_inner(
        &self,
        inner: &mut Inner,
        phase: &'static str,
        patch: PhasePatch,
        broadcast: bool,
    ) {
        let provider = patch.provider.unwrap_or_else(|| inner.state.provider.clone());
        let model = patch.model.unwrap_or_else(|| inner.state.model.clone());
        let user_text = match patch.user_text {
            Some(text) => clip_dialogue(&text, MAX_HUD_USER_CHARS),
            None => inner.state.user_text.clone(),
        };
        let assistant_text = match patch.assistant_text {
            Some(text) => clip_dialogue(&text, MAX_HUD_ASSISTANT_CHARS),
            None => inner.state.assistant_text.clone(),
        };
        let error = match patch.error {
            Some(text) => redact_text(&text, ""),
            None => inner.state.error.clone(),
        };
        inner.state = BridgeState {
            phase,
            provider,
            model,
            user_text,
            assistant_text,
            error,
        };
        if broadcast {
            let envelope = self.build_state(inner);
            inner.broadcast(&envelope);
        }
    }

    async fn set_phase(
        self: &Arc<Self>,
        phase: &'static str,
        patch: PhasePatch,
        broadcast: bool,
        schedule_idle: bool,
    ) {
        {
            let mut inner = self.inner.lock().await;
            self.apply_phase_to_inner(&mut inner, phase, patch, broadcast);
        }
        if schedule_idle {
            self.schedule_idle().await;
        } else if matches!(
            phase,
            "idle" | "listening" | "speaking" | "thinking" | "answering"
        ) {
            self.clear_idle_timer().await;
        }
    }

    /// `applyPresence(body)` for `POST /api/presence`.
    async fn apply_presence(self: &Arc<Self>, body: &Value) -> Result<Value, HttpError> {
        let Some(phase) = body.get("phase").and_then(Value::as_str) else {
            return Err(HttpError::new(400, "不支持的语音状态"));
        };
        if !matches!(phase, "listening" | "speaking" | "done" | "idle" | "error") {
            return Err(HttpError::new(400, "不支持的语音状态"));
        }
        let provided_text = body
            .get("assistantText")
            .map(|value| clip_dialogue_value(Some(value), MAX_HUD_ASSISTANT_CHARS));
        let provided_user = body
            .get("userText")
            .map(|value| clip_dialogue_value(Some(value), MAX_HUD_USER_CHARS));
        {
            let mut inner = self.inner.lock().await;
            if inner.active_chat.is_some() {
                return Ok(serde_json::to_value(PresenceIgnoredPayload {
                    ok: true,
                    ignored: true,
                    busy: true,
                })
                .unwrap_or_else(|_| json!({"ok": true, "ignored": true, "busy": true})));
            }
            let id_provider = inner.config.active_provider.clone();
            let id_model = inner.config.active_model.clone();
            let state_user = inner.state.user_text.clone();
            let state_assistant = inner.state.assistant_text.clone();
            match phase {
                "idle" => {
                    self.apply_phase_to_inner(
                        &mut inner,
                        "idle",
                        PhasePatch {
                            provider: Some(id_provider),
                            model: Some(id_model),
                            user_text: Some(String::new()),
                            assistant_text: Some(String::new()),
                            error: Some(String::new()),
                        },
                        true,
                    );
                }
                "listening" => {
                    self.apply_phase_to_inner(
                        &mut inner,
                        "listening",
                        PhasePatch {
                            provider: Some(id_provider),
                            model: Some(id_model),
                            user_text: Some(String::new()),
                            assistant_text: Some(String::new()),
                            error: Some(String::new()),
                        },
                        true,
                    );
                }
                "speaking" => {
                    self.apply_phase_to_inner(
                        &mut inner,
                        "speaking",
                        PhasePatch {
                            provider: Some(id_provider),
                            model: Some(id_model),
                            user_text: Some(provided_user.clone().unwrap_or(state_user)),
                            assistant_text: Some(provided_text.clone().unwrap_or(state_assistant)),
                            error: Some(String::new()),
                        },
                        true,
                    );
                }
                "done" => {
                    let error = match body.get("error") {
                        Some(Value::String(text)) => text.clone(),
                        _ => String::new(),
                    };
                    self.apply_phase_to_inner(
                        &mut inner,
                        "done",
                        PhasePatch {
                            provider: Some(id_provider),
                            model: Some(id_model),
                            user_text: Some(provided_user.clone().unwrap_or(state_user)),
                            assistant_text: Some(provided_text.clone().unwrap_or(state_assistant)),
                            error: Some(error),
                        },
                        true,
                    );
                }
                _ => {
                    let error = match body.get("error") {
                        Some(Value::String(text)) if !text.trim().is_empty() => text.clone(),
                        _ => "语音服务不可用".to_string(),
                    };
                    self.apply_phase_to_inner(
                        &mut inner,
                        "error",
                        PhasePatch {
                            provider: Some(id_provider),
                            model: Some(id_model),
                            user_text: Some(provided_user.clone().unwrap_or(state_user)),
                            assistant_text: Some(provided_text.clone().unwrap_or(state_assistant)),
                            error: Some(error),
                        },
                        true,
                    );
                }
            }
        }
        match phase {
            "done" | "error" => self.schedule_idle().await,
            _ => self.clear_idle_timer().await,
        }
        Ok(json!({ "ok": true }))
    }

    async fn stop_chat(&self) -> bool {
        let inner = self.inner.lock().await;
        match &inner.active_chat {
            Some(chat) => {
                chat.cancel.request_stop();
                true
            }
            None => false,
        }
    }
}

/* -------------------------------------------------------------------------- */
/* HTTP routing                                                                */
/* -------------------------------------------------------------------------- */

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

fn is_websocket_upgrade(headers: &HeaderMap) -> bool {
    let connection = header_str(headers, "connection").unwrap_or("");
    let has_upgrade_token = connection
        .split(',')
        .any(|token| token.trim().eq_ignore_ascii_case("upgrade"));
    has_upgrade_token && headers.contains_key(header::UPGRADE)
}

fn query_param(query: Option<&str>, name: &str) -> Option<String> {
    let query = query?;
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

fn decode_uri_component(value: &str) -> Result<String, ()> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    let hex = |byte: u8| -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    };
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err(());
            }
            let high = hex(bytes[index + 1]).ok_or(())?;
            let low = hex(bytes[index + 2]).ok_or(())?;
            out.push((high << 4) | low);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn base_response_builder(status: u16) -> axum::http::response::Builder {
    let mut builder = Response::builder().status(status);
    for (name, value) in STATIC_HEADERS {
        builder = builder.header(name, value);
    }
    builder
}

fn json_value_response(status: u16, payload: &Value) -> Response {
    match serde_json::to_vec(payload) {
        Ok(body) => {
            let builder = base_response_builder(status)
                .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::CONTENT_LENGTH, body.len().to_string());
            builder
                .body(Body::from(body))
                .unwrap_or_else(|_| empty_status_response(500))
        }
        Err(_) => json_error_response(&HttpError::new(500, "本地 AI Bridge 内部错误")),
    }
}

fn json_response<T: Serialize>(status: u16, payload: &T) -> Response {
    match serde_json::to_value(payload) {
        Ok(value) => json_value_response(status, &value),
        Err(_) => json_error_response(&HttpError::new(500, "本地 AI Bridge 内部错误")),
    }
}

fn json_error_response(error: &HttpError) -> Response {
    let payload = json!({ "ok": false, "error": error.message });
    let Ok(body) = serde_json::to_vec(&payload) else {
        return empty_status_response(500);
    };
    let mut builder = base_response_builder(error.status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::CONTENT_LENGTH, body.len().to_string());
    if let Some(allow) = error.allow {
        builder = builder.header(header::ALLOW, allow);
    }
    builder
        .body(Body::from(body))
        .unwrap_or_else(|_| empty_status_response(error.status))
}

fn empty_status_response(status: u16) -> Response {
    let mut builder = Response::builder().status(status);
    for (name, value) in STATIC_HEADERS {
        builder = builder.header(name, value);
    }
    builder
        .header(header::CONTENT_LENGTH, "0")
        .body(Body::empty())
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

fn upgrade_rejection(status: u16) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_LENGTH, "0")
        .header(header::CONNECTION, "close")
        .body(Body::empty())
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

/// Read and validate a JSON request body exactly like `readJsonBody`:
/// declared/actual size over 512 KiB -> 413; empty body -> `{}` regardless of
/// content type; otherwise require an `application/json*` content type and a
/// top-level JSON object.
async fn read_json_body(headers: &HeaderMap, body: Body) -> Result<Value, HttpError> {
    // Bodies larger than the 512 KiB limit are rejected with 413. Oversized
    // bodies up to a hard drain cap are consumed (discarded) first so HTTP/1.1
    // clients reliably receive the 413 response instead of a connection reset.
    const HARD_DRAIN_CAP: usize = 16 * 1024 * 1024;
    let mut oversized = false;
    if let Some(value) = header_str(headers, "content-length") {
        if let Ok(declared) = value.trim().parse::<u64>() {
            if declared > MAX_BODY_BYTES as u64 {
                if declared > HARD_DRAIN_CAP as u64 {
                    return Err(HttpError::new(413, "请求体过大"));
                }
                oversized = true;
            }
        }
    }
    let mut stream = body.into_data_stream();
    let mut bytes: Vec<u8> = Vec::new();
    let mut total: usize = 0;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(chunk) => {
                total = total.saturating_add(chunk.len());
                if total > HARD_DRAIN_CAP {
                    return Err(HttpError::new(413, "请求体过大"));
                }
                if total > MAX_BODY_BYTES {
                    oversized = true;
                    bytes.clear();
                } else if !oversized {
                    bytes.extend_from_slice(&chunk);
                }
            }
            Err(_) => return Err(HttpError::new(400, "读取请求体失败")),
        }
    }
    if oversized {
        return Err(HttpError::new(413, "请求体过大"));
    }
    if bytes.is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    let content_type = header_str(headers, "content-type")
        .unwrap_or("")
        .to_ascii_lowercase();
    if !content_type.starts_with("application/json") {
        return Err(HttpError::new(415, "请求必须使用 application/json"));
    }
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(value) if value.is_object() => Ok(value),
        Ok(_) => Err(HttpError::new(400, "请求体必须是 JSON 对象")),
        Err(_) => Err(HttpError::new(400, "请求体不是有效的 JSON")),
    }
}

const KNOWN_API_PATHS: [&str; 14] = [
    "/api/status",
    "/api/providers",
    "/api/refresh",
    "/api/active",
    "/api/stop",
    "/api/presence",
    "/api/assistant",
    "/api/assistant/settings",
    "/api/assistant/reset",
    "/api/assistant/test-speech",
    "/api/chat",
    "/api/actions",
    "/api/actions/run",
    "/api/actions/reload",
];

/// Build the axum router for the bridge (fallback handler mirrors Node's
/// `handleRequest`/`handleStatic` routing and method rules).
pub fn build_router(bridge: Arc<AiBridge>) -> Router {
    Router::new().fallback(any(handle_http)).with_state(bridge)
}

async fn handle_http(State(bridge): State<Arc<AiBridge>>, request: Request) -> Response {
    match handle_http_inner(bridge, request).await {
        Ok(response) => response,
        Err(error) => json_error_response(&error),
    }
}

async fn handle_http_inner(bridge: Arc<AiBridge>, request: Request) -> Result<Response, HttpError> {
    let (mut parts, body) = request.into_parts();
    let method = parts.method.clone();
    let path = parts.uri.path().to_string();
    if path.is_empty() {
        return Err(HttpError::new(400, "无效路径"));
    }

    // WebSocket upgrade on /ws: Node's handleUpgrade checks pathname, then
    // Origin (403) and token (401) before the handshake.
    if path == "/ws" && method == Method::GET && is_websocket_upgrade(&parts.headers) {
        if !origin_allowed(
            parts
                .headers
                .get(header::ORIGIN)
                .and_then(|value| value.to_str().ok()),
        ) {
            return Ok(upgrade_rejection(403));
        }
        let provided = query_param(parts.uri.query(), "token").unwrap_or_default();
        if !token_matches(&provided, &bridge.token) {
            return Ok(upgrade_rejection(401));
        }
        let upgrade = WebSocketUpgrade::from_request_parts(&mut parts, &bridge)
            .await
            .map_err(|_| HttpError::new(400, "Bad Request"))?;
        let upgrade = upgrade
            .max_message_size(MAX_WS_MESSAGE_BYTES)
            .max_frame_size(MAX_WS_MESSAGE_BYTES);
        let state = Arc::clone(&bridge);
        return Ok(upgrade.on_upgrade(move |socket| ws_client_task(state, socket)));
    }

    if !origin_allowed(
        parts
            .headers
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok()),
    ) {
        return Err(HttpError::new(403, "来源不允许"));
    }

    if !path.starts_with("/api/") {
        return Ok(handle_static(&bridge, &method, &path));
    }

    let provided = provided_token(
        header_str(&parts.headers, "x-clt-ai-token"),
        header_str(&parts.headers, "authorization"),
    );
    if !token_matches(&provided, &bridge.token) {
        return Err(HttpError::new(401, "需要有效的本地 AI Bridge 令牌"));
    }

    if method == Method::POST {
        if let Some(rest) = path.strip_prefix("/api/providers/") {
            let id = decode_uri_component(rest).map_err(|_| HttpError::new(400, "无效的厂商 ID"))?;
            if id.is_empty() || id.contains('/') {
                return Err(HttpError::new(404, "未知的模型厂商"));
            }
            let json = read_json_body(&parts.headers, body).await?;
            let provider = bridge.update_provider(&id, &json).await?;
            let payload = bridge.providers_payload().await;
            let mut value = serde_json::to_value(&payload)
                .map_err(|_| HttpError::new(500, "本地 AI Bridge 内部错误"))?;
            if let Value::Object(map) = &mut value {
                let provider_value = serde_json::to_value(&provider)
                    .map_err(|_| HttpError::new(500, "本地 AI Bridge 内部错误"))?;
                map.insert("provider".to_string(), provider_value);
                map.insert("ok".to_string(), Value::Bool(true));
            }
            return Ok(json_value_response(200, &value));
        }
    }

    match (method.as_str(), path.as_str()) {
        ("GET", "/api/status") => {
            let payload = bridge.status_payload().await;
            Ok(json_response(200, &payload))
        }
        ("GET", "/api/providers") => {
            let payload = bridge.providers_payload().await;
            Ok(json_response(200, &payload))
        }
        ("POST", "/api/refresh") => {
            let json = read_json_body(&parts.headers, body).await?;
            match json.get("provider") {
                None => bridge.refresh_configured("manual").await,
                Some(Value::String(provider)) if provider.is_empty() => {
                    bridge.refresh_configured("manual").await
                }
                Some(Value::String(provider)) => {
                    let Some(def) = get_provider_def(provider) else {
                        return Err(HttpError::new(404, "未知的模型厂商"));
                    };
                    let _ = bridge.refresh_provider(def.id, "manual").await;
                    bridge.ensure_active_selection(true, true).await;
                }
                Some(_) => return Err(HttpError::new(400, "provider 必须是字符串")),
            }
            let payload = bridge.providers_payload().await;
            Ok(json_response(200, &payload))
        }
        ("POST", "/api/active") => {
            let json = read_json_body(&parts.headers, body).await?;
            let payload = bridge.set_active(&json).await?;
            Ok(json_response(200, &payload))
        }
        ("POST", "/api/stop") => {
            let stopped = bridge.stop_chat().await;
            Ok(json_response(
                200,
                &StopPayload {
                    ok: true,
                    stopped,
                },
            ))
        }
        ("POST", "/api/presence") => {
            let json = read_json_body(&parts.headers, body).await?;
            let payload = bridge.apply_presence(&json).await?;
            Ok(json_value_response(200, &payload))
        }
        ("GET", "/api/assistant") => {
            let payload = bridge.assistant_response().await;
            Ok(json_response(200, &payload))
        }
        ("POST", "/api/assistant/settings") => {
            let json = read_json_body(&parts.headers, body).await?;
            let assistant = bridge.update_assistant_settings(&json).await?;
            Ok(json_response(200, &AssistantResponse { ok: true, assistant }))
        }
        ("POST", "/api/assistant/reset") => {
            let assistant = bridge.reset_assistant_conversation().await?;
            Ok(json_response(200, &AssistantResponse { ok: true, assistant }))
        }
        ("POST", "/api/assistant/test-speech") => {
            let assistant = bridge.test_assistant_speech().await?;
            Ok(json_response(200, &AssistantResponse { ok: true, assistant }))
        }
        ("GET", "/api/actions") => {
            if let Some(engine) = &bridge.actions {
                Ok(json_value_response(200, &engine.api_payload()))
            } else {
                Ok(json_value_response(
                    200,
                    &json!({ "ok": true, "enabled": false }),
                ))
            }
        }
        ("POST", "/api/actions/run") => {
            let Some(engine) = bridge.actions.clone() else {
                return Err(HttpError::new(
                    403,
                    "当前启动模式未启用本地动作；请使用完整功能入口，或以 --allow-actions 手动启动",
                ));
            };
            let json = read_json_body(&parts.headers, body).await?;
            let request: crate::actions::ActionRequest = serde_json::from_value(json)
                .map_err(|_| HttpError::new(400, "动作请求格式无效或包含未知字段"))?;
            let outcome = tokio::task::spawn_blocking(move || {
                engine.run_confirmed(request, "console")
            })
            .await
            .map_err(|_| HttpError::new(500, "本地动作任务异常结束"))?;
            let value = serde_json::to_value(&outcome)
                .map_err(|_| HttpError::new(500, "本地动作结果序列化失败"))?;
            Ok(json_value_response(200, &value))
        }
        ("POST", "/api/actions/reload") => {
            let Some(engine) = bridge.actions.clone() else {
                return Err(HttpError::new(403, "当前启动模式未启用本地动作"));
            };
            engine.reload(true);
            Ok(json_value_response(200, &engine.api_payload()))
        }
        ("POST", "/api/chat") => {
            let json = read_json_body(&parts.headers, body).await?;
            let response = bridge.handle_chat(json).await?;
            Ok(response)
        }
        _ => {
            if KNOWN_API_PATHS.contains(&path.as_str()) {
                let allow = if matches!(
                    path.as_str(),
                    "/api/status" | "/api/providers" | "/api/assistant" | "/api/actions"
                ) {
                    "GET"
                } else {
                    "POST"
                };
                Err(HttpError::new(405, "不支持的请求方法").with_allow(allow))
            } else {
                Err(HttpError::new(404, "未找到该本地 AI 接口"))
            }
        }
    }
}

/// `handleStatic(req, res, pathname)`.
fn handle_static(bridge: &AiBridge, method: &Method, path: &str) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return json_error_response(
            &HttpError::new(405, "Method Not Allowed").with_allow("GET, HEAD"),
        );
    }
    if path == "/favicon.ico" {
        let mut builder = base_response_builder(204);
        builder = builder.header(header::CACHE_CONTROL, "no-store");
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| empty_status_response(204));
    }
    let Some(asset) = bridge.assets.get(path) else {
        let body = "Not found";
        let builder = base_response_builder(404)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CONTENT_LENGTH, body.len().to_string())
            .header(header::CACHE_CONTROL, "no-store");
        let payload = if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(body)
        };
        return builder
            .body(payload)
            .unwrap_or_else(|_| empty_status_response(404));
    };
    let length = asset.body.len();
    let builder = base_response_builder(200)
        .header(header::CONTENT_TYPE, asset.content_type)
        .header(header::CONTENT_LENGTH, length.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("content-security-policy", ADMIN_CSP);
    let payload = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from(asset.body.clone())
    };
    builder
        .body(payload)
        .unwrap_or_else(|_| empty_status_response(200))
}

/* -------------------------------------------------------------------------- */
/* WebSocket HUD protocol                                                      */
/* -------------------------------------------------------------------------- */

async fn ws_client_task(bridge: Arc<AiBridge>, mut socket: WebSocket) {
    let (tx, mut rx) = mpsc::channel::<String>(128);
    let client_id = bridge.next_client_id.fetch_add(1, Ordering::SeqCst);
    let mut shutdown_rx = bridge.shutdown_tx.subscribe();
    {
        let mut inner = bridge.inner.lock().await;
        inner.clients.insert(client_id, tx);
        let hello = bridge.build_hello(&inner);
        let state = bridge.build_state(&inner);
        if let Some(sender) = inner.clients.get(&client_id) {
            let _ = sender.try_send(hello);
            let _ = sender.try_send(state);
        }
    }
    let mut heartbeat = tokio::time::interval(Duration::from_millis(HEARTBEAT_MS));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    heartbeat.tick().await; // consume the immediate first tick
    let mut awaiting_pong = false;
    loop {
        tokio::select! {
            biased;
            changed = shutdown_rx.changed() => {
                if changed.is_ok() && *shutdown_rx.borrow() {
                    let _ = socket
                        .send(WsMessage::Close(Some(CloseFrame {
                            code: 1001,
                            reason: Utf8Bytes::from_static("ai bridge stopping"),
                        })))
                        .await;
                }
                break;
            }
            outbound = rx.recv() => {
                let Some(text) = outbound else { break };
                if socket.send(WsMessage::Text(text.into())).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(WsMessage::Text(text))) => {
                        if text.len() <= MAX_WS_TEXT_BYTES {
                            handle_ws_text(&bridge, &mut socket, text.as_str()).await;
                        }
                    }
                    Some(Ok(WsMessage::Pong(_))) => {
                        awaiting_pong = false;
                    }
                    Some(Ok(WsMessage::Ping(_))) | Some(Ok(WsMessage::Binary(_))) => {
                        // Tungstenite answers Ping frames itself; only Pong
                        // resets the liveness flag, like the Node ws bridge.
                    }
                    Some(Ok(WsMessage::Close(_))) | None => break,
                    Some(Err(_)) => break,
                }
            }
            _ = heartbeat.tick() => {
                if awaiting_pong {
                    break;
                }
                awaiting_pong = true;
                if socket.send(WsMessage::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
        }
    }
    let mut inner = bridge.inner.lock().await;
    inner.clients.remove(&client_id);
}

async fn handle_ws_text(bridge: &Arc<AiBridge>, socket: &mut WebSocket, text: &str) {
    let Ok(message) = serde_json::from_str::<Value>(text) else {
        return;
    };
    if message.get("protocol").and_then(Value::as_str) != Some("clt-ai") {
        return;
    }
    match message.get("type").and_then(Value::as_str) {
        Some("ping") => {
            let pong = json!({
                "protocol": "clt-ai",
                "v": 1,
                "type": "pong",
                "ts": bridge.now(),
            })
            .to_string();
            let _ = socket.send(WsMessage::Text(pong.into())).await;
        }
        Some("assistant-command") => {
            match message.get("action").and_then(Value::as_str) {
                Some("toggle") => {
                    bridge.toggle_assistant_listening().await;
                }
                Some("stop") => {
                    bridge.stop_assistant_activity().await;
                }
                _ => {}
            };
        }
        _ => {}
    }
}

/* -------------------------------------------------------------------------- */
/* Module tests (HTTP/WS integration and helper behaviour)                     */
/* -------------------------------------------------------------------------- */

#[cfg(test)]
#[path = "ai_bridge/tests.rs"]
mod tests;

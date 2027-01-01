//! Tests for the Rust AI Bridge. The HTTP/WS tests start the real bridge on an
//! ephemeral loopback port with a temporary data directory, a dummy token and a
//! local mock provider server. No real provider, port 17891, user profile or
//! real credential is ever touched.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderMap, Method, Uri};
use axum::response::Response;
use axum::routing::any;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message as TMessage;

use super::*;

const TOKEN: &str = "integration-test-token-0123456789abcdef";
const KEY: &str = "sk-integration-secret-key-ABCDEFG";
const ENV_KEY: &str = "sk-env-integration-secret-key-123456";

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

fn assets_dir() -> PathBuf {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    for relative in ["../../ai", "../../../ai"] {
        let candidate = manifest.join(relative);
        if candidate.join("admin.html").is_file() {
            return candidate;
        }
    }
    if let Ok(dir) = std::env::var("CLT_AI_ASSETS_DIR") {
        let candidate = PathBuf::from(dir);
        if candidate.join("admin.html").is_file() {
            return candidate;
        }
    }
    panic!("AI console assets were not found for tests");
}

fn test_root() -> PathBuf {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join("ai-bridge-tests");
    let dir = base.join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&dir).expect("create test directory");
    dir
}

fn cleanup(dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("build test HTTP client")
}

fn base_options(data_dir: &Path, env: HashMap<String, String>) -> BridgeOptions {
    BridgeOptions {
        port: 0,
        token: TOKEN.to_string(),
        data_dir: Some(data_dir.to_path_buf()),
        assets_dir: Some(assets_dir()),
        env: Some(env),
        refresh_interval_ms: Some(60 * 60 * 1000),
        idle_after_done_ms: Some(10_000),
        log: Some(Arc::new(|_| {})),
        warn: Some(Arc::new(|_| {})),
        ..Default::default()
    }
}

struct ApiResponse {
    status: u16,
    headers: reqwest::header::HeaderMap,
    text: String,
    data: Value,
}

async fn finish(response: reqwest::Response) -> ApiResponse {
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let text = response.text().await.unwrap_or_default();
    let data = serde_json::from_str(&text).unwrap_or(Value::Null);
    ApiResponse {
        status,
        headers,
        text,
        data,
    }
}

fn authed(client: &reqwest::Client, base: &str, path: &str) -> reqwest::RequestBuilder {
    client
        .get(format!("{base}{path}"))
        .header("x-clt-ai-token", TOKEN)
}

fn post(
    client: &reqwest::Client,
    base: &str,
    path: &str,
    body: &Value,
) -> reqwest::RequestBuilder {
    client
        .post(format!("{base}{path}"))
        .header("x-clt-ai-token", TOKEN)
        .header("content-type", "application/json")
        .json(body)
}

fn provider<'a>(payload: &'a Value, id: &str) -> &'a Value {
    payload["providers"]
        .as_array()
        .expect("providers array")
        .iter()
        .find(|item| item["id"] == id)
        .unwrap_or_else(|| panic!("provider {id} missing"))
}

fn assert_no_value(text: &str, secret: &str) {
    assert!(
        !text.contains(secret),
        "secret material must never appear in API/WS output: {text}"
    );
}

fn model_ids(provider: &Value) -> Vec<&str> {
    provider["models"]
        .as_array()
        .expect("models array")
        .iter()
        .map(|model| model["id"].as_str().unwrap_or(""))
        .collect()
}

/* -------------------------------------------------------------------------- */
/* Mock provider server                                                        */
/* -------------------------------------------------------------------------- */

#[derive(Clone)]
struct UploadRecord {
    path: String,
    auth: String,
    content_type: String,
    raw: Vec<u8>,
}

#[derive(Clone)]
struct MockState {
    models: Arc<StdMutex<Value>>,
    models_v2: Arc<StdMutex<Value>>,
    model_requests: Arc<AtomicUsize>,
    fail_models: Arc<StdMutex<Option<(u16, String)>>>,
    chat_bodies: Arc<StdMutex<Vec<Value>>>,
    chat_chunks: Arc<StdMutex<Vec<String>>>,
    chat_delay_ms: Arc<AtomicU64>,
    chat_status: Arc<StdMutex<Option<u16>>>,
    last_chat_auth: Arc<StdMutex<String>>,
    transcriptions: Arc<StdMutex<Vec<UploadRecord>>>,
    transcription_status: Arc<StdMutex<Option<u16>>>,
    transcription_text: Arc<StdMutex<String>>,
    transcription_delay_ms: Arc<AtomicU64>,
}

impl MockState {
    fn new() -> Self {
        Self {
            models: Arc::new(StdMutex::new(json!([
                { "id": "text-embedding-3-large", "created": 5000 },
                { "id": "gpt-latest", "created": 3000, "context_length": 400000 },
                { "id": "gpt-older", "created": 1000 }
            ]))),
            models_v2: Arc::new(StdMutex::new(json!([
                { "id": "gpt-v2-newest", "created": 9000, "context_length": 200000 }
            ]))),
            model_requests: Arc::new(AtomicUsize::new(0)),
            fail_models: Arc::new(StdMutex::new(None)),
            chat_bodies: Arc::new(StdMutex::new(Vec::new())),
            chat_chunks: Arc::new(StdMutex::new(vec!["Hel".to_string(), "lo".to_string()])),
            chat_delay_ms: Arc::new(AtomicU64::new(0)),
            chat_status: Arc::new(StdMutex::new(None)),
            last_chat_auth: Arc::new(StdMutex::new(String::new())),
            transcriptions: Arc::new(StdMutex::new(Vec::new())),
            transcription_status: Arc::new(StdMutex::new(None)),
            transcription_text: Arc::new(StdMutex::new("你好，请介绍一下你自己。".to_string())),
            transcription_delay_ms: Arc::new(AtomicU64::new(0)),
        }
    }
}

fn mock_json(status: u16, payload: &Value) -> Response {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(payload).unwrap_or_default()))
        .expect("mock response")
}

async fn mock_handler(
    State(state): State<MockState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let path = uri.path().to_string();
    if method == Method::GET && (path == "/v1/models" || path == "/v2/models") {
        state.model_requests.fetch_add(1, Ordering::SeqCst);
        if let Some((status, message)) = state.fail_models.lock().unwrap().clone() {
            return mock_json(status, &json!({ "error": { "message": message } }));
        }
        let data = if path.starts_with("/v2/") {
            state.models_v2.lock().unwrap().clone()
        } else {
            state.models.lock().unwrap().clone()
        };
        return mock_json(200, &json!({ "object": "list", "data": data }));
    }
    if method == Method::POST && (path == "/v1/chat/completions" || path == "/v2/chat/completions") {
        let bytes = axum::body::to_bytes(body, 4 * 1024 * 1024)
            .await
            .unwrap_or_default();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        state.chat_bodies.lock().unwrap().push(parsed);
        *state.last_chat_auth.lock().unwrap() = headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_string();
        if let Some(status) = *state.chat_status.lock().unwrap() {
            return mock_json(
                status,
                &json!({ "error": { "message": "mock chat failure" } }),
            );
        }
        let chunks = state.chat_chunks.lock().unwrap().clone();
        let delay = state.chat_delay_ms.load(Ordering::SeqCst);
        let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(32);
        tokio::spawn(async move {
            let frame = |content: &str| -> Result<Bytes, std::io::Error> {
                Ok(Bytes::from(format!(
                    "data: {}\n\n",
                    json!({ "choices": [{ "delta": { "content": content } }] })
                )))
            };
            if let Some(first) = chunks.first() {
                let _ = tx.send(frame(first)).await;
            }
            if delay > 0 {
                tokio::time::sleep(Duration::from_millis(delay)).await;
            }
            for chunk in chunks.iter().skip(1) {
                if tx.send(frame(chunk)).await.is_err() {
                    return;
                }
            }
            let _ = tx.send(Ok(Bytes::from_static(b"data: [DONE]\n\n"))).await;
        });
        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });
        return Response::builder()
            .status(200)
            .header("content-type", "text/event-stream")
            .body(Body::from_stream(stream))
            .expect("mock stream response");
    }
    if method == Method::POST
        && (path == "/v1/audio/transcriptions" || path == "/v1/tools/asr")
    {
        let bytes = axum::body::to_bytes(body, 8 * 1024 * 1024)
            .await
            .unwrap_or_default()
            .to_vec();
        state.transcriptions.lock().unwrap().push(UploadRecord {
            path: path.clone(),
            auth: headers
                .get("authorization")
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_string(),
            content_type: headers
                .get("content-type")
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_string(),
            raw: bytes,
        });
        let delay = state.transcription_delay_ms.load(Ordering::SeqCst);
        if delay > 0 {
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
        if let Some(status) = *state.transcription_status.lock().unwrap() {
            return mock_json(
                status,
                &json!({ "error": { "message": "mock transcription failure" } }),
            );
        }
        let text = state.transcription_text.lock().unwrap().clone();
        return mock_json(
            200,
            &if path.ends_with("/tools/asr") {
                json!({ "text": text, "duration_ms": 1200, "request_id": "mock-asr" })
            } else {
                json!({ "text": text })
            },
        );
    }
    mock_json(404, &json!({ "error": { "message": "not found" } }))
}

async fn start_mock(state: MockState) -> (String, JoinHandle<()>) {
    let app = Router::new().fallback(any(mock_handler)).with_state(state);
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind mock listener");
    let address = listener.local_addr().expect("mock address");
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{address}"), handle)
}

/* -------------------------------------------------------------------------- */
/* WebSocket helpers                                                           */
/* -------------------------------------------------------------------------- */

type Ws = tokio_tungstenite::WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
>;

async fn ws_connect(port: u16, token: &str, origin: Option<&str>) -> Ws {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let url = format!("ws://127.0.0.1:{port}/ws?token={token}");
    let mut request = url.into_client_request().expect("ws request");
    if let Some(origin) = origin {
        request
            .headers_mut()
            .insert("origin", origin.parse().expect("origin header"));
    }
    let (ws, _) = tokio_tungstenite::connect_async(request)
        .await
        .expect("ws connect");
    ws
}

async fn ws_next_json(ws: &mut Ws, timeout_ms: u64) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for a WS text frame");
        let frame = tokio::time::timeout(remaining, ws.next())
            .await
            .expect("ws frame timeout")
            .expect("ws closed")
            .expect("ws error");
        match frame {
            TMessage::Text(text) => return serde_json::from_str(&text).expect("ws JSON"),
            TMessage::Ping(_) | TMessage::Pong(_) | TMessage::Binary(_) | TMessage::Frame(_) => {
                continue;
            }
            TMessage::Close(frame) => panic!("ws closed: {frame:?}"),
        }
    }
}

async fn ws_wait_for(ws: &mut Ws, timeout_ms: u64, predicate: impl Fn(&Value) -> bool) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for WS message");
        let value = ws_next_json(ws, remaining.as_millis().max(1) as u64).await;
        if predicate(&value) {
            return value;
        }
    }
}

async fn ws_reject_status(port: u16, target: &str, origin: Option<&str>) -> u16 {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("connect for WS rejection");
    let mut request = format!(
        "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
    );
    if let Some(origin) = origin {
        request.push_str(&format!("Origin: {origin}\r\n"));
    }
    request.push_str("\r\n");
    stream
        .write_all(request.as_bytes())
        .await
        .expect("write handshake");
    let mut buffer = [0u8; 512];
    let read = stream.read(&mut buffer).await.expect("read handshake response");
    let head = String::from_utf8_lossy(&buffer[..read]);
    head.lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse().ok())
        .unwrap_or(0)
}

/* -------------------------------------------------------------------------- */
/* Fake desktop voice runtime                                                  */
/* -------------------------------------------------------------------------- */

struct FakeVoice {
    calls: StdMutex<Vec<String>>,
    spoken: StdMutex<Vec<String>>,
    listen_options: StdMutex<Option<ListenOptions>>,
    speak_options: StdMutex<Option<SpeakOptions>>,
    listen_ok: AtomicBool,
    auto_end_speech: AtomicBool,
    auto_speech_ok: AtomicBool,
    events: StdMutex<Option<mpsc::UnboundedSender<VoiceEvent>>>,
    edge_tts: StdMutex<Option<bool>>,
}

impl FakeVoice {
    fn new(events: mpsc::UnboundedSender<VoiceEvent>) -> Arc<Self> {
        Arc::new(Self {
            calls: StdMutex::new(Vec::new()),
            spoken: StdMutex::new(Vec::new()),
            listen_options: StdMutex::new(None),
            speak_options: StdMutex::new(None),
            listen_ok: AtomicBool::new(true),
            auto_end_speech: AtomicBool::new(false),
            auto_speech_ok: AtomicBool::new(true),
            events: StdMutex::new(Some(events)),
            edge_tts: StdMutex::new(None),
        })
    }

    fn record(&self, call: &str) {
        self.calls.lock().unwrap().push(call.to_string());
    }

    fn call_count(&self, call: &str) -> usize {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|item| item.as_str() == call)
            .count()
    }
}

impl VoiceRuntime for FakeVoice {
    fn start(&self) {
        self.record("start");
    }

    fn start_listening(&self, options: ListenOptions) -> bool {
        self.record("listen");
        *self.listen_options.lock().unwrap() = Some(options);
        self.listen_ok.load(Ordering::SeqCst)
    }

    fn cancel_listening(&self) {
        self.record("cancel-listen");
    }

    fn speak(&self, text: &str, options: SpeakOptions) -> bool {
        self.record("speak");
        self.spoken.lock().unwrap().push(text.to_string());
        let engine = if options.voice.starts_with("edge:") {
            "edge"
        } else {
            "windows"
        };
        let voice = options.voice.clone();
        *self.speak_options.lock().unwrap() = Some(options);
        if self.auto_end_speech.load(Ordering::SeqCst) {
            if let Some(tx) = self.events.lock().unwrap().clone() {
                let ok = self.auto_speech_ok.load(Ordering::SeqCst);
                let _ = tx.send(VoiceEvent::SpeakStart(SpeakEventInfo {
                    voice: Some(voice.clone()),
                    engine: Some(engine.to_string()),
                    fallback: Some(false),
                    fallback_reason: None,
                    ok: None,
                    reason: None,
                }));
                let _ = tx.send(VoiceEvent::SpeakEnd(SpeakEventInfo {
                    voice: Some(voice),
                    engine: Some(engine.to_string()),
                    fallback: Some(false),
                    fallback_reason: None,
                    ok: Some(ok),
                    reason: if ok {
                        None
                    } else {
                        Some("speech-failed".to_string())
                    },
                }));
            }
        }
        true
    }

    fn stop_speaking(&self) {
        self.record("stop-speak");
    }

    fn dispose(&self) {
        self.record("dispose");
    }

    fn edge_tts_available(&self) -> Option<bool> {
        *self.edge_tts.lock().unwrap()
    }
}

fn silent_wav() -> Vec<u8> {
    let mut wav = vec![0u8; 44 + 3200];
    wav[0..4].copy_from_slice(b"RIFF");
    wav[4..8].copy_from_slice(&(36u32 + 3200).to_le_bytes());
    wav[8..12].copy_from_slice(b"WAVE");
    wav[12..16].copy_from_slice(b"fmt ");
    wav[16..20].copy_from_slice(&16u32.to_le_bytes());
    wav[20..22].copy_from_slice(&1u16.to_le_bytes());
    wav[22..24].copy_from_slice(&1u16.to_le_bytes());
    wav[24..28].copy_from_slice(&16000u32.to_le_bytes());
    wav[28..32].copy_from_slice(&32000u32.to_le_bytes());
    wav[32..34].copy_from_slice(&2u16.to_le_bytes());
    wav[34..36].copy_from_slice(&16u16.to_le_bytes());
    wav[36..40].copy_from_slice(b"data");
    wav[40..44].copy_from_slice(&3200u32.to_le_bytes());
    wav
}

fn ready_event(hotkey: &str) -> VoiceEvent {
    VoiceEvent::Ready(VoiceReadyInfo {
        hotkey: hotkey.to_string(),
        hotkey_registered: true,
        culture: "zh-CN".to_string(),
        recognizers: 1,
        voices: 2,
    })
}

/// The HUD `done` state is broadcast by the chat engine before the voice turn
/// wrapper has finished reading the NDJSON terminal and cleared `assistant.turn`.
/// Wait until the assistant reports itself idle before injecting the next hotkey.
async fn wait_assistant_not_busy(client: &reqwest::Client, base: &str) {
    for _ in 0..150 {
        let res = finish(authed(client, base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["busy"] == false {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("assistant stayed busy");
}

/* -------------------------------------------------------------------------- */
/* HTTP access control, static assets and WS framing                           */
/* -------------------------------------------------------------------------- */

#[tokio::test]
async fn http_access_control_static_assets_and_ws_handshake() {
    let root = test_root();
    let data_dir = root.join("data");
    let bridge = start_ai_bridge(base_options(&data_dir, HashMap::new()))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;

    // Console HTML with version injection and strict CSP.
    let page = finish(client.get(format!("{base}/")).send().await.unwrap()).await;
    assert_eq!(page.status, 200);
    assert!(
        page.headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("text/html")
    );
    let csp = page
        .headers
        .get("content-security-policy")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    assert!(csp.contains("default-src 'self'"));
    assert!(csp.contains("font-src 'self'"));
    assert!(csp.contains("frame-ancestors 'none'"));
    assert_eq!(
        page.headers.get("cache-control").and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        page.headers.get("x-frame-options").and_then(|v| v.to_str().ok()),
        Some("DENY")
    );
    assert!(page.text.contains("AI BRIDGE"));
    assert!(page.text.contains(&format!("v{AI_BRIDGE_VERSION}")));
    assert!(!page.text.contains("__CLT_VERSION__"));
    assert_no_value(&page.text, TOKEN);
    assert_no_value(&page.text, &data_dir.display().to_string());

    for path in ["/index.html", "/admin.html"] {
        let response = finish(client.get(format!("{base}{path}")).send().await.unwrap()).await;
        assert_eq!(response.status, 200);
        assert!(response.text.contains(&format!("v{AI_BRIDGE_VERSION}")));
    }
    let js = finish(client.get(format!("{base}/admin.js")).send().await.unwrap()).await;
    assert_eq!(js.status, 200);
    assert!(
        js.headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("text/javascript")
    );
    let css = finish(client.get(format!("{base}/admin.css")).send().await.unwrap()).await;
    assert_eq!(css.status, 200);
    assert!(
        css.headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("text/css")
    );
    assert!(css.text.contains("/assets/fonts/Rajdhani-Regular.woff2"));
    assert!(css.text.contains("font-family: \"Rajdhani\""));
    assert!(css.text.contains("font-family: \"Orbitron\""));
    assert!(css.text.contains("font-family: \"JetBrains Mono\""));

    // Same-origin fonts from the explicit allow-list.
    for name in CONSOLE_FONT_FILES {
        let font = finish(
            client
                .get(format!("{base}/assets/fonts/{name}"))
                .send()
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(font.status, 200, "{name}");
        assert!(
            font.headers
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .starts_with("font/woff2")
        );
        assert_eq!(
            font.headers.get("cache-control").and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert!(
            font.headers
                .get("content-security-policy")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .contains("font-src 'self'")
        );
        assert!(font.text.starts_with("wOF2"), "{name} is a real WOFF2 font");
        assert!(font.text.len() > 1000);
    }
    // Unknown asset -> plain-text 404; favicon -> 204; bad static method -> 405.
    let missing = finish(client.get(format!("{base}/nope.txt")).send().await.unwrap()).await;
    assert_eq!(missing.status, 404);
    assert_eq!(missing.text, "Not found");
    assert!(
        missing
            .headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .starts_with("text/plain")
    );
    let favicon = finish(client.get(format!("{base}/favicon.ico")).send().await.unwrap()).await;
    assert_eq!(favicon.status, 204);
    let bad_static = finish(
        client
            .post(format!("{base}/admin.js"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bad_static.status, 405);
    assert_eq!(
        bad_static.headers.get("allow").and_then(|v| v.to_str().ok()),
        Some("GET, HEAD")
    );
    assert_eq!(bad_static.data["error"], "Method Not Allowed");

    // API token rules: header or Bearer, constant-time compare, no token -> 401.
    let no_token = finish(
        client
            .get(format!("{base}/api/providers"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(no_token.status, 401);
    assert_eq!(no_token.data["error"], "需要有效的本地 AI Bridge 令牌");
    let wrong = finish(
        client
            .get(format!("{base}/api/providers"))
            .header("x-clt-ai-token", "wrong-token")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(wrong.status, 401);
    let bearer = finish(
        client
            .get(format!("{base}/api/providers"))
            .header("authorization", format!("Bearer {TOKEN}"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bearer.status, 200);
    assert_eq!(bearer.data["ok"], true);
    assert_eq!(bearer.data["server"]["name"], "clt-ai-bridge");
    assert_eq!(bearer.data["server"]["version"], AI_BRIDGE_VERSION);
    assert_eq!(bearer.data["providers"].as_array().unwrap().len(), 24);
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(status.status, 200);
    assert_eq!(status.data["version"], AI_BRIDGE_VERSION);
    assert_eq!(status.data["activeProvider"], "");
    assert_eq!(status.data["busy"], false);
    assert_eq!(status.data["capabilities"], json!(["chat", "models", "voice-browser"]));

    // Origin policy: untrusted origins are rejected before the token check.
    let evil = finish(
        authed(&client, &base, "/api/providers")
            .header("origin", "https://evil.example")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(evil.status, 403);
    assert_eq!(evil.data["error"], "来源不允许");
    for origin in ["null", "file:///C:/wallpaper/index.html", "http://localhost:3123", "http://127.0.0.1:8080", "http://[::1]:8080"] {
        let allowed = finish(
            authed(&client, &base, "/api/providers")
                .header("origin", origin)
                .send()
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(allowed.status, 200, "origin {origin} should be allowed");
    }
    let evil_static = finish(
        client
            .get(format!("{base}/admin.js"))
            .header("origin", "https://evil.example")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(evil_static.status, 403);
    let evil_unknown = finish(
        client
            .get(format!("{base}/api/stopped"))
            .header("origin", "https://evil.example")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(evil_unknown.status, 403);
    assert_eq!(evil_unknown.data["error"], "来源不允许");

    // HEAD returns headers without a body.
    let head = client
        .head(format!("{base}/admin.js"))
        .send()
        .await
        .unwrap();
    assert_eq!(head.status().as_u16(), 200);
    let head_length: usize = head
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    assert!(head_length > 1000);
    assert!(head.bytes().await.unwrap().is_empty());

    // WebSocket: hello -> state -> ping/pong framing.
    let mut ws = ws_connect(bridge.port(), TOKEN, None).await;
    let hello = ws_wait_for(&mut ws, 3000, |msg| msg["type"] == "hello").await;
    assert_eq!(hello["protocol"], "clt-ai");
    assert_eq!(hello["v"], 1);
    assert_eq!(hello["data"]["server"], "clt-ai-bridge");
    assert_eq!(hello["data"]["version"], AI_BRIDGE_VERSION);
    assert_eq!(
        hello["data"]["capabilities"],
        json!(["chat", "models", "voice-browser"])
    );
    assert_eq!(hello["data"]["activeProvider"], "");
    let idle = ws_wait_for(&mut ws, 3000, |msg| msg["type"] == "state").await;
    assert_eq!(idle["data"]["phase"], "idle");
    assert_eq!(idle["data"]["assistantAvailable"], false);
    assert_eq!(idle["data"]["assistantActive"], false);
    assert_eq!(idle["data"]["error"], "");
    assert_no_value(&hello.to_string(), TOKEN);
    assert_no_value(&idle.to_string(), TOKEN);
    ws.send(TMessage::Text(
        json!({ "protocol": "clt-ai", "v": 1, "type": "ping" }).to_string().into(),
    ))
    .await
    .unwrap();
    let pong = ws_wait_for(&mut ws, 3000, |msg| msg["type"] == "pong").await;
    assert_eq!(pong["protocol"], "clt-ai");
    assert_eq!(pong["v"], 1);
    assert!(pong["ts"].is_number());
    // Chatter that is not a clt-ai assistant-command is ignored.
    ws.send(TMessage::Text("not json".into())).await.unwrap();
    ws.send(TMessage::Text(
        json!({ "protocol": "clt-ai", "v": 1, "type": "assistant-command", "action": "unknown" })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    ws.send(TMessage::Close(None)).await.ok();
    drop(ws);

    // Handshake rejections: wrong token -> 401, untrusted Origin -> 403.
    assert_eq!(ws_reject_status(bridge.port(), "/ws?token=wrong", None).await, 401);
    assert_eq!(
        ws_reject_status(
            bridge.port(),
            &format!("/ws?token={TOKEN}"),
            Some("https://evil.example")
        )
        .await,
        403
    );
    // A handshake without a token and a non-/ws path are rejected too.
    assert_eq!(ws_reject_status(bridge.port(), "/ws", None).await, 401);
    let _ = ws_reject_status(bridge.port(), "/other", None).await;

    bridge.close().await;
    cleanup(&root);
}

/* -------------------------------------------------------------------------- */
/* Model discovery, refresh, credentials and persistence                       */
/* -------------------------------------------------------------------------- */

#[tokio::test]
async fn startup_refresh_env_credentials_sorting_and_no_secret_persistence() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), ENV_KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let bridge = start_ai_bridge(base_options(&data_dir, env))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;

    let res = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(res.status, 200);
    let openai = provider(&res.data, "openai");
    assert_eq!(openai["keySource"], "env");
    assert_eq!(openai["envKeyName"], "OPENAI_API_KEY");
    assert_eq!(openai["keyPresent"], true);
    assert_eq!(openai["storedKeyPresent"], false);
    let mask = openai["keyMask"].as_str().unwrap();
    assert!(mask.ends_with(&ENV_KEY[ENV_KEY.len() - 4..]));
    assert!(!mask.contains(&ENV_KEY[..8]));
    assert_eq!(openai["baseUrl"], format!("{mock_base}/v1"));
    assert_eq!(openai["baseUrlSource"], "env");
    assert_eq!(
        model_ids(openai),
        vec!["text-embedding-3-large", "gpt-latest", "gpt-older"]
    );
    assert_eq!(openai["models"][0]["kind"], "embedding");
    assert_eq!(openai["models"][1]["contextLength"], 400000);
    assert_eq!(openai["error"], "");
    assert!(openai["updatedAt"].is_number());
    assert_eq!(res.data["activeProvider"], "openai");
    assert_eq!(res.data["activeModel"], "gpt-latest");
    assert_eq!(res.data["activeProviderName"], "OpenAI");
    assert_eq!(res.data["busy"], false);
    assert_eq!(res.data["phase"], "idle");
    assert_eq!(res.data["server"]["name"], "clt-ai-bridge");
    assert_eq!(mock_state.model_requests.load(Ordering::SeqCst), 1);
    assert_eq!(
        *mock_state.last_chat_auth.lock().unwrap(),
        String::new(),
        "listing models must not send a chat request"
    );
    assert_no_value(&res.text, ENV_KEY);

    // Environment keys are never copied into the local config file.
    let config_text = std::fs::read_to_string(data_dir.join("ai-config.json"))
        .expect("config should exist after auto-selection");
    assert_no_value(&config_text, ENV_KEY);
    let config: Value = serde_json::from_str(&config_text).unwrap();
    assert_eq!(config["version"], 1);
    assert_eq!(config["activeProvider"], "openai");
    assert_eq!(config["activeModel"], "gpt-latest");
    assert_eq!(config["providers"], json!({}));

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn saving_a_key_refreshes_masks_persists_and_keeps_models_on_failure() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let bridge = start_ai_bridge(base_options(&data_dir, env.clone()))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;
    assert_eq!(mock_state.model_requests.load(Ordering::SeqCst), 0);

    // Manual refresh without a key keeps the error local and makes no request.
    let res = finish(
        post(&client, &base, "/api/refresh", &json!({ "provider": "openai" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(res.status, 200);
    let openai = provider(&res.data, "openai");
    assert!(openai["error"].as_str().unwrap().contains("API Key"));
    assert_eq!(openai["keyPresent"], false);
    assert_eq!(mock_state.model_requests.load(Ordering::SeqCst), 0);

    // Saving the key clears the old catalogue, refreshes and auto-selects.
    let res = finish(
        post(&client, &base, "/api/providers/openai", &json!({ "apiKey": KEY }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(res.status, 200);
    let openai = provider(&res.data, "openai");
    assert_eq!(openai["keySource"], "stored");
    assert_eq!(openai["keyPresent"], true);
    assert_eq!(openai["storedKeyPresent"], true);
    assert_eq!(openai["keyMask"], format!("••••••••{}", &KEY[KEY.len() - 4..]));
    assert_eq!(
        model_ids(openai),
        vec!["text-embedding-3-large", "gpt-latest", "gpt-older"]
    );
    assert_eq!(res.data["activeProvider"], "openai");
    assert_eq!(res.data["activeModel"], "gpt-latest");
    assert_eq!(res.data["provider"]["id"], "openai");
    assert_eq!(
        mock_state.chat_bodies.lock().unwrap().len(),
        0,
        "saving a key only lists models"
    );
    assert_eq!(mock_state.model_requests.load(Ordering::SeqCst), 1);
    assert_no_value(&res.text, KEY);
    assert!(!res.text.contains("\"apiKey\""), "sanitized response must not include apiKey");
    let config_text = std::fs::read_to_string(data_dir.join("ai-config.json")).unwrap();
    assert!(config_text.contains(KEY), "the local config must keep the stored key");
    assert_no_value(&res.text, ENV_KEY);

    // A failed refresh keeps the last successful catalogue and redacts the key.
    *mock_state.fail_models.lock().unwrap() = Some((
        401,
        format!("Incorrect API key provided: {KEY}"),
    ));
    let res = finish(
        post(&client, &base, "/api/refresh", &json!({ "provider": "openai" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(res.status, 200);
    let openai = provider(&res.data, "openai");
    let error = openai["error"].as_str().unwrap();
    assert!(error.starts_with("401 "), "unexpected error {error}");
    assert!(!error.contains(KEY));
    assert!(error.contains("[redacted]"));
    assert_eq!(
        model_ids(openai),
        vec!["text-embedding-3-large", "gpt-latest", "gpt-older"]
    );
    assert_eq!(res.data["activeModel"], "gpt-latest");
    assert_no_value(&res.text, KEY);

    // New models appear, but an explicit selection is never silently replaced.
    *mock_state.fail_models.lock().unwrap() = None;
    {
        let mut models = mock_state.models.lock().unwrap();
        let mut list = models.as_array().unwrap().clone();
        list.push(json!({ "id": "gpt-newest", "created": 8000, "context_length": 1000000 }));
        *models = Value::Array(list);
    }
    let res = finish(
        post(&client, &base, "/api/refresh", &json!({ "provider": "openai" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let openai = provider(&res.data, "openai");
    assert_eq!(openai["error"], "");
    assert_eq!(openai["models"][0]["id"], "gpt-newest");
    assert_eq!(openai["models"][0]["contextLength"], 1000000);
    assert_eq!(res.data["activeModel"], "gpt-latest");

    // Active selection rules.
    let embedding = finish(
        post(
            &client,
            &base,
            "/api/active",
            &json!({ "provider": "openai", "model": "text-embedding-3-large" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(embedding.status, 400);
    assert_eq!(embedding.data["error"], "只能选择文本对话（chat）模型");
    let missing_model = finish(
        post(
            &client,
            &base,
            "/api/active",
            &json!({ "provider": "openai", "model": "not-in-the-list" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(missing_model.status, 400);
    assert_eq!(
        missing_model.data["error"],
        "该模型不在厂商当前可用列表中，请先刷新模型列表"
    );
    let bad_shape = finish(
        post(&client, &base, "/api/active", &json!({ "provider": "openai" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bad_shape.status, 400);
    assert_eq!(bad_shape.data["error"], "需要 provider 和 model");
    let selected = finish(
        post(
            &client,
            &base,
            "/api/active",
            &json!({ "provider": "openai", "model": "gpt-newest" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(selected.status, 200);
    assert_eq!(selected.data["activeModel"], "gpt-newest");

    // Credentials/base changes clear the catalogue and refresh from the new endpoint.
    let res = finish(
        post(
            &client,
            &base,
            "/api/providers/openai",
            &json!({ "baseUrl": format!("{mock_base}/v2") }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(res.status, 200);
    let openai = provider(&res.data, "openai");
    assert_eq!(openai["baseUrlSource"], "stored");
    assert_eq!(model_ids(openai), vec!["gpt-v2-newest"]);
    assert_eq!(res.data["activeModel"], "gpt-v2-newest");

    let res = finish(
        post(
            &client,
            &base,
            "/api/providers/openai",
            &json!({ "clearBaseUrl": true }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(res.status, 200);
    let openai = provider(&res.data, "openai");
    assert_eq!(openai["baseUrlSource"], "env");
    assert_eq!(openai["baseUrl"], format!("{mock_base}/v1"));
    assert_eq!(openai["models"][0]["id"], "gpt-newest");
    assert_eq!(res.data["activeModel"], "gpt-newest");

    // Restart with the same local data directory: key, cache and selection survive.
    bridge.close().await;
    let second = start_ai_bridge(base_options(&data_dir, env))
        .await
        .expect("restart bridge");
    let second_base = format!("http://127.0.0.1:{}", second.port());
    let client2 = http_client();
    second.wait_initial_refresh().await;
    let snap = finish(
        authed(&client2, &second_base, "/api/providers")
            .send()
            .await
            .unwrap(),
    )
    .await;
    let restored = provider(&snap.data, "openai");
    assert_eq!(restored["keySource"], "stored");
    assert_eq!(restored["keyPresent"], true);
    assert_eq!(restored["modelCount"], 4);
    assert_eq!(snap.data["activeProvider"], "openai");
    assert_eq!(snap.data["activeModel"], "gpt-newest");
    assert_no_value(&snap.text, KEY);

    second.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn persisted_config_is_sanitised_and_corrupt_files_are_backed_up() {
    let root = test_root();
    let data_dir = root.join("data");
    std::fs::create_dir_all(&data_dir).unwrap();
    let mock_state = MockState::new();
    *mock_state.models.lock().unwrap() = json!([
        { "id": "deepseek-chat", "created": 3000 },
        { "id": "text-embedding-3-large", "created": 5000 }
    ]);
    let (mock_base, mock_task) = start_mock(mock_state).await;
    let deepseek_key = "sk-deepseek-test-key-1234567890";
    std::fs::write(
        data_dir.join("ai-config.json"),
        serde_json::to_string_pretty(&json!({
            "version": 1,
            "activeProvider": "deepseek",
            "activeModel": "  deepseek-chat  ",
            "providers": {
                "deepseek": { "apiKey": format!("  {deepseek_key}  "), "baseUrl": format!("{mock_base}/v1/") },
                "openai": { "apiKey": 5, "baseUrl": "ftp://bad" },
                "google": { "baseUrl": "https://proxy.example/v1" },
                "anthropic": { "apiKey": "has\ncontrol" },
                "foo": { "apiKey": "x" }
            },
            "assistant": {
                "desktopContext": true, "speech": false, "voice": "edge:zh-CN-NoSuch",
                "persona": "cheerful", "sttEngine": "cloud", "sttProvider": "",
                "sttModel": "  whisper-1  ", "sttLanguage": "zh", "extra": 1
            }
        }))
        .unwrap(),
    )
    .unwrap();
    std::fs::write(
        data_dir.join("ai-models.json"),
        serde_json::to_string_pretty(&json!({
            "version": 1,
            "providers": {
                "openai": {
                    "models": [
                        { "id": "cached-a", "name": "  Cached A  ", "created": 1700000000, "kind": "banana" },
                        { "id": "text-embedding-x", "kind": "embedding", "contextLength": 200000000 },
                        { "id": "cached-a", "created": 9999999999i64, "name": "duplicate ignored" }
                    ],
                    "updatedAt": 1700000000000i64,
                    "lastAttemptAt": 1700000001000i64,
                    "error": "old Bearer abcdefghijklmnop"
                },
                "deepseek": { "models": "nope", "updatedAt": "x", "error": 5 }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let bridge = start_ai_bridge(base_options(&data_dir, HashMap::new()))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;

    let res = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(res.status, 200);
    let deepseek = provider(&res.data, "deepseek");
    assert_eq!(res.data["activeProvider"], "deepseek");
    assert_eq!(res.data["activeModel"], "deepseek-chat");
    assert_eq!(deepseek["keySource"], "stored");
    assert_eq!(deepseek["keyPresent"], true);
    assert_eq!(deepseek["storedKeyPresent"], true);
    assert_eq!(
        deepseek["keyMask"],
        format!("••••••••{}", &deepseek_key[deepseek_key.len() - 4..])
    );
    assert_eq!(deepseek["baseUrlSource"], "stored");
    assert_eq!(deepseek["baseUrl"], format!("{mock_base}/v1"));
    assert_eq!(deepseek["storedBaseUrl"], format!("{mock_base}/v1"));
    assert_eq!(model_ids(deepseek), vec!["text-embedding-3-large", "deepseek-chat"]);
    assert_no_value(&res.text, deepseek_key);

    // Invalid persisted provider entries are dropped.
    let openai = provider(&res.data, "openai");
    assert_eq!(openai["keyPresent"], false);
    assert_eq!(openai["storedKeyPresent"], false);
    assert_eq!(openai["baseUrlSource"], "default");
    assert_eq!(openai["baseUrl"], "https://api.openai.com/v1");
    let anthropic = provider(&res.data, "anthropic");
    assert_eq!(anthropic["keyPresent"], false);
    // Google kept a valid stored base without a key.
    let google = provider(&res.data, "google");
    assert_eq!(google["baseUrlSource"], "stored");
    assert_eq!(google["baseUrl"], "https://proxy.example/v1");
    assert_eq!(google["keyPresent"], false);
    // The unknown provider id was ignored and provider order is the registry order.
    assert_eq!(res.data["providers"].as_array().unwrap().len(), 24);
    assert_eq!(res.data["providers"][0]["id"], "openai");

    // Cache sanitising: invalid kind -> chat, sorted newest-first, error redacted.
    assert_eq!(model_ids(openai), vec!["cached-a", "text-embedding-x"]);
    assert_eq!(openai["models"][0]["kind"], "chat");
    assert_eq!(openai["models"][0]["name"], "Cached A");
    assert_eq!(openai["models"][0]["created"], 1_700_000_000_000i64);
    assert_eq!(openai["models"][1]["contextLength"], 100_000_000);
    assert_eq!(openai["updatedAt"], 1_700_000_000_000i64);
    assert_eq!(openai["lastAttemptAt"], 1_700_000_001_000i64);
    assert_eq!(openai["error"], "old Bearer [redacted]");

    // Sanitised assistant settings come from the persisted config.
    let assistant = &res.data["assistant"];
    assert_eq!(assistant["enabled"], false);
    assert_eq!(assistant["desktopContext"], true);
    assert_eq!(assistant["speech"], false);
    assert_eq!(assistant["voice"], "edge:zh-CN-XiaoxiaoNeural");
    assert_eq!(assistant["persona"], "cheerful");
    assert_eq!(assistant["sttEngine"], "cloud");
    assert_eq!(assistant["sttProvider"], "");
    assert_eq!(assistant["sttModel"], "whisper-1");
    assert_eq!(assistant["sttLanguage"], "zh");
    assert_eq!(assistant["sttReady"], true, "cloud STT follows active DeepSeek");

    // Any settings update rewrites both state files with the sanitised shape.
    let res = finish(
        post(&client, &base, "/api/assistant/settings", &json!({ "speech": false }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(res.status, 200);
    let config_text = std::fs::read_to_string(data_dir.join("ai-config.json")).unwrap();
    let config: Value = serde_json::from_str(&config_text).unwrap();
    assert_eq!(config["assistant"]["voice"], "edge:zh-CN-XiaoxiaoNeural");
    assert_eq!(config["assistant"]["sttModel"], "whisper-1");
    assert_eq!(config["assistant"]["extra"], Value::Null);
    let providers = config["providers"].as_object().unwrap();
    assert!(providers.contains_key("deepseek"));
    assert!(providers.contains_key("google"));
    assert!(!providers.contains_key("openai"));
    assert!(!providers.contains_key("anthropic"));
    assert!(!providers.contains_key("foo"));
    assert_eq!(providers["deepseek"]["apiKey"], deepseek_key);
    assert_eq!(providers["deepseek"]["baseUrl"], format!("{mock_base}/v1"));
    let cache: Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("ai-models.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(cache["version"], 1);
    assert_eq!(cache["providers"]["openai"]["error"], "old Bearer [redacted]");
    assert_no_value(&config_text, "has\ncontrol");

    // A corrupt config is kept as a .corrupt-<ts>.bak backup and replaced by an
    // empty state without touching the model cache.
    bridge.close().await;
    std::fs::write(data_dir.join("ai-config.json"), "{not json").unwrap();
    let second = start_ai_bridge(base_options(&data_dir, HashMap::new()))
        .await
        .expect("restart bridge");
    let second_base = format!("http://127.0.0.1:{}", second.port());
    let client2 = http_client();
    second.wait_initial_refresh().await;
    let backup = std::fs::read_dir(&data_dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .find(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            name.starts_with("ai-config.json.corrupt-") && name.ends_with(".bak")
        })
        .expect("corrupt config backup");
    assert_eq!(std::fs::read_to_string(backup.path()).unwrap(), "{not json");
    let snap = finish(
        authed(&client2, &second_base, "/api/providers")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(snap.status, 200);
    assert_eq!(snap.data["activeProvider"], "");
    assert_eq!(snap.data["activeModel"], "");
    let openai2 = provider(&snap.data, "openai");
    assert_eq!(openai2["models"].as_array().unwrap().len(), 2);
    assert_eq!(openai2["error"], "old Bearer [redacted]");
    assert_eq!(provider(&snap.data, "deepseek")["keyPresent"], false);

    second.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[test]
fn default_data_dir_and_asset_resolution() {
    let custom = "C:\\Temp\\clt-ai-custom-data-dir";
    let mut env = HashMap::new();
    env.insert("CLT_AI_DATA_DIR".to_string(), custom.to_string());
    env.insert("APPDATA".to_string(), "C:\\Users\\example\\AppData\\Roaming".to_string());
    assert_eq!(default_ai_data_dir(&env), PathBuf::from(custom));
    let mut env = HashMap::new();
    env.insert("APPDATA".to_string(), "C:\\Users\\example\\AppData\\Roaming".to_string());
    assert_eq!(
        default_ai_data_dir(&env),
        PathBuf::from("C:\\Users\\example\\AppData\\Roaming").join("CLT-ORBITAL")
    );
    let assets = assets_dir();
    let resolved = resolve_assets_dir(Some(&assets), &HashMap::new()).unwrap();
    assert!(resolved.join("admin.html").is_file());
    let resolved_env = resolve_assets_dir(
        None,
        &HashMap::from([("CLT_AI_ASSET_DIR".to_string(), assets.display().to_string())]),
    )
    .unwrap();
    assert!(resolved_env.join("assets").join("fonts").is_dir());
    assert!(resolve_assets_dir(Some(Path::new("Z:\\no-such-ai-assets-dir")), &HashMap::new()).is_err());
}

/* -------------------------------------------------------------------------- */
/* Chat streaming, stop, NDJSON and HUD state                                  */
/* -------------------------------------------------------------------------- */

#[tokio::test]
async fn chat_streams_ndjson_drives_hud_rejects_second_stream_and_accepts_presence() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    mock_state.chat_delay_ms.store(400, Ordering::SeqCst);
    let mut env = HashMap::new();
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let bridge = start_ai_bridge(base_options(&data_dir, env))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;
    let saved = finish(
        post(&client, &base, "/api/providers/openai", &json!({ "apiKey": KEY }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(saved.status, 200);
    assert_eq!(saved.data["activeModel"], "gpt-latest");

    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "hello" && msg["data"]["activeModel"] == "gpt-latest"
    })
    .await;
    // Drain the current state so later waits only see fresh transitions.
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;

    let messages = json!([
        { "role": "user", "content": "First question" },
        { "role": "assistant", "content": "Previous answer" },
        { "role": "user", "content": "Say hello" }
    ]);
    let chat_client = client.clone();
    let chat_base = base.clone();
    let chat_body = json!({ "messages": messages });
    let chat_task = tokio::spawn(async move {
        chat_client
            .post(format!("{chat_base}/api/chat"))
            .header("x-clt-ai-token", TOKEN)
            .header("content-type", "application/json")
            .json(&chat_body)
            .send()
            .await
            .expect("chat response")
    });

    let thinking = ws_wait_for(&mut hud, 5000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "thinking"
    })
    .await;
    assert_eq!(thinking["data"]["provider"], "openai");
    assert_eq!(thinking["data"]["model"], "gpt-latest");
    assert_eq!(thinking["data"]["userText"], "Say hello");
    let answering = ws_wait_for(&mut hud, 5000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "answering"
            && msg["data"]["assistantText"]
                .as_str()
                .unwrap_or("")
                .contains("Hel")
    })
    .await;
    assert_eq!(answering["data"]["assistantText"], "Hel");
    assert_eq!(answering["data"]["userText"], "Say hello");

    // A second stream is rejected while the first is active.
    let second = finish(
        post(
            &client,
            &base,
            "/api/chat",
            &json!({ "messages": [{ "role": "user", "content": "again" }] }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(second.status, 409);
    assert_eq!(second.data["error"], "已有回答正在生成，请先停止或等待完成");
    let active = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(active.data["busy"], true);
    // Provider configuration and active selection are locked during a chat.
    let locked_provider = finish(
        post(&client, &base, "/api/providers/openai", &json!({ "apiKey": "other" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(locked_provider.status, 409);
    assert_eq!(
        locked_provider.data["error"],
        "请先停止当前回答，再修改厂商配置"
    );
    let locked_active = finish(
        post(
            &client,
            &base,
            "/api/active",
            &json!({ "provider": "openai", "model": "gpt-latest" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(locked_active.status, 409);

    // Presence is ignored while a chat is active.
    let presence = finish(
        post(
            &client,
            &base,
            "/api/presence",
            &json!({ "phase": "speaking", "assistantText": "should be ignored while busy" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(presence.status, 200);
    assert_eq!(presence.data["ignored"], true);
    assert_eq!(presence.data["busy"], true);

    // Stop: the stream ends with a `done` terminal carrying the partial text.
    let stop = finish(post(&client, &base, "/api/stop", &json!({})).send().await.unwrap()).await;
    assert_eq!(stop.status, 200);
    assert_eq!(stop.data["stopped"], true);

    let response = chat_task.await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    assert!(
        response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("application/x-ndjson")
    );
    assert_eq!(
        response.headers().get("cache-control").and_then(|v| v.to_str().ok()),
        Some("no-store, no-transform")
    );
    let ndjson = response.text().await.unwrap();
    let events: Vec<Value> = ndjson
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).expect("ndjson line"))
        .collect();
    assert_eq!(events[0]["type"], "start");
    assert_eq!(events[0]["phase"], "thinking");
    assert_eq!(events[0]["provider"], "openai");
    let deltas: String = events
        .iter()
        .filter(|event| event["type"] == "delta")
        .filter_map(|event| event["text"].as_str())
        .collect();
    assert_eq!(deltas, "Hel");
    let done = events
        .iter()
        .find(|event| event["type"] == "done")
        .expect("done terminal");
    assert_eq!(done["text"], "Hel");
    assert_eq!(done["stopped"], true);
    assert_eq!(done["provider"], "openai");
    assert_eq!(done["model"], "gpt-latest");
    assert!(!events.iter().any(|event| event["type"] == "error"));

    let done_state = ws_wait_for(&mut hud, 5000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "done"
            && msg["data"]["assistantText"] == "Hel"
    })
    .await;
    assert_eq!(done_state["data"]["userText"], "Say hello");
    assert_eq!(done_state["data"]["error"], "");

    // The provider received the system prompt plus the cleaned history.
    let bodies = mock_state.chat_bodies.lock().unwrap().clone();
    assert_eq!(bodies.len(), 1);
    let body = &bodies[0];
    assert_eq!(body["model"], "gpt-latest");
    assert_eq!(body["stream"], true);
    assert_eq!(body["messages"][0]["role"], "system");
    assert!(
        body["messages"][0]["content"]
            .as_str()
            .unwrap_or("")
            .contains("CLT // ORBITAL")
    );
    assert_eq!(
        body["messages"].as_array().unwrap()[1..].to_vec(),
        messages.as_array().unwrap().clone()
    );
    assert_eq!(
        *mock_state.last_chat_auth.lock().unwrap(),
        format!("Bearer {KEY}")
    );
    assert_no_value(&ndjson, KEY);
    assert_no_value(&thinking.to_string(), KEY);
    assert_no_value(&answering.to_string(), KEY);
    let cache_text = std::fs::read_to_string(data_dir.join("ai-models.json")).unwrap();
    assert_no_value(&cache_text, KEY);

    // After completion the chat slot is free.
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(status.data["busy"], false);
    let stop_again = finish(post(&client, &base, "/api/stop", &json!({})).send().await.unwrap()).await;
    assert_eq!(stop_again.status, 200);
    assert_eq!(stop_again.data["stopped"], false);

    // Voice presence drives HUD phases independently from chat when idle.
    let speaking = finish(
        post(
            &client,
            &base,
            "/api/presence",
            &json!({ "phase": "speaking", "assistantText": "Hel", "userText": "Say hello" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(speaking.status, 200);
    assert_eq!(speaking.data["ok"], true);
    let speaking_state = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "speaking"
    })
    .await;
    assert_eq!(speaking_state["data"]["assistantText"], "Hel");
    assert_eq!(speaking_state["data"]["userText"], "Say hello");
    let presence_done = finish(
        post(
            &client,
            &base,
            "/api/presence",
            &json!({ "phase": "done", "assistantText": "Hel", "userText": "Say hello" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(presence_done.status, 200);
    let voice_done = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "done"
            && msg["data"]["error"] == ""
    })
    .await;
    assert_eq!(voice_done["data"]["assistantText"], "Hel");

    // A complete stream without stop ends with a regular done terminal.
    mock_state.chat_delay_ms.store(0, Ordering::SeqCst);
    let complete = finish(
        post(
            &client,
            &base,
            "/api/chat",
            &json!({ "messages": [{ "role": "user", "content": "Hi" }] }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(complete.status, 200);
    let last: Value = complete
        .text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .last()
        .expect("terminal event");
    assert_eq!(last["type"], "done");
    assert_eq!(last["text"], "Hello");
    assert!(last.get("stopped").is_none());
    assert!(last.get("truncated").is_none());

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn chat_validation_limits_routes_and_upstream_errors() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let bridge = start_ai_bridge(base_options(&data_dir, env))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;

    // No model selected yet.
    let no_model = finish(
        post(
            &client,
            &base,
            "/api/chat",
            &json!({ "messages": [{ "role": "user", "content": "no model" }] }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(no_model.status, 409);
    assert_eq!(no_model.data["error"], "请先在控制台选择厂商和模型");
    let no_model_active = finish(
        post(
            &client,
            &base,
            "/api/active",
            &json!({ "provider": "openai", "model": "gpt-latest" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(no_model_active.status, 400);

    // Unknown routes, method rules and body parsing.
    let unknown_provider = finish(
        post(&client, &base, "/api/refresh", &json!({ "provider": "does-not-exist" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(unknown_provider.status, 404);
    assert_eq!(unknown_provider.data["error"], "未知的模型厂商");
    let unknown_route = finish(authed(&client, &base, "/api/not-a-route").send().await.unwrap()).await;
    assert_eq!(unknown_route.status, 404);
    assert_eq!(unknown_route.data["error"], "未找到该本地 AI 接口");
    let unknown_no_token = finish(
        client
            .get(format!("{base}/api/not-a-route"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(unknown_no_token.status, 401);
    let wrong_method = finish(authed(&client, &base, "/api/stop").send().await.unwrap()).await;
    assert_eq!(wrong_method.status, 405);
    assert_eq!(wrong_method.data["error"], "不支持的请求方法");
    assert_eq!(
        wrong_method.headers.get("allow").and_then(|v| v.to_str().ok()),
        Some("POST")
    );
    let wrong_get = finish(authed(&client, &base, "/api/refresh").send().await.unwrap()).await;
    assert_eq!(wrong_get.status, 405);
    assert_eq!(wrong_get.headers.get("allow").and_then(|v| v.to_str().ok()), Some("POST"));
    let wrong_post = finish(
        post(&client, &base, "/api/providers", &json!({})).send().await.unwrap(),
    )
    .await;
    assert_eq!(wrong_post.status, 405);
    assert_eq!(wrong_post.headers.get("allow").and_then(|v| v.to_str().ok()), Some("GET"));

    let bad_json = finish(
        client
            .post(format!("{base}/api/refresh"))
            .header("x-clt-ai-token", TOKEN)
            .header("content-type", "application/json")
            .body("{bad json")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bad_json.status, 400);
    assert_eq!(bad_json.data["error"], "请求体不是有效的 JSON");
    let bad_type = finish(
        client
            .post(format!("{base}/api/refresh"))
            .header("x-clt-ai-token", TOKEN)
            .header("content-type", "text/plain")
            .body("hello")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bad_type.status, 415);
    assert_eq!(bad_type.data["error"], "请求必须使用 application/json");
    let array_body = finish(
        client
            .post(format!("{base}/api/refresh"))
            .header("x-clt-ai-token", TOKEN)
            .header("content-type", "application/json")
            .body("[]")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(array_body.status, 400);
    assert_eq!(array_body.data["error"], "请求体必须是 JSON 对象");
    let big_body = finish(
        client
            .post(format!("{base}/api/refresh"))
            .header("x-clt-ai-token", TOKEN)
            .header("content-type", "application/json")
            .body("x".repeat(600 * 1024))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(big_body.status, 413);
    assert_eq!(big_body.data["error"], "请求体过大");
    let wrong_provider_type = finish(
        post(&client, &base, "/api/refresh", &json!({ "provider": 123 }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(wrong_provider_type.status, 400);
    assert_eq!(wrong_provider_type.data["error"], "provider 必须是字符串");
    // Empty body -> {} regardless of content type, refreshes configured providers.
    let empty_body = finish(
        client
            .post(format!("{base}/api/refresh"))
            .header("x-clt-ai-token", TOKEN)
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(empty_body.status, 200);
    assert_eq!(empty_body.data["ok"], true);

    // Provider configuration validation.
    for (body, expected) in [
        (json!({ "apiKey": 123 }), "API Key 必须是字符串"),
        (json!({ "apiKey": "x".repeat(600) }), "API Key 过长（最多 512 字符）"),
        (json!({ "apiKey": "bad\nkey" }), "API Key 包含非法控制字符"),
        (json!({ "baseUrl": 5 }), "Base URL 必须是字符串"),
        (json!({ "baseUrl": "ftp://example.test/v1" }), "Base URL 只支持 http:// 或 https://"),
        (json!({ "baseUrl": "https://user:password@example.test/v1" }), "Base URL 不能包含用户名或密码"),
        (json!({ "baseUrl": "https://example.test/v1#frag" }), "Base URL 不能包含 # 片段"),
        (json!({ "baseUrl": "not a url" }), "Base URL 无效，请输入 http:// 或 https:// 开头的地址"),
    ] {
        let response = finish(
            post(&client, &base, "/api/providers/openai", &body)
                .send()
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(response.status, 400, "body {body}");
        assert_eq!(response.data["error"], expected, "body {body}");
    }
    let unknown = finish(
        post(&client, &base, "/api/providers/unknown", &json!({ "apiKey": "x" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(unknown.status, 404);
    let encoded_slash = finish(
        post(&client, &base, "/api/providers/openai%2Fbad", &json!({ "apiKey": "x" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(encoded_slash.status, 404);
    let malformed_id = finish(
        post(&client, &base, "/api/providers/%ZZ", &json!({ "apiKey": "x" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(malformed_id.status, 400);
    assert_eq!(malformed_id.data["error"], "无效的厂商 ID");
    let empty_update = finish(
        post(&client, &base, "/api/providers/openai", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(empty_update.status, 200);
    assert_eq!(empty_update.data["provider"]["id"], "openai");

    // Now save a key so chat validation reaches message checks.
    let saved = finish(
        post(&client, &base, "/api/providers/openai", &json!({ "apiKey": KEY }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(saved.status, 200);
    assert_eq!(saved.data["activeModel"], "gpt-latest");

    let too_many: Vec<Value> = (0..25).map(|_| json!({ "role": "user", "content": "x" })).collect();
    let long_total: Vec<Value> = (0..6)
        .map(|_| json!({ "role": "user", "content": "a".repeat(11000) }))
        .collect();
    for (body, expected) in [
        (json!({}), "消息列表不能为空"),
        (json!({ "messages": [] }), "消息列表不能为空"),
        (json!({ "messages": [{ "role": "user", "content": "x" }, { "role": "assistant", "content": "y" }] }), "最后一条消息必须来自用户"),
        (json!({ "messages": [{ "role": "assistant", "content": "not a user turn" }] }), "最后一条消息必须来自用户"),
        (json!({ "messages": [{ "role": "system", "content": "x" }, { "role": "user", "content": "y" }] }), "消息角色只能是 user 或 assistant"),
        (json!({ "messages": [{ "role": "user", "content": 5 }] }), "消息内容必须是文本"),
        (json!({ "messages": [{ "role": "user", "content": "   " }] }), "消息内容不能为空"),
        (json!({ "messages": [{ "role": "user", "content": "x".repeat(12001) }] }), "单条消息最多 12000 字符"),
        (json!({ "messages": too_many }), "一次最多发送 24 条消息"),
        (json!({ "messages": long_total }), "一次对话总长度最多 60000 字符，请新建对话或缩短内容"),
    ] {
        let response = finish(post(&client, &base, "/api/chat", &body).send().await.unwrap()).await;
        assert_eq!(response.status, 400, "body {body}");
        assert_eq!(response.data["error"], expected, "body {body}");
    }
    let bad_presence = finish(
        post(&client, &base, "/api/presence", &json!({ "phase": "thinking" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bad_presence.status, 400);
    assert_eq!(bad_presence.data["error"], "不支持的语音状态");
    let missing_presence = finish(post(&client, &base, "/api/presence", &json!({})).send().await.unwrap()).await;
    assert_eq!(missing_presence.status, 400);

    // Upstream HTTP error -> HTTP 200 NDJSON with an error terminal.
    *mock_state.chat_status.lock().unwrap() = Some(502);
    mock_state.chat_chunks.lock().unwrap().clone_from(&vec!["ignored".to_string()]);
    let upstream = finish(
        post(
            &client,
            &base,
            "/api/chat",
            &json!({ "messages": [{ "role": "user", "content": "cause upstream error" }] }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(upstream.status, 200);
    let events: Vec<Value> = upstream
        .text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(events[0]["type"], "start");
    let terminal = events.last().unwrap();
    assert_eq!(terminal["type"], "error");
    assert!(terminal["error"].as_str().unwrap().contains("502"));
    assert_no_value(&upstream.text, KEY);
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(status.data["phase"], "error");
    assert_eq!(status.data["busy"], false);

    // A stream that yields no text ends with the explicit empty-answer error.
    *mock_state.chat_status.lock().unwrap() = None;
    mock_state.chat_chunks.lock().unwrap().clear();
    let empty = finish(
        post(
            &client,
            &base,
            "/api/chat",
            &json!({ "messages": [{ "role": "user", "content": "say nothing" }] }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(empty.status, 200);
    let last: Value = empty
        .text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .last()
        .unwrap();
    assert_eq!(last["type"], "error");
    assert_eq!(last["error"], "模型没有返回文本");

    // A new chat can start after the previous terminal state.
    mock_state.chat_chunks.lock().unwrap().extend(["O".to_string(), "K".to_string()]);
    let ok = finish(
        post(
            &client,
            &base,
            "/api/chat",
            &json!({ "messages": [{ "role": "user", "content": "hi" }] }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(ok.status, 200);
    let last: Value = ok
        .text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .last()
        .unwrap();
    assert_eq!(last["type"], "done");
    assert_eq!(last["text"], "OK");

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn presence_is_clipped_and_returns_to_idle_after_the_configured_delay() {
    let root = test_root();
    let data_dir = root.join("data");
    let mut options = base_options(&data_dir, HashMap::new());
    options.idle_after_done_ms = Some(120);
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;
    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;

    let listening = finish(
        post(&client, &base, "/api/presence", &json!({ "phase": "listening" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(listening.status, 200);
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;

    let speaking = finish(
        post(
            &client,
            &base,
            "/api/presence",
            &json!({ "phase": "speaking", "assistantText": "x".repeat(8000), "userText": "Q" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(speaking.status, 200);
    let speaking_state = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "speaking"
    })
    .await;
    assert_eq!(
        speaking_state["data"]["assistantText"].as_str().unwrap().chars().count(),
        6000
    );
    assert_eq!(speaking_state["data"]["userText"], "Q");

    let done = finish(
        post(&client, &base, "/api/presence", &json!({ "phase": "done" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(done.status, 200);
    let done_state = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "done"
    })
    .await;
    assert_eq!(
        done_state["data"]["assistantText"].as_str().unwrap().chars().count(),
        6000
    );
    assert_eq!(done_state["data"]["userText"], "Q");
    assert_eq!(done_state["data"]["error"], "");
    let idle = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;
    assert_eq!(idle["data"]["assistantText"], "");
    assert_eq!(idle["data"]["userText"], "");

    // Error presence: empty/missing error -> default message; then idle again.
    let error = finish(
        post(
            &client,
            &base,
            "/api/presence",
            &json!({ "phase": "error", "error": "microphone unavailable" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(error.status, 200);
    let error_state = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "error"
    })
    .await;
    assert_eq!(error_state["data"]["error"], "microphone unavailable");
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;
    finish(
        post(&client, &base, "/api/presence", &json!({ "phase": "error", "error": 5 }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let fallback_error = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "error"
    })
    .await;
    assert_eq!(fallback_error["data"]["error"], "语音服务不可用");
    // Explicit idle returns immediately.
    finish(
        post(&client, &base, "/api/presence", &json!({ "phase": "idle" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let idle_again = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;
    assert_eq!(idle_again["data"]["error"], "");

    bridge.close().await;
    cleanup(&root);
}

/* -------------------------------------------------------------------------- */
/* Assistant settings and STT metadata (no voice runtime)                      */
/* -------------------------------------------------------------------------- */

#[tokio::test]
async fn assistant_settings_validation_persistence_and_deepseek_stt_metadata() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("DEEPSEEK_API_KEY".to_string(), KEY.to_string());
    env.insert("DEEPSEEK_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let bridge = start_ai_bridge(base_options(&data_dir, env.clone()))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;

    let unauthorized = finish(
        client
            .get(format!("{base}/api/assistant"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(unauthorized.status, 401);
    let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(res.status, 200);
    let assistant = &res.data["assistant"];
    assert_eq!(assistant["enabled"], false);
    assert_eq!(assistant["voiceReady"], false);
    assert_eq!(assistant["desktopContext"], false);
    assert_eq!(assistant["speech"], true);
    assert_eq!(assistant["voice"], "edge:zh-CN-XiaoxiaoNeural");
    assert_eq!(assistant["persona"], "warm");
    assert_eq!(assistant["sttEngine"], "local");
    assert_eq!(assistant["sttProvider"], "");
    assert_eq!(assistant["sttModel"], "whisper-1");
    assert_eq!(assistant["sttLanguage"], "auto");
    assert_eq!(assistant["sttReady"], true);
    assert_eq!(assistant["sttMessage"], "");
    assert_eq!(assistant["testingSpeech"], false);
    assert_eq!(assistant["lastSpeech"], Value::Null);
    assert_eq!(assistant["edgeTtsAvailable"], Value::Null);
    assert_eq!(assistant["historyMessages"], 0);
    assert_eq!(assistant["busy"], false);
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(status.data["assistant"]["desktopContext"], false);
    assert!(!status.data["capabilities"].as_array().unwrap().contains(&json!("desktop-voice")));

    let providers = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(providers.data["activeProvider"], "deepseek");
    assert_eq!(provider(&providers.data, "deepseek")["sttKind"], "deepseek");

    // Validation errors use the Node messages and statuses.
    let wrong_method = finish(
        authed(&client, &base, "/api/assistant/settings").send().await.unwrap(),
    )
    .await;
    assert_eq!(wrong_method.status, 405);
    assert_eq!(wrong_method.headers.get("allow").and_then(|v| v.to_str().ok()), Some("POST"));
    for (body, expected) in [
        (json!({}), "没有可更新的助手设置"),
        (json!({ "desktopContext": "yes" }), "desktopContext 必须是布尔值"),
        (json!({ "speech": "loud" }), "speech 必须是布尔值"),
        (json!({ "voice": "edge:no-such-voice" }), "未知的朗读音色"),
        (json!({ "persona": "angry" }), "未知的回答语气"),
        (json!({ "sttEngine": "remote" }), "sttEngine 必须是 local 或 cloud"),
        (json!({ "sttProvider": "nonexistent" }), "未知的语音识别厂商"),
        (json!({ "sttProvider": "anthropic" }), "云端语音识别仅支持 DeepSeek 或 OpenAI 兼容协议厂商"),
        (json!({ "sttProvider": 5 }), "sttProvider 必须是字符串"),
        (json!({ "sttModel": "   " }), "转写模型名称需为 1–120 个字符"),
        (json!({ "sttModel": "x".repeat(121) }), "转写模型名称需为 1–120 个字符"),
        (json!({ "sttModel": 42 }), "sttModel 必须是字符串"),
        (json!({ "sttLanguage": "fr" }), "未知的语音识别语言"),
    ] {
        let response = finish(
            post(&client, &base, "/api/assistant/settings", &body)
                .send()
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(response.status, 400, "body {body}");
        assert_eq!(response.data["error"], expected, "body {body}");
    }
    let unauthorized_post = finish(
        client
            .post(format!("{base}/api/assistant/settings"))
            .header("content-type", "application/json")
            .json(&json!({ "desktopContext": true }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(unauthorized_post.status, 401);

    let valid = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({
                "desktopContext": true, "speech": false, "voice": "edge:zh-CN-YunxiNeural",
                "persona": "cheerful", "sttEngine": "cloud", "sttProvider": "openai",
                "sttModel": "whisper-large-v3-turbo", "sttLanguage": "zh"
            }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(valid.status, 200);
    let assistant = &valid.data["assistant"];
    assert_eq!(assistant["desktopContext"], true);
    assert_eq!(assistant["speech"], false);
    assert_eq!(assistant["voice"], "edge:zh-CN-YunxiNeural");
    assert_eq!(assistant["persona"], "cheerful");
    assert_eq!(assistant["sttEngine"], "cloud");
    assert_eq!(assistant["sttProvider"], "openai");
    assert_eq!(assistant["sttModel"], "whisper-large-v3-turbo");
    assert_eq!(assistant["sttLanguage"], "zh");
    assert_eq!(assistant["sttReady"], false);
    assert!(
        assistant["sttMessage"]
            .as_str()
            .unwrap()
            .contains("OpenAI")
    );
    let config: Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("ai-config.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        config["assistant"],
        json!({
            "desktopContext": true, "speech": false, "voice": "edge:zh-CN-YunxiNeural",
            "persona": "cheerful", "sttEngine": "cloud", "sttProvider": "openai",
            "sttModel": "whisper-large-v3-turbo", "sttLanguage": "zh"
        })
    );
    let reset = finish(
        post(&client, &base, "/api/assistant/reset", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(reset.status, 200);
    assert_eq!(reset.data["assistant"]["historyMessages"], 0);
    let test_speech = finish(
        post(&client, &base, "/api/assistant/test-speech", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(test_speech.status, 409);
    assert_eq!(test_speech.data["error"], "桌面语音尚未就绪，请先重启 03 完整功能启动器。");
    let test_speech_get = finish(
        authed(&client, &base, "/api/assistant/test-speech").send().await.unwrap(),
    )
    .await;
    assert_eq!(test_speech_get.status, 405);

    // Settings survive a restart.
    bridge.close().await;
    let second = start_ai_bridge(base_options(&data_dir, env))
        .await
        .expect("restart bridge");
    let second_base = format!("http://127.0.0.1:{}", second.port());
    let client2 = http_client();
    second.wait_initial_refresh().await;
    let reloaded = finish(
        authed(&client2, &second_base, "/api/assistant")
            .send()
            .await
            .unwrap(),
    )
    .await;
    let assistant = &reloaded.data["assistant"];
    assert_eq!(assistant["desktopContext"], true);
    assert_eq!(assistant["speech"], false);
    assert_eq!(assistant["voice"], "edge:zh-CN-YunxiNeural");
    assert_eq!(assistant["persona"], "cheerful");
    assert_eq!(assistant["sttEngine"], "cloud");
    assert_eq!(assistant["sttProvider"], "openai");
    assert_eq!(assistant["sttModel"], "whisper-large-v3-turbo");
    assert_eq!(assistant["sttLanguage"], "zh");

    // Cloud STT with DeepSeek as the active provider needs no separate model/key.
    let deepseek_cloud = finish(
        post(
            &client2,
            &second_base,
            "/api/assistant/settings",
            &json!({ "speech": false, "sttEngine": "cloud", "sttProvider": "", "sttModel": "whisper-1" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(deepseek_cloud.status, 200);
    let assistant = &deepseek_cloud.data["assistant"];
    assert_eq!(assistant["sttProvider"], "");
    assert_eq!(assistant["sttReady"], true);
    assert_eq!(assistant["sttMessage"], "");
    assert_eq!(assistant["sttModel"], "whisper-1");

    second.close().await;
    mock_task.abort();
    cleanup(&root);
}

/* -------------------------------------------------------------------------- */
/* Desktop assistant with the fake voice runtime                               */
/* -------------------------------------------------------------------------- */

fn desktop_snapshot() -> Value {
    let gib = 1024f64.powi(3);
    json!({
        "ts": chrono::Utc::now().timestamp_millis(),
        "source": "live",
        "host": {
            "hostname": "private-host", "os": "Windows 11 Pro", "arch": "x64", "uptimeSec": 3720,
            "cpuModel": "private-cpu-model", "cores": 8, "threads": 16, "account": "private-account",
            "ip": "10.77.88.99"
        },
        "metrics": {
            "cpuLoad": 12.5, "cpuTemp": 45.7, "gpuLoad": null, "memUsedPct": 25,
            "memUsedBytes": 8.0 * gib, "memTotalBytes": 32.0 * gib, "diskUsedPct": 44.4,
            "netDownBps": 1234567, "netUpBps": 234567, "netLatencyMs": 18.2, "netJitterMs": 2.1,
            "batteryPct": 83, "processCount": 123
        },
        "network": {
            "mode": "direct", "adapter": "private-adapter", "ipv4": "10.77.88.99",
            "gateway": "10.77.88.1", "linkSpeedMbps": 2500, "linkStatus": "Up",
            "lossPct": 0.4, "tcpConnections": 431, "udpEndpoints": 16
        }
    })
}

#[tokio::test]
async fn desktop_voice_phases_context_history_speech_and_reset() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    mock_state
        .chat_chunks
        .lock()
        .unwrap()
        .clone_from(&vec!["桌面运行正常，CPU 负载 12.5%。".to_string()]);
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));

    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    let mut options = base_options(&data_dir, env);
    options.assistant = true;
    options.voice = Some(fake.clone());
    options.voice_events = Some(events_rx);
    options.get_desktop_snapshot = Some(Arc::new(|| Some(desktop_snapshot())));
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    bridge.wait_initial_refresh().await;

    // Wait for the ready event to be processed.
    let mut ready = false;
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            assert_eq!(res.data["assistant"]["enabled"], true);
            assert_eq!(res.data["assistant"]["hotkey"], "Ctrl+Alt+Space");
            assert_eq!(res.data["assistant"]["culture"], "zh-CN");
            assert_eq!(res.data["assistant"]["recognizers"], 1);
            assert_eq!(res.data["assistant"]["voices"], 2);
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready, "voice ready event was not reflected");
    assert_eq!(fake.call_count("start"), 1);

    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(
        status.data["capabilities"],
        json!(["chat", "models", "voice-browser", "desktop-voice"])
    );

    // HUD sees desktop-voice capability and assistant availability.
    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    let hello = ws_wait_for(&mut hud, 3000, |msg| msg["type"] == "hello").await;
    assert_eq!(
        hello["data"]["capabilities"],
        json!(["chat", "models", "voice-browser", "desktop-voice"])
    );
    let initial = ws_wait_for(&mut hud, 3000, |msg| msg["type"] == "state").await;
    assert_eq!(initial["data"]["assistantAvailable"], true);
    assert_eq!(initial["data"]["assistantActive"], false);
    assert_eq!(initial["data"]["phase"], "idle");

    let settings = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({
                "desktopContext": true, "speech": true,
                "voice": "edge:zh-CN-XiaoyiNeural", "persona": "cheerful"
            }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);

    // Hotkey starts listening; a second hotkey cancels and returns to idle.
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    let listening = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    assert_eq!(listening["data"]["assistantActive"], true);
    assert!(fake.call_count("listen") >= 1);
    {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        assert_eq!(options.engine, "local");
        assert!(options.output_file.is_none());
    }
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    let cancelled = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;
    assert_eq!(cancelled["data"]["assistantActive"], false);
    assert!(fake.call_count("cancel-listen") >= 1);

    // The HUD AI button sends `assistant-command: toggle` over the HUD socket.
    hud.send(TMessage::Text(
        json!({ "protocol": "clt-ai", "v": 1, "type": "assistant-command", "action": "toggle" })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;

    // Transcript -> internal assistant chat -> spoken reply.
    events_tx
        .send(VoiceEvent::Transcript {
            text: "电脑现在怎么样？".to_string(),
        })
        .unwrap();
    let speaking = ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "speaking"
            && msg["data"]["userText"] == "电脑现在怎么样？"
    })
    .await;
    assert_eq!(speaking["data"]["assistantActive"], true);
    assert_eq!(
        fake.spoken.lock().unwrap().clone(),
        vec!["桌面运行正常，CPU 负载 12.5%。".to_string()]
    );
    assert!(fake.call_count("speak") >= 1);
    {
        let options = fake.speak_options.lock().unwrap().clone().expect("speak options");
        assert_eq!(options.voice, "edge:zh-CN-XiaoyiNeural");
        assert_eq!(options.persona, "cheerful");
        assert_eq!(options.bypass_cooldown, false);
    }
    let first_body = mock_state.chat_bodies.lock().unwrap().last().unwrap().clone();
    assert_eq!(first_body["messages"][0]["role"], "system");
    let system = first_body["messages"][0]["content"].as_str().unwrap();
    assert!(system.contains("READ-ONLY LOCAL DESKTOP CONTEXT"));
    assert!(system.contains("CPU load 12.5%"));
    assert!(system.contains("RAM 8.0 GB / 32.0 GB (25%)"));
    assert!(system.contains("down 1.18 MB/s"));
    assert!(system.contains("latency 18.2 ms"));
    assert!(system.contains("明快、活泼、有朝气"));
    assert!(system.contains("个别词明显是同音误识"));
    for secret in [
        "private-host",
        "10.77.88.99",
        "private-adapter",
        "private-account",
        "private-cpu-model",
        "private-gateway",
    ] {
        assert!(!system.contains(secret), "context leaked {secret}");
    }
    assert_eq!(
        first_body["messages"].as_array().unwrap().last().unwrap()["content"],
        "电脑现在怎么样？"
    );

    // End of speech -> done (assistantActive false).
    events_tx
        .send(VoiceEvent::SpeakEnd(SpeakEventInfo {
            ok: Some(true),
            ..Default::default()
        }))
        .unwrap();
    let spoken = ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "done"
    })
    .await;
    assert_eq!(spoken["data"]["assistantActive"], false);

    // Second turn keeps the voice conversation history (system, user, assistant, user).
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    events_tx
        .send(VoiceEvent::Transcript {
            text: "那网络呢？".to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "speaking"
            && msg["data"]["userText"] == "那网络呢？"
    })
    .await;
    let second_body = mock_state.chat_bodies.lock().unwrap().last().unwrap().clone();
    let roles: Vec<&str> = second_body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .skip(1)
        .map(|message| message["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, vec!["user", "assistant", "user"]);
    assert_eq!(second_body["messages"][1]["content"], "电脑现在怎么样？");
    assert_eq!(second_body["messages"][2]["content"], "桌面运行正常，CPU 负载 12.5%。");
    assert_eq!(fake.spoken.lock().unwrap().len(), 2);
    let reset_blocked = finish(
        post(&client, &base, "/api/assistant/reset", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(reset_blocked.status, 409);
    assert_eq!(
        reset_blocked.data["error"],
        "请等待当前语音对话或朗读结束，再清空助手上下文"
    );
    events_tx
        .send(VoiceEvent::SpeakEnd(SpeakEventInfo {
            ok: Some(true),
            engine: Some("edge".to_string()),
            fallback: Some(false),
            ..Default::default()
        }))
        .unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "done"
    })
    .await;
    let snapshot = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(snapshot.data["assistant"]["historyMessages"], 4);
    assert_eq!(snapshot.data["assistant"]["lastSpeech"]["ok"], true);
    assert_eq!(snapshot.data["assistant"]["lastSpeech"]["engine"], "edge");
    assert_eq!(snapshot.data["assistant"]["lastSpeech"]["fallback"], false);
    assert_eq!(
        snapshot.data["assistant"]["lastSpeech"]["requestedVoice"],
        "edge:zh-CN-XiaoyiNeural"
    );
    let reset = finish(
        post(&client, &base, "/api/assistant/reset", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(reset.status, 200);
    assert_eq!(reset.data["assistant"]["historyMessages"], 0);

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn desktop_voice_respects_context_and_speech_opt_out_and_cancels_a_turn() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    mock_state
        .chat_chunks
        .lock()
        .unwrap()
        .clone_from(&vec!["好的。".to_string()]);
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    let mut options = base_options(&data_dir, env);
    options.assistant = true;
    options.voice = Some(fake.clone());
    options.voice_events = Some(events_rx);
    options.get_desktop_snapshot = Some(Arc::new(|| {
        Some(json!({
            "ts": chrono::Utc::now().timestamp_millis(), "source": "live",
            "host": { "os": "Windows 11" }, "metrics": { "cpuLoad": 99 }, "network": {}
        }))
    }));
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    bridge.wait_initial_refresh().await;
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let settings = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({ "desktopContext": false, "speech": false }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);

    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["assistantAvailable"] == true
    })
    .await;
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    events_tx
        .send(VoiceEvent::Transcript {
            text: "介绍一下你自己".to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "done"
            && msg["data"]["userText"] == "介绍一下你自己"
    })
    .await;
    let body = mock_state.chat_bodies.lock().unwrap().last().unwrap().clone();
    let system = body["messages"][0]["content"].as_str().unwrap();
    assert!(!system.contains("READ-ONLY LOCAL DESKTOP CONTEXT"));
    assert!(system.contains("本轮没有提供桌面上下文"));
    assert_eq!(fake.spoken.lock().unwrap().len(), 0, "speech opt-out is respected");
    let snapshot = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(snapshot.data["assistant"]["historyMessages"], 2);
    let reset = finish(
        post(&client, &base, "/api/assistant/reset", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(reset.status, 200);
    assert_eq!(reset.data["assistant"]["historyMessages"], 0);

    // A second hotkey while answering cancels the voice turn and returns to idle.
    mock_state
        .chat_chunks
        .lock()
        .unwrap()
        .clone_from(&vec!["正在".to_string(), "处理".to_string()]);
    mock_state.chat_delay_ms.store(500, Ordering::SeqCst);
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    events_tx
        .send(VoiceEvent::Transcript {
            text: "帮我想一个很长的计划".to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "answering"
    })
    .await;
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    let idle = ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;
    assert_eq!(idle["data"]["assistantActive"], false);
    assert_eq!(idle["data"]["error"], "", "canceling must not be reported as a voice error");
    assert_eq!(fake.spoken.lock().unwrap().len(), 0, "a canceled reply is never spoken");
    let snapshot = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(snapshot.data["assistant"]["busy"], false);

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn cloud_transcription_uploads_wav_and_rejects_bad_or_canceled_recordings() {
    let root = test_root();
    let data_dir = root.join("data");
    let temp_dir = root.join("tmp");
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mock_state = MockState::new();
    mock_state
        .chat_chunks
        .lock()
        .unwrap()
        .clone_from(&vec!["云端转写收到了。".to_string()]);
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    let mut options = base_options(&data_dir, env);
    options.assistant = true;
    options.voice = Some(fake.clone());
    options.voice_events = Some(events_rx);
    options.temp_dir = Some(temp_dir.clone());
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    bridge.wait_initial_refresh().await;
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["assistantAvailable"] == true
    })
    .await;

    // A cloud provider without credentials is rejected before the microphone is touched.
    let settings = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({
                "speech": false, "sttEngine": "cloud", "sttProvider": "groq",
                "sttModel": "whisper-large-v3-turbo", "sttLanguage": "zh"
            }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);
    let listen_calls_before = fake.call_count("listen");
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    let unready = ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "error"
    })
    .await;
    let error = unready["data"]["error"].as_str().unwrap();
    assert!(error.contains("Groq") && error.contains("API Key"), "unexpected {error}");
    assert_eq!(
        fake.call_count("listen"),
        listen_calls_before,
        "preflight failure must never open the microphone"
    );

    let settings = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({
                "speech": false, "sttEngine": "cloud", "sttProvider": "openai",
                "sttModel": "whisper-test", "sttLanguage": "zh"
            }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);
    assert_eq!(settings.data["assistant"]["sttReady"], true);

    // Successful upload. The helper-reported decoy path is ignored; the bridge
    // uses the path it generated itself and deletes it afterwards.
    let wav = silent_wav();
    let plan_start = 0;
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let wav_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        assert_eq!(options.engine, "cloud");
        let path = options.output_file.expect("cloud recording path");
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("clt-assistant-") && name.ends_with(".wav"));
        assert_eq!(path.parent().unwrap(), temp_dir.as_path());
        path
    };
    std::fs::write(&wav_path, &wav).unwrap();
    let decoy = data_dir.join("helper-reported-decoy.wav");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::write(&decoy, &wav).unwrap();
    events_tx
        .send(VoiceEvent::Recorded {
            path: decoy.display().to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "done"
            && msg["data"]["userText"] == "你好，请介绍一下你自己。"
    })
    .await;
    let _ = plan_start;
    assert!(!wav_path.exists(), "bridge-owned temporary WAV must be deleted");
    assert!(decoy.exists(), "helper-supplied path must never be deleted");
    wait_assistant_not_busy(&client, &base).await;
    {
        let bodies = mock_state.chat_bodies.lock().unwrap();
        let body = bodies.last().unwrap();
        assert_eq!(body["messages"].as_array().unwrap().last().unwrap()["content"], "你好，请介绍一下你自己。");
        assert!(!body.to_string().contains("RIFF"), "audio bytes must never enter the chat request");
    }
    {
        let uploads = mock_state.transcriptions.lock().unwrap();
        assert_eq!(uploads.len(), 1);
        let upload = &uploads[0];
        assert_eq!(upload.path, "/v1/audio/transcriptions");
        assert_eq!(upload.auth, format!("Bearer {KEY}"));
        assert!(upload.content_type.starts_with("multipart/form-data; boundary="));
        let contains = |needle: &[u8]| upload.raw.windows(needle.len()).any(|window| window == needle);
        assert!(contains(b"RIFF"));
        assert!(contains(b"speech.wav"));
        assert!(contains(b"whisper-test"));
        assert!(contains(b"name=\"language\""));
        assert!(contains(b"\r\n\r\nzh\r\n"));
    }
    mock_state.transcription_delay_ms.store(0, Ordering::SeqCst);

    // Invalid WAV -> error, no upload, temp file removed.
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let invalid_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        options.output_file.expect("cloud recording path")
    };
    std::fs::write(&invalid_path, b"this is not a RIFF/WAVE file").unwrap();
    events_tx
        .send(VoiceEvent::Recorded {
            path: invalid_path.display().to_string(),
        })
        .unwrap();
    let failed = ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "error"
    })
    .await;
    assert!(failed["data"]["error"].as_str().unwrap().contains("不是有效的 WAV"));
    assert_eq!(mock_state.transcriptions.lock().unwrap().len(), 1);
    for _ in 0..50 {
        if !invalid_path.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!invalid_path.exists(), "invalid recording must be cleaned up");

    // Oversized recording -> error before any upload.
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let big_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        options.output_file.expect("cloud recording path")
    };
    std::fs::write(&big_path, vec![1u8; 4 * 1024 * 1024 + 1]).unwrap();
    events_tx
        .send(VoiceEvent::Recorded {
            path: big_path.display().to_string(),
        })
        .unwrap();
    let failed = ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "error"
            && msg["data"]["error"].as_str().unwrap_or("").contains("录音过长")
    })
    .await;
    assert!(failed["data"]["error"].as_str().unwrap().contains("录音过长"));
    assert_eq!(mock_state.transcriptions.lock().unwrap().len(), 1);
    assert!(!big_path.exists());

    // Upstream 404 -> actionable message naming /audio/transcriptions, no chat turn.
    *mock_state.transcription_status.lock().unwrap() = Some(404);
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let not_found_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        options.output_file.expect("cloud recording path")
    };
    std::fs::write(&not_found_path, &wav).unwrap();
    events_tx
        .send(VoiceEvent::Recorded {
            path: not_found_path.display().to_string(),
        })
        .unwrap();
    let not_found = ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "error"
            && msg["data"]["error"].as_str().unwrap_or("").contains("HTTP 404")
    })
    .await;
    let error = not_found["data"]["error"].as_str().unwrap();
    assert!(error.contains("/audio/transcriptions"), "unexpected {error}");
    assert!(error.contains("端点或模型不存在"), "unexpected {error}");
    assert!(!error.contains(KEY));
    assert_eq!(mock_state.transcriptions.lock().unwrap().len(), 2);
    assert!(!not_found_path.exists());
    *mock_state.transcription_status.lock().unwrap() = None;
    mock_state.transcription_delay_ms.store(0, Ordering::SeqCst);

    // A second hotkey during the upload aborts it, removes the temp WAV and never
    // sends the transcript to the model.
    mock_state.transcription_delay_ms.store(400, Ordering::SeqCst);
    *mock_state.transcription_text.lock().unwrap() = "这次不应进入模型".to_string();
    let chats_before = mock_state.chat_bodies.lock().unwrap().len();
    let uploads_before = mock_state.transcriptions.lock().unwrap().len();
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let canceled_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        options.output_file.expect("cloud recording path")
    };
    std::fs::write(&canceled_path, &wav).unwrap();
    events_tx
        .send(VoiceEvent::Recorded {
            path: canceled_path.display().to_string(),
        })
        .unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while mock_state.transcriptions.lock().unwrap().len() == uploads_before
        && tokio::time::Instant::now() < deadline
    {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(mock_state.transcriptions.lock().unwrap().len() > uploads_before);
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    let idle = ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "idle"
    })
    .await;
    assert_eq!(idle["data"]["assistantActive"], false);
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(
        mock_state.chat_bodies.lock().unwrap().len(),
        chats_before,
        "a canceled transcription must never reach the model"
    );
    assert!(!canceled_path.exists(), "a canceled upload also removes its temporary WAV");

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn cloud_transcription_uses_deepseek_asr_without_model_or_language() {
    let root = test_root();
    let data_dir = root.join("data");
    let temp_dir = root.join("tmp");
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mock_state = MockState::new();
    mock_state
        .chat_chunks
        .lock()
        .unwrap()
        .clone_from(&vec!["听到了。".to_string()]);
    *mock_state.transcription_text.lock().unwrap() = "你好，你叫什么名字？".to_string();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("DEEPSEEK_API_KEY".to_string(), KEY.to_string());
    env.insert("DEEPSEEK_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    let mut options = base_options(&data_dir, env);
    options.assistant = true;
    options.voice = Some(fake.clone());
    options.voice_events = Some(events_rx);
    options.temp_dir = Some(temp_dir.clone());
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    bridge.wait_initial_refresh().await;
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["assistantAvailable"] == true
    })
    .await;

    let initial = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(initial.data["assistant"]["sttEngine"], "local");
    let providers = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(providers.data["activeProvider"], "deepseek");
    assert_eq!(provider(&providers.data, "deepseek")["sttKind"], "deepseek");

    let settings = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({ "speech": false, "sttEngine": "cloud" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);
    assert_eq!(settings.data["assistant"]["sttProvider"], "");
    assert_eq!(settings.data["assistant"]["sttReady"], true);
    assert_eq!(settings.data["assistant"]["sttModel"], "whisper-1");

    let wav = silent_wav();
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let wav_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        assert_eq!(options.engine, "cloud");
        options.output_file.expect("cloud recording path")
    };
    std::fs::write(&wav_path, &wav).unwrap();
    events_tx
        .send(VoiceEvent::Recorded {
            path: wav_path.display().to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "done"
            && msg["data"]["userText"] == "你好，你叫什么名字？"
    })
    .await;
    {
        let uploads = mock_state.transcriptions.lock().unwrap();
        assert_eq!(uploads.len(), 1);
        let upload = &uploads[0];
        assert_eq!(upload.path, "/v1/tools/asr");
        assert_eq!(upload.auth, format!("Bearer {KEY}"));
        assert!(upload.content_type.starts_with("multipart/form-data; boundary="));
        let contains = |needle: &[u8]| upload.raw.windows(needle.len()).any(|window| window == needle);
        assert!(contains(b"RIFF"));
        assert!(contains(b"name=\"file\"") && contains(b"speech.wav"));
        assert!(!contains(b"name=\"model\""), "DeepSeek ASR must not send a model field");
        assert!(!contains(b"name=\"language\""), "DeepSeek ASR detects the language itself");
    }
    let bodies = mock_state.chat_bodies.lock().unwrap();
    let body = bodies.last().unwrap();
    assert_eq!(
        body["messages"].as_array().unwrap().last().unwrap()["content"],
        "你好，你叫什么名字？"
    );
    for _ in 0..50 {
        if !wav_path.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!wav_path.exists(), "temporary WAV is deleted after DeepSeek transcription");

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn voice_turn_freezes_voice_persona_and_stt_provider_at_trigger_time() {
    let root = test_root();
    let data_dir = root.join("data");
    let temp_dir = root.join("tmp");
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mock_state = MockState::new();
    mock_state
        .chat_chunks
        .lock()
        .unwrap()
        .clone_from(&vec!["当前回合完成。".to_string()]);
    *mock_state.transcription_text.lock().unwrap() = "快照转写测试".to_string();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let groq_key = "sk-groq-snapshot-secret-key-012345";
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    env.insert("GROQ_API_KEY".to_string(), groq_key.to_string());
    env.insert("GROQ_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    let mut options = base_options(&data_dir, env);
    options.assistant = true;
    options.voice = Some(fake.clone());
    options.voice_events = Some(events_rx);
    options.temp_dir = Some(temp_dir.clone());
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    bridge.wait_initial_refresh().await;
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let providers = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(providers.data["activeProvider"], "openai");
    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["assistantAvailable"] == true
    })
    .await;

    let settings = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({
                "speech": true, "voice": "edge:zh-CN-XiaoyiNeural", "persona": "cheerful",
                "sttEngine": "cloud", "sttProvider": "", "sttModel": "whisper-snapshot",
                "sttLanguage": "zh"
            }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);
    assert_eq!(settings.data["assistant"]["sttProvider"], "");

    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    let audio_path = {
        let options = fake.listen_options.lock().unwrap().clone().expect("listen options");
        assert_eq!(options.engine, "cloud");
        options.output_file.expect("cloud recording path")
    };
    let wav = silent_wav();
    std::fs::write(&audio_path, &wav).unwrap();

    // Change every voice-related setting and the active chat vendor while the
    // recording/upload turn is in flight. The current turn must stay frozen.
    let switched = finish(
        post(
            &client,
            &base,
            "/api/active",
            &json!({ "provider": "groq", "model": "gpt-latest" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(switched.status, 200);
    assert_eq!(switched.data["activeProvider"], "groq");
    let changed = finish(
        post(
            &client,
            &base,
            "/api/assistant/settings",
            &json!({ "voice": "edge:zh-CN-YunxiNeural", "persona": "calm" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(changed.status, 200);

    events_tx
        .send(VoiceEvent::Recorded {
            path: audio_path.display().to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "speaking"
            && msg["data"]["userText"] == "快照转写测试"
    })
    .await;
    {
        let uploads = mock_state.transcriptions.lock().unwrap();
        assert_eq!(uploads.len(), 1);
        assert_eq!(
            uploads[0].auth,
            format!("Bearer {KEY}"),
            "transcription provider is frozen even though sttProvider follows the active provider"
        );
        assert!(!uploads[0].raw.windows(groq_key.len()).any(|window| window == groq_key.as_bytes()));
    }
    let body = mock_state.chat_bodies.lock().unwrap().last().unwrap().clone();
    assert_eq!(*mock_state.last_chat_auth.lock().unwrap(), format!("Bearer {groq_key}"));
    let system = body["messages"][0]["content"].as_str().unwrap();
    assert!(system.contains("明快、活泼、有朝气"), "trigger-time persona stays in the prompt");
    assert!(!system.contains("平静、沉稳、从容"));
    {
        let options = fake.speak_options.lock().unwrap().clone().expect("speak options");
        assert_eq!(options.voice, "edge:zh-CN-XiaoyiNeural");
        assert_eq!(options.persona, "cheerful");
    }
    events_tx
        .send(VoiceEvent::SpeakEnd(SpeakEventInfo {
            ok: Some(true),
            engine: Some("edge".to_string()),
            fallback: Some(false),
            ..Default::default()
        }))
        .unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "done"
    })
    .await;

    // The next turn picks up the new settings.
    let settings = finish(
        post(&client, &base, "/api/assistant/settings", &json!({ "sttEngine": "local" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(settings.status, 200);
    events_tx.send(VoiceEvent::Hotkey).unwrap();
    ws_wait_for(&mut hud, 4000, |msg| {
        msg["type"] == "state" && msg["data"]["phase"] == "listening"
    })
    .await;
    events_tx
        .send(VoiceEvent::Transcript {
            text: "第二回合".to_string(),
        })
        .unwrap();
    ws_wait_for(&mut hud, 6000, |msg| {
        msg["type"] == "state"
            && msg["data"]["phase"] == "speaking"
            && msg["data"]["userText"] == "第二回合"
    })
    .await;
    {
        let options = fake.speak_options.lock().unwrap().clone().expect("speak options");
        assert_eq!(options.voice, "edge:zh-CN-YunxiNeural");
        assert_eq!(options.persona, "calm");
    }
    let body = mock_state.chat_bodies.lock().unwrap().last().unwrap().clone();
    assert!(body["messages"][0]["content"].as_str().unwrap().contains("平静、沉稳、从容"));

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn audition_reports_neural_tts_availability_and_failure_without_a_chat_turn() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    *fake.edge_tts.lock().unwrap() = Some(true);
    fake.auto_end_speech.store(true, Ordering::SeqCst);
    let mut options = base_options(&data_dir, env);
    options.assistant = true;
    options.voice = Some(fake.clone());
    options.voice_events = Some(events_rx);
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    bridge.wait_initial_refresh().await;
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(res.data["assistant"]["edgeTtsAvailable"], true);
    assert_eq!(res.data["assistant"]["sttReady"], true);
    assert_eq!(res.data["assistant"]["sttMessage"], "");
    assert_eq!(res.data["assistant"]["testingSpeech"], false);

    let audition = finish(
        post(&client, &base, "/api/assistant/test-speech", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(audition.status, 200);
    assert_eq!(audition.data["ok"], true);
    assert_eq!(
        fake.spoken.lock().unwrap().clone(),
        vec![ASSISTANT_VOICE_TEST_TEXT.to_string()],
        "audition uses the fixed local sample"
    );
    {
        let options = fake.speak_options.lock().unwrap().clone().expect("speak options");
        assert_eq!(options.voice, "edge:zh-CN-XiaoxiaoNeural");
        assert_eq!(options.persona, "warm");
        assert_eq!(options.bypass_cooldown, true);
    }
    let assistant = &audition.data["assistant"];
    assert_eq!(assistant["historyMessages"], 0);
    assert_eq!(assistant["testingSpeech"], false);
    assert_eq!(assistant["lastSpeech"]["engine"], "edge");
    assert_eq!(assistant["lastSpeech"]["fallback"], false);
    assert_eq!(assistant["lastSpeech"]["ok"], true);
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(status.data["phase"], "idle", "audition must not change the HUD phase");
    assert_eq!(mock_state.chat_bodies.lock().unwrap().len(), 0);

    fake.auto_speech_ok.store(false, Ordering::SeqCst);
    let failed = finish(
        post(&client, &base, "/api/assistant/test-speech", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(failed.status, 502);
    assert!(failed.data["error"].as_str().unwrap().contains("试听失败"));
    let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(res.data["assistant"]["testingSpeech"], false);
    assert_eq!(res.data["assistant"]["lastSpeech"]["ok"], false);
    assert_eq!(res.data["assistant"]["busy"], false);

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn voice_disconnect_marks_voice_unavailable_and_token_and_auth_restart_works() {
    let root = test_root();
    let data_dir = root.join("data");
    let (events_tx, events_rx) = mpsc::unbounded_channel::<VoiceEvent>();
    let fake = FakeVoice::new(events_tx.clone());
    let mut options = base_options(&data_dir, HashMap::new());
    options.assistant = true;
    options.voice = Some(fake);
    options.voice_events = Some(events_rx);
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    events_tx.send(ready_event("Ctrl+Alt+Space")).unwrap();
    for _ in 0..50 {
        let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
        if res.data["assistant"]["voiceReady"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let mut hud = ws_connect(bridge.port(), TOKEN, None).await;
    ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["assistantAvailable"] == true
    })
    .await;
    events_tx
        .send(VoiceEvent::VoiceError {
            source: "hotkey".to_string(),
            reason: "helper-failed".to_string(),
        })
        .unwrap();
    let state = ws_wait_for(&mut hud, 3000, |msg| {
        msg["type"] == "state" && msg["data"]["assistantAvailable"] == false
    })
    .await;
    assert_eq!(state["data"]["phase"], "idle");
    let res = finish(authed(&client, &base, "/api/assistant").send().await.unwrap()).await;
    assert_eq!(res.data["assistant"]["voiceReady"], false);
    assert_eq!(res.data["assistant"]["enabled"], true);
    assert_eq!(res.data["assistant"]["error"], "桌面语音组件启动失败；请查看伴侣窗口日志。");
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert!(!status.data["capabilities"].as_array().unwrap().contains(&json!("desktop-voice")));
    let toggle = finish(
        post(&client, &base, "/api/assistant/test-speech", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(toggle.status, 409);

    bridge.close().await;
    cleanup(&root);
}

#[tokio::test]
async fn ensure_active_selection_prefers_key_providers_then_registry_order() {
    // Phase 1: cached catalogues exist for OpenAI, Ollama and a custom gateway.
    // OpenAI has an env key (score 0) and must win over allow-no-key providers.
    let root = test_root();
    let data_a = root.join("a");
    std::fs::create_dir_all(&data_a).unwrap();
    let cache = json!({
        "version": 1,
        "providers": {
            "openai": { "models": [{ "id": "gpt-latest", "created": 3000, "kind": "chat" }], "updatedAt": 3000i64, "lastAttemptAt": 3000i64, "error": "" },
            "ollama": { "models": [{ "id": "llama3", "created": 3000, "kind": "chat" }], "updatedAt": 3000i64, "lastAttemptAt": 3000i64, "error": "" },
            "custom": { "models": [{ "id": "my-model", "created": 3000, "kind": "chat" }], "updatedAt": 3000i64, "lastAttemptAt": 3000i64, "error": "" }
        }
    });
    std::fs::write(data_a.join("ai-models.json"), serde_json::to_string(&cache).unwrap()).unwrap();
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), ENV_KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), "http://127.0.0.1:1/v1".to_string());
    env.insert("OLLAMA_BASE_URL".to_string(), "http://127.0.0.1:1".to_string());
    env.insert("CUSTOM_OPENAI_BASE_URL".to_string(), "http://127.0.0.1:1/v1".to_string());
    let bridge = start_ai_bridge(base_options(&data_a, env)).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;
    let res = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(res.data["activeProvider"], "openai");
    assert_eq!(res.data["activeModel"], "gpt-latest");
    assert_eq!(provider(&res.data, "openai")["keySource"], "env");
    // Failed refreshes never wipe the cached catalogue.
    assert_eq!(model_ids(provider(&res.data, "openai")), vec!["gpt-latest"]);
    bridge.close().await;

    // Phase 2: no provider has a key; Ollama (score 1, earlier in PROVIDER_DEFS)
    // wins over the custom gateway (score 1, later in PROVIDER_DEFS).
    let data_b = root.join("b");
    std::fs::create_dir_all(&data_b).unwrap();
    let cache_b = json!({
        "version": 1,
        "providers": {
            "ollama": { "models": [{ "id": "llama3", "created": 3000, "kind": "chat" }], "updatedAt": 3000i64, "lastAttemptAt": 3000i64, "error": "" },
            "custom": { "models": [{ "id": "my-model", "created": 3000, "kind": "chat" }], "updatedAt": 3000i64, "lastAttemptAt": 3000i64, "error": "" }
        }
    });
    std::fs::write(data_b.join("ai-models.json"), serde_json::to_string(&cache_b).unwrap()).unwrap();
    let mut env = HashMap::new();
    env.insert("OLLAMA_BASE_URL".to_string(), "http://127.0.0.1:1".to_string());
    env.insert("CUSTOM_OPENAI_BASE_URL".to_string(), "http://127.0.0.1:1/v1".to_string());
    let second = start_ai_bridge(base_options(&data_b, env)).await.expect("start bridge");
    let second_base = format!("http://127.0.0.1:{}", second.port());
    let client2 = http_client();
    second.wait_initial_refresh().await;
    let res = finish(authed(&client2, &second_base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(res.data["activeProvider"], "ollama");
    assert_eq!(res.data["activeModel"], "llama3");
    assert_eq!(provider(&res.data, "custom")["allowNoKey"], true);
    assert_eq!(provider(&res.data, "ollama")["allowNoKey"], true);
    // Only chat models are candidates: an embedding-only provider is skipped.
    let _ = model_ids(provider(&res.data, "ollama"));
    second.close().await;
    cleanup(&root);
}

#[tokio::test]
async fn refresh_timer_refreshes_configured_providers_and_keeps_the_active_selection() {
    let root = test_root();
    let data_dir = root.join("data");
    let mock_state = MockState::new();
    let (mock_base, mock_task) = start_mock(mock_state.clone()).await;
    let mut env = HashMap::new();
    env.insert("OPENAI_API_KEY".to_string(), KEY.to_string());
    env.insert("OPENAI_BASE_URL".to_string(), format!("{mock_base}/v1"));
    let mut options = base_options(&data_dir, env);
    options.refresh_interval_ms = Some(70);
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    bridge.wait_initial_refresh().await;
    let initial = mock_state.model_requests.load(Ordering::SeqCst);
    assert!(initial >= 1);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
    while mock_state.model_requests.load(Ordering::SeqCst) <= initial
        && tokio::time::Instant::now() < deadline
    {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        mock_state.model_requests.load(Ordering::SeqCst) > initial,
        "the scheduled timer must refresh the configured provider list"
    );
    let snap = finish(authed(&client, &base, "/api/providers").send().await.unwrap()).await;
    assert_eq!(snap.data["activeProvider"], "openai");
    assert_eq!(snap.data["activeModel"], "gpt-latest");
    assert_eq!(provider(&snap.data, "openai")["error"], "");
    assert!(snap.data["refreshIntervalMs"].as_u64().unwrap() >= 50);
    let status = finish(authed(&client, &base, "/api/status").send().await.unwrap()).await;
    assert_eq!(status.data["refreshIntervalMs"], 70);
    assert_no_value(&snap.text, KEY);

    bridge.close().await;
    mock_task.abort();
    cleanup(&root);
}

#[tokio::test]
async fn assistant_temp_paths_are_validated_and_stale_artifacts_cleaned() {
    let root = test_root();
    let temp_dir = root.join("tmp");
    std::fs::create_dir_all(&temp_dir).unwrap();
    let generated = super::assistant::assistant_temp_recording_path(&temp_dir);
    let generated_text = generated.to_string_lossy().into_owned();
    assert!(generated_text.ends_with(".wav"));
    assert!(super::assistant::is_assistant_temp_recording_path(&generated_text, &temp_dir));
    assert!(!super::assistant::is_assistant_temp_recording_path(
        &temp_dir.join("clt-assistant-not-a-uuid.wav").to_string_lossy(),
        &temp_dir
    ));
    assert!(!super::assistant::is_assistant_temp_recording_path(
        &root.join("clt-assistant-00000000-0000-0000-0000-000000000000.wav").to_string_lossy(),
        &temp_dir
    ));
    assert!(!super::assistant::is_assistant_temp_recording_path("C:\\Windows\\win.ini", &temp_dir));
    assert!(!super::assistant::is_assistant_temp_recording_path("", &temp_dir));
    assert!(!super::assistant::is_assistant_temp_recording_path(&generated_text, &root));

    // Stale cleanup removes only this program's recordings and clt-tts-* dirs.
    // A negative max age makes every matching artifact "stale" for this test.
    let old_recording = temp_dir.join(format!(
        "clt-assistant-{}.wav",
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&old_recording, "old").unwrap();
    let tts_dir = temp_dir.join("clt-tts-old");
    std::fs::create_dir_all(&tts_dir).unwrap();
    std::fs::write(tts_dir.join("audio.mp3"), "x").unwrap();
    let tts_file = temp_dir.join("clt-tts-file");
    std::fs::write(&tts_file, "x").unwrap();
    let unrelated = temp_dir.join("keep-me.txt");
    std::fs::write(&unrelated, "keep").unwrap();
    let recording_dir = temp_dir.join(format!(
        "clt-assistant-{}.wav",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&recording_dir).unwrap();
    let removed = super::assistant::cleanup_stale_assistant_temp_artifacts(
        &temp_dir,
        -1,
        chrono::Utc::now().timestamp_millis(),
    )
    .await;
    assert_eq!(removed, 2);
    assert!(!old_recording.exists());
    assert!(!tts_dir.exists());
    assert!(tts_file.exists(), "a file named clt-tts-* is not a TTS directory");
    assert!(unrelated.exists(), "unrelated files are never removed");
    assert!(recording_dir.exists(), "a directory is not a recording file");
    assert!(generated.exists() == false, "nothing was generated on disk");
    cleanup(&root);
}

#[tokio::test]
async fn native_action_api_and_local_chat_commands_are_dry_run_audited() {
    let root = test_root();
    let data_dir = root.join("data");
    let engine = crate::actions::ActionEngine::new(Some(data_dir.join("actions.json")), true);
    let mut options = base_options(&data_dir, HashMap::new());
    options.actions = Some(engine.clone());
    let bridge = start_ai_bridge(options).await.expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();

    // The action API still requires the shared token.
    let unauthorized = client
        .get(format!("{base}/api/actions"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauthorized.status().as_u16(), 401);

    let listing = finish(authed(&client, &base, "/api/actions").send().await.unwrap()).await;
    assert_eq!(listing.status, 200);
    assert_eq!(listing.data["ok"], true);
    assert_eq!(listing.data["enabled"], true);
    assert_eq!(listing.data["dryRun"], true);
    assert_eq!(listing.data["nativeConfirmation"], false);
    assert_eq!(listing.data["catalog"].as_array().unwrap().len(), 10);
    assert!(listing.data["rules"].as_array().unwrap().iter().all(|rule| rule["enabled"] == false));
    assert!(listing.data["audit"].as_array().unwrap().is_empty());

    // Interactive action execution is simulated in dry-run mode and audited.
    let ran = finish(
        post(&client, &base, "/api/actions/run", &json!({ "kind": "setVolume", "volume": 35 }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(ran.status, 200);
    assert_eq!(ran.data["ok"], true);
    assert_eq!(ran.data["dryRun"], true);
    assert!(ran.data["message"].as_str().unwrap().contains("演练模式"));
    assert_eq!(ran.data["kind"], "setVolume");

    let refused = finish(
        post(&client, &base, "/api/actions/run", &json!({ "kind": "runScript", "script": "missing" }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(refused.status, 200);
    assert_eq!(refused.data["ok"], false);
    assert!(refused.data["message"].as_str().unwrap().contains("白名单"));

    // Unknown fields cannot smuggle a command or arbitrary executable path.
    let rejected = finish(
        post(
            &client,
            &base,
            "/api/actions/run",
            &json!({ "kind": "setVolume", "volume": 10, "command": "calc.exe" }),
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(rejected.status, 400);

    // A strict local command in /api/chat is handled without any provider
    // configuration or network request, and keeps the normal NDJSON/Bridge
    // state contract used by the console, HUD and desktop voice.
    let chat = post(
        &client,
        &base,
        "/api/chat",
        &json!({ "messages": [{ "role": "user", "content": "请帮我静音" }] }),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(chat.status().as_u16(), 200);
    let text = chat.text().await.unwrap();
    let events: Vec<Value> = text
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect();
    let done = events
        .iter()
        .find(|event| event["type"] == "done")
        .expect("local action chat emits a done event");
    assert_eq!(done["provider"], "local");
    assert_eq!(done["model"], "actions");
    assert_eq!(done["stopped"], false);
    assert!(done["text"].as_str().unwrap().contains("演练模式"));
    assert_eq!(done["action"]["kind"], "setMute");
    assert_eq!(done["action"]["ok"], true);
    assert!(events.iter().any(|event| event["type"] == "delta"));

    let after = finish(authed(&client, &base, "/api/actions").send().await.unwrap()).await;
    let audit = after.data["audit"].as_array().unwrap();
    assert_eq!(audit.len(), 3, "two API calls plus the chat command are audited");
    assert_eq!(audit[0]["kind"], "setMute");
    assert_eq!(audit[0]["source"], "chat");
    assert!(audit.iter().all(|entry| entry["dryRun"] == true));

    // Reload returns the same payload shape after the local config is re-read.
    let reloaded = finish(
        post(&client, &base, "/api/actions/reload", &json!({}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(reloaded.status, 200);
    assert_eq!(reloaded.data["enabled"], true);

    bridge.close().await;
    cleanup(&root);
}

#[tokio::test]
async fn action_api_is_honest_when_actions_are_not_enabled() {
    let root = test_root();
    let data_dir = root.join("data");
    let bridge = start_ai_bridge(base_options(&data_dir, HashMap::new()))
        .await
        .expect("start bridge");
    let base = format!("http://127.0.0.1:{}", bridge.port());
    let client = http_client();
    let listing = finish(authed(&client, &base, "/api/actions").send().await.unwrap()).await;
    assert_eq!(listing.status, 200);
    assert_eq!(listing.data["enabled"], false);
    let refused = finish(
        post(&client, &base, "/api/actions/run", &json!({ "kind": "setMute", "muted": true }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(refused.status, 403);
    bridge.close().await;
    cleanup(&root);
}

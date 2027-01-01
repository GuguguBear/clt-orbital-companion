use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use serde_json::Value;
use tokio::sync::{broadcast, watch, Mutex};
use tokio::time::MissedTickBehavior;
use tokio_util::sync::CancellationToken;

use crate::media::MediaController;
use crate::net_audit;
use crate::net_probe::{self, ProbeConfig};
use crate::nexttrace;
use crate::origin;
use crate::process_control;
use crate::protocol::{self, Event, HelloData};
use crate::telemetry::TelemetryCollector;
use crate::token;
use crate::version;

#[derive(Debug, Clone)]
pub struct FeatureConfig {
    pub controls_enabled: bool,
    pub allow_process_control: bool,
    pub dry_run_controls: bool,
    pub net_probes_enabled: bool,
    pub nexttrace_available: bool,
    pub notifications_test: bool,
    pub local_events_test: bool,
    pub local_events_live: bool,
    pub ai_bridge_port: Option<u16>,
    pub actions_enabled: bool,
}

impl FeatureConfig {
    pub fn local_events_enabled(&self) -> bool {
        self.local_events_test || self.local_events_live
    }

    pub fn process_control_available(&self, origin_trusted: bool, has_token: bool) -> bool {
        self.allow_process_control && origin_trusted && has_token
    }

    pub fn net_probes_available(&self, origin_trusted: bool, has_token: bool) -> bool {
        self.net_probes_enabled && origin_trusted && has_token
    }

    pub fn capabilities(
        &self,
        origin_trusted: bool,
        has_token: bool,
        notifications_ready: bool,
        event_log_ready: bool,
    ) -> Vec<&'static str> {
        let mut caps = vec!["host", "metrics", "processes", "network", "ports", "activeWindow", "latency"];
        if self.controls_enabled {
            caps.push("controls");
        }
        if self.process_control_available(origin_trusted, has_token) {
            caps.push("process-controls");
        }
        if self.net_probes_available(origin_trusted, has_token) {
            caps.push("net-probes");
            caps.push("net-audit");
            if self.nexttrace_available {
                caps.push("nexttrace");
            }
        }
        if notifications_ready {
            caps.push("notifications");
        }
        if self.local_events_enabled() {
            caps.push("local-events");
        }
        if self.local_events_enabled() && event_log_ready {
            caps.push("event-log");
        }
        if self.ai_bridge_port.is_some() {
            caps.push("ai-bridge");
        }
        if self.actions_enabled && origin_trusted && has_token {
            caps.push("actions");
        }
        caps
    }

    pub fn event_buckets(&self, notifications_ready: bool) -> Vec<&'static str> {
        let mut buckets = Vec::new();
        if notifications_ready {
            buckets.push("notification");
        }
        if self.local_events_enabled() {
            buckets.push("security");
        }
        buckets
    }
}

pub struct CompanionState {
    pub token: String,
    pub flags: FeatureConfig,
    pub latest: watch::Sender<Option<String>>,
    pub events: broadcast::Sender<Vec<Event>>,
    pub media: Option<MediaController>,
    pub process_gate: Arc<Mutex<()>>,
    pub net_probe_gate: Arc<Mutex<()>>,
    pub probe: ProbeConfig,
    pub nexttrace_bin: Option<PathBuf>,
    pub own_pid: u32,
    pub notification_seq: AtomicU64,
    pub local_event_seq: AtomicU64,
    pub notifications_ready: AtomicBool,
    pub event_log_ready: AtomicBool,
    pub hello_generation: watch::Sender<u64>,
    pub stop: CancellationToken,
    /// Latest telemetry envelope for the in-process native mini HUD. This is a
    /// display-only copy; clients still use the token-protected WebSocket.
    pub snapshot_feed: Arc<StdMutex<Option<String>>>,
}

impl CompanionState {
    pub fn hello_for(&self, origin_trusted: bool) -> String {
        let has_token = !self.token.is_empty();
        let notifications_ready = self.notifications_ready.load(Ordering::SeqCst);
        let event_log_ready = self.event_log_ready.load(Ordering::SeqCst);
        protocol::hello(&HelloData {
            server: version::COMPANION_SERVER,
            version: version::APP_VERSION,
            capabilities: self.flags.capabilities(origin_trusted, has_token, notifications_ready, event_log_ready),
            event_buckets: self.flags.event_buckets(notifications_ready),
            ai_port: self.flags.ai_bridge_port.unwrap_or(0),
        })
    }

    pub fn set_notifications_ready(&self, ready: bool) {
        if self.notifications_ready.swap(ready, Ordering::SeqCst) != ready {
            self.bump_hello();
        }
    }

    pub fn set_event_log_ready(&self, ready: bool) {
        if self.event_log_ready.swap(ready, Ordering::SeqCst) != ready {
            self.bump_hello();
        }
    }

    fn bump_hello(&self) {
        let next = { self.hello_generation.borrow().wrapping_add(1) };
        let _ = self.hello_generation.send(next);
    }
}

pub fn build_router(state: Arc<CompanionState>) -> Router {
    Router::new()
        .route("/", get(ws_handler))
        .route("/ws", get(ws_handler))
        .with_state(state)
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
    State(state): State<Arc<CompanionState>>,
) -> Response {
    let provided = params.get("token").cloned().unwrap_or_default();
    let origin_trusted = origin::is_trusted(headers.get(header::ORIGIN).and_then(|value| value.to_str().ok()));
    ws.on_upgrade(move |socket| handle_socket(socket, state, provided, origin_trusted))
}

async fn send_text(socket: &mut WebSocket, text: String) -> bool {
    socket.send(Message::Text(text.into())).await.is_ok()
}

async fn handle_socket(mut socket: WebSocket, state: Arc<CompanionState>, provided: String, origin_trusted: bool) {
    if !token::constant_time_eq(&provided, &state.token) {
        let _ = socket
            .send(Message::Close(Some(CloseFrame { code: 1008, reason: Utf8Bytes::from_static("unauthorized") })))
            .await;
        return;
    }
    let mut snapshot_rx = state.latest.subscribe();
    let mut events_rx = state.events.subscribe();
    let mut hello_rx = state.hello_generation.subscribe();

    if !send_text(&mut socket, state.hello_for(origin_trusted)).await {
        return;
    }
    let initial_latest = { snapshot_rx.borrow().clone() };
    if let Some(latest) = initial_latest {
        if !send_text(&mut socket, latest).await {
            return;
        }
    }

    let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    heartbeat.tick().await;
    loop {
        tokio::select! {
            message = socket.recv() => {
                let Some(Ok(message)) = message else { break };
                match message {
                    Message::Text(text) => {
                        if text.encode_utf16().count() > 2000 {
                            continue;
                        }
                        handle_client_text(&mut socket, &state, origin_trusted, text.as_str()).await;
                    }
                    Message::Close(_) => break,
                    Message::Binary(_) | Message::Ping(_) | Message::Pong(_) => {}
                }
            }
            changed = snapshot_rx.changed() => {
                if changed.is_err() { break; }
                let latest = snapshot_rx.borrow_and_update().clone();
                if let Some(latest) = latest {
                    if !send_text(&mut socket, latest).await { break; }
                }
            }
            event = events_rx.recv() => {
                match event {
                    Ok(batch) => {
                        if !send_text(&mut socket, protocol::event_batch(batch)).await { break; }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            changed = hello_rx.changed() => {
                if changed.is_err() { break; }
                if !send_text(&mut socket, state.hello_for(origin_trusted)).await { break; }
            }
            _ = heartbeat.tick() => {
                if socket.send(Message::Ping(Default::default())).await.is_err() { break; }
            }
            _ = state.stop.cancelled() => {
                let _ = socket
                    .send(Message::Close(Some(CloseFrame {
                        code: 1001,
                        reason: Utf8Bytes::from_static("companion restarting"),
                    })))
                    .await;
                break;
            }
        }
    }
}

async fn handle_client_text(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, text: &str) {
    let Ok(value) = serde_json::from_str::<Value>(text) else { return };
    let protocol = value.get("protocol").and_then(Value::as_str).unwrap_or("");
    if protocol != protocol::PROTOCOL {
        return;
    }
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "ping" {
        let _ = send_text(socket, protocol::pong()).await;
        return;
    }
    if kind == "control" {
        let action = value.get("action").and_then(Value::as_str).unwrap_or("");
        let is_media = state.flags.controls_enabled && state.media.as_ref().is_some_and(|media| media.dispatch(action));
        if is_media {
            return;
        }
        if action == "kill-process" {
            handle_kill(socket, state, origin_trusted, &value).await;
        } else if action == "net-probe" {
            handle_net_probe(socket, state, origin_trusted, &value).await;
        } else if action == "net-audit" {
            handle_net_audit(socket, state, origin_trusted, &value).await;
        } else if action == "net-quality" {
            handle_net_quality(socket, state, origin_trusted, &value).await;
        } else if action == "nexttrace-status" {
            handle_nexttrace_status(socket, state, origin_trusted, &value).await;
        } else if action == "nexttrace-trace" {
            handle_nexttrace_trace(socket, state, origin_trusted, &value).await;
        }
        return;
    }
    if kind == "test-notification" && state.flags.notifications_test {
        let ts = crate::telemetry::now_ms();
        let seq = state.notification_seq.fetch_add(1, Ordering::Relaxed);
        let event = Event {
            id: format!("test-{ts:x}-{seq}"),
            ts,
            bucket: "notification".to_owned(),
            app: protocol::clean_text(value.get("app").and_then(Value::as_str).unwrap_or(""), 80).repeat_or("CLT E2E"),
            title: protocol::clean_text(value.get("title").and_then(Value::as_str).unwrap_or(""), 240).repeat_or("Test notification"),
            body: protocol::clean_text(value.get("body").and_then(Value::as_str).unwrap_or(""), 600),
            severity: "info".to_owned(),
        };
        let _ = state.events.send(vec![event]);
        return;
    }
    if kind == "test-local-event" && state.flags.local_events_test {
        let ts = crate::telemetry::now_ms();
        let seq = state.local_event_seq.fetch_add(1, Ordering::Relaxed);
        let severity = match value.get("severity").and_then(Value::as_str).unwrap_or("") {
            "critical" => "critical",
            "warning" => "warning",
            _ => "info",
        };
        let event = Event {
            id: format!("test-local-{ts:x}-{seq}"),
            ts,
            bucket: "security".to_owned(),
            app: protocol::clean_text(value.get("app").and_then(Value::as_str).unwrap_or(""), 80).repeat_or("CLT E2E"),
            title: protocol::clean_text(value.get("title").and_then(Value::as_str).unwrap_or(""), 240).repeat_or("Local system alert"),
            body: protocol::clean_text(value.get("body").and_then(Value::as_str).unwrap_or(""), 600),
            severity: severity.to_owned(),
        };
        let _ = state.events.send(vec![event]);
    }
}

async fn handle_net_probe(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, value: &Value) {
    let request_id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
    let probe_raw = value.get("probe").and_then(Value::as_str).unwrap_or("");
    let probe = if net_probe::valid_kind(probe_raw) { probe_raw } else { "unknown" };
    let reject = async |socket: &mut WebSocket, reason: &str| {
        let data = serde_json::json!({
            "requestId": request_id, "action": "net-probe", "ok": false,
            "probe": probe, "target": "", "reason": reason
        });
        let _ = send_text(socket, protocol::envelope("control-result", data)).await;
    };
    if !state.flags.net_probes_enabled {
        reject(socket, "disabled").await;
        return;
    }
    if !state.flags.net_probes_available(origin_trusted, !state.token.is_empty()) {
        reject(socket, "forbidden-origin").await;
        return;
    }
    if !process_control::valid_request_id(request_id) || probe == "unknown" {
        reject(socket, "bad-request").await;
        return;
    }
    let gate = match state.net_probe_gate.clone().try_lock_owned() {
        Ok(gate) => gate,
        Err(_) => {
            reject(socket, "busy").await;
            return;
        }
    };
    let gateway = {
        let latest = state.latest.borrow().clone();
        latest
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.pointer("/data/network/gateway").and_then(Value::as_str).map(str::to_owned))
            .unwrap_or_default()
    };
    let outcome = net_probe::run(probe, &state.probe, &gateway, state.flags.dry_run_controls).await;
    drop(gate);
    let mut data = serde_json::json!({
        "requestId": request_id,
        "action": "net-probe",
        "ok": outcome.ok,
        "probe": probe,
        "target": outcome.target,
    });
    if let Some(result) = outcome.result {
        data["result"] = result;
    }
    if let Some(reason) = outcome.reason {
        data["reason"] = Value::String(reason.to_owned());
    }
    let _ = send_text(socket, protocol::envelope("control-result", data)).await;
}

fn latest_gateway(state: &CompanionState) -> String {
    let latest = state.latest.borrow().clone();
    latest
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.pointer("/data/network/gateway").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_default()
}

async fn reject_control(
    socket: &mut WebSocket,
    request_id: &str,
    action: &str,
    reason: &str,
) {
    let data = serde_json::json!({
        "requestId": request_id, "action": action, "ok": false, "reason": reason
    });
    let _ = send_text(socket, protocol::envelope("control-result", data)).await;
}

async fn handle_net_audit(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, value: &Value) {
    let request_id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
    if !state.flags.net_probes_available(origin_trusted, !state.token.is_empty()) {
        reject_control(socket, request_id, "net-audit", "forbidden-origin").await;
        return;
    }
    if !process_control::valid_request_id(request_id) {
        reject_control(socket, request_id, "net-audit", "bad-request").await;
        return;
    }
    let _gate = match state.net_probe_gate.clone().try_lock_owned() {
        Ok(gate) => gate,
        Err(_) => {
            reject_control(socket, request_id, "net-audit", "busy").await;
            return;
        }
    };
    let result = net_audit::run_audit(state.flags.dry_run_controls).await;
    let data = serde_json::json!({
        "requestId": request_id, "action": "net-audit", "ok": true, "result": result
    });
    let _ = send_text(socket, protocol::envelope("control-result", data)).await;
}

async fn handle_net_quality(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, value: &Value) {
    let request_id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
    if !state.flags.net_probes_available(origin_trusted, !state.token.is_empty()) {
        reject_control(socket, request_id, "net-quality", "forbidden-origin").await;
        return;
    }
    if !process_control::valid_request_id(request_id) {
        reject_control(socket, request_id, "net-quality", "bad-request").await;
        return;
    }
    let custom = value.get("target").and_then(Value::as_str).map(str::trim).filter(|target| !target.is_empty());
    if custom.is_some_and(|target| !net_audit::valid_target(target)) {
        reject_control(socket, request_id, "net-quality", "bad-target").await;
        return;
    }
    let _gate = match state.net_probe_gate.clone().try_lock_owned() {
        Ok(gate) => gate,
        Err(_) => {
            reject_control(socket, request_id, "net-quality", "busy").await;
            return;
        }
    };
    let mut gateway = latest_gateway(state);
    if gateway.is_empty() {
        gateway = crate::win_net::interface_env().gateway;
    }
    let result = net_audit::run_quality(
        &gateway,
        &state.probe.host,
        custom,
        state.flags.dry_run_controls,
    )
    .await;
    let data = serde_json::json!({
        "requestId": request_id, "action": "net-quality", "ok": true, "result": result
    });
    let _ = send_text(socket, protocol::envelope("control-result", data)).await;
}

async fn handle_nexttrace_status(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, value: &Value) {
    let request_id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
    if !state.flags.net_probes_available(origin_trusted, !state.token.is_empty()) {
        reject_control(socket, request_id, "nexttrace-status", "forbidden-origin").await;
        return;
    }
    if !process_control::valid_request_id(request_id) {
        reject_control(socket, request_id, "nexttrace-status", "bad-request").await;
        return;
    }
    let _gate = match state.net_probe_gate.clone().try_lock_owned() {
        Ok(gate) => gate,
        Err(_) => {
            reject_control(socket, request_id, "nexttrace-status", "busy").await;
            return;
        }
    };
    let result = nexttrace::status(state.nexttrace_bin.as_deref(), state.flags.dry_run_controls).await;
    let data = serde_json::json!({
        "requestId": request_id, "action": "nexttrace-status", "ok": true, "result": result
    });
    let _ = send_text(socket, protocol::envelope("control-result", data)).await;
}

async fn handle_nexttrace_trace(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, value: &Value) {
    let request_id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
    if !state.flags.net_probes_available(origin_trusted, !state.token.is_empty()) {
        reject_control(socket, request_id, "nexttrace-trace", "forbidden-origin").await;
        return;
    }
    if !process_control::valid_request_id(request_id) {
        reject_control(socket, request_id, "nexttrace-trace", "bad-request").await;
        return;
    }
    if !state.flags.nexttrace_available {
        reject_control(socket, request_id, "nexttrace-trace", "not-installed").await;
        return;
    }
    let target = value.get("target").and_then(Value::as_str).unwrap_or("").trim();
    if !net_audit::valid_target(target) {
        reject_control(socket, request_id, "nexttrace-trace", "bad-target").await;
        return;
    }
    let geo = value.get("geo").and_then(Value::as_bool).unwrap_or(false);
    let _gate = match state.net_probe_gate.clone().try_lock_owned() {
        Ok(gate) => gate,
        Err(_) => {
            reject_control(socket, request_id, "nexttrace-trace", "busy").await;
            return;
        }
    };
    let outcome = nexttrace::trace(state.nexttrace_bin.as_deref(), target, geo, state.flags.dry_run_controls).await;
    let mut data = serde_json::json!({
        "requestId": request_id, "action": "nexttrace-trace", "ok": outcome.ok, "target": target
    });
    if let Some(result) = outcome.result {
        data["result"] = result;
    }
    if let Some(reason) = outcome.reason {
        data["reason"] = Value::String(reason.to_owned());
    }
    let _ = send_text(socket, protocol::envelope("control-result", data)).await;
}

async fn handle_kill(socket: &mut WebSocket, state: &Arc<CompanionState>, origin_trusted: bool, value: &Value) {
    let request_id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
    let pid = value.get("pid").and_then(Value::as_u64).map(|v| v.min(u32::MAX as u64) as u32).unwrap_or(0);
    let name = value.get("name").and_then(Value::as_str).unwrap_or("");
    if !process_control::valid_request_id(request_id) {
        let data = process_control::rejected(request_id, pid, name, "bad-request");
        let _ = send_text(socket, protocol::envelope("control-result", data)).await;
        return;
    }
    let allowed = state.flags.process_control_available(origin_trusted, !state.token.is_empty());
    if !allowed {
        let reason = if !origin_trusted { "forbidden-origin" } else { "disabled" };
        let data = process_control::rejected(request_id, pid, name, reason);
        let _ = send_text(socket, protocol::envelope("control-result", data)).await;
        return;
    }
    let gate = match state.process_gate.clone().try_lock_owned() {
        Ok(gate) => gate,
        Err(_) => {
            let data = process_control::rejected(request_id, pid, name, "busy");
            let _ = send_text(socket, protocol::envelope("control-result", data)).await;
            return;
        }
    };
    let dry_run = state.flags.dry_run_controls;
    let own_pid = state.own_pid;
    let request_id_owned = request_id.to_owned();
    let name_owned = name.to_owned();
    let result = tokio::task::spawn_blocking(move || {
        let outcome = process_control::kill_process(pid, &name_owned, &request_id_owned, dry_run, own_pid);
        drop(gate);
        outcome
    })
    .await;
    match result {
        Ok(outcome) => {
            let _ = send_text(socket, protocol::envelope("control-result", outcome)).await;
        }
        Err(_) => {
            let data = process_control::rejected(request_id, pid, name, "helper-error");
            let _ = send_text(socket, protocol::envelope("control-result", data)).await;
        }
    }
}

trait OrFallback {
    fn repeat_or(self, fallback: &str) -> String;
}

impl OrFallback for String {
    fn repeat_or(self, fallback: &str) -> String {
        if self.is_empty() { fallback.to_owned() } else { self }
    }
}

pub fn spawn_telemetry(
    state: Arc<CompanionState>,
    interval_ms: u64,
    latency_host: String,
    stop: CancellationToken,
) -> std::thread::JoinHandle<()> {
    std::thread::Builder::new()
        .name("clt-telemetry".to_owned())
        .spawn(move || {
            let mut collector = TelemetryCollector::new(&latency_host);
            let mut health = state
                .flags
                .local_events_live
                .then(|| crate::local_events::HealthEventMonitor::new(crate::local_events::system_prefers_zh(), 60_000));
            if crate::service::wait_for_stop(&stop, Duration::from_millis(350)) {
                return;
            }
            loop {
                if stop.is_cancelled() {
                    break;
                }
                let snapshot = collector.sample();
                if let Some(monitor) = health.as_mut() {
                    let events = monitor.ingest(&snapshot, snapshot.ts);
                    if !events.is_empty() {
                        let _ = state.events.send(events);
                    }
                }
                let envelope = protocol::envelope("snapshot", &snapshot);
                if let Ok(mut feed) = state.snapshot_feed.lock() {
                    *feed = Some(envelope.clone());
                }
                state.latest.send_replace(Some(envelope));
                if crate::service::wait_for_stop(&stop, Duration::from_millis(interval_ms)) {
                    break;
                }
            }
        })
        .expect("spawn telemetry thread")
}

pub async fn run(
    port: u16,
    state: Arc<CompanionState>,
    stop: CancellationToken,
    ready: Option<crate::service::ServiceReady>,
) -> anyhow::Result<()> {
    let app = build_router(state);
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(err) => {
            let message = if err.kind() == std::io::ErrorKind::AddrInUse {
                format!("port {port} is already in use. Choose another --port and set companion_port accordingly.")
            } else {
                format!("failed to bind companion server on {address}: {err}")
            };
            if let Some(ready) = ready {
                let _ = ready.send(Err(message.clone()));
            }
            return Err(anyhow::anyhow!(message));
        }
    };
    if let Some(ready) = ready {
        let _ = ready.send(Ok(()));
    }
    tracing::info!(%address, "companion WebSocket listening on loopback");
    axum::serve(listener, app)
        .with_graceful_shutdown(stop.cancelled_owned())
        .await?;
    Ok(())
}

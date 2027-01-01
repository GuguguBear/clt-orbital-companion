//! In-process companion service.
//!
//! The Windows tray host and the standalone CLI both run this module. In tray
//! mode `service::ServiceHandle` starts the local WebSocket, AI Bridge,
//! telemetry, notification/event-log monitors and desktop voice inside the
//! same `clt-backend.exe` process. One executable is one process: no child
//! `clt-backend.exe` is spawned.
//!
//! Every service start owns a fresh [`CancellationToken`]. Cancelling it stops
//! the HTTP/WS servers, closes the AI Bridge (including the voice runtime),
//! and lets the telemetry/toast/event-log monitor threads exit so the same
//! ports can be bound again for an in-process restart.

use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use tokio::sync::{broadcast, watch, Mutex};
use tokio_util::sync::CancellationToken;

use crate::ai_bridge;
use crate::actions;
use crate::cli::Cli;
use crate::eventlog;
use crate::media;
use crate::net_probe;
use crate::nexttrace;
use crate::server;
use crate::toast;
use crate::version;
use crate::voice_adapter;

/// Channel used to tell the launcher whether the companion port is listening.
pub type ServiceReady = Sender<std::result::Result<(), String>>;
pub type SnapshotFeed = Arc<StdMutex<Option<String>>>;

/// Sleep in short slices so a monitor thread can react to cancellation even
/// when its normal poll interval is several seconds. Returns `true` when the
/// service was cancelled during the wait.
pub fn wait_for_stop(stop: &CancellationToken, duration: Duration) -> bool {
    if stop.is_cancelled() {
        return true;
    }
    let deadline = Instant::now() + duration;
    loop {
        let now = Instant::now();
        if now >= deadline {
            return stop.is_cancelled();
        }
        let remaining = deadline.saturating_duration_since(now);
        std::thread::sleep(remaining.min(Duration::from_millis(50)));
        if stop.is_cancelled() {
            return true;
        }
    }
}

/// Run the native companion service until `stop` is cancelled or a fatal
/// startup/runtime error occurs. This is the previous `main` service body,
/// now shared by the CLI and the tray host's in-process service thread.
pub async fn run(
    mut cli: Cli,
    stop: CancellationToken,
    ready: Option<ServiceReady>,
    snapshot_feed: Option<SnapshotFeed>,
) -> Result<()> {
    let token = cli.effective_token()?;
    if cli.notifications {
        tracing::info!("Windows toast notifications enabled (availability is reported dynamically)");
    }
    if cli.local_events {
        tracing::info!("local health alerts and new System/Application error events enabled");
    }

    let (latest_tx, _latest_rx) = watch::channel::<Option<String>>(None);
    let snapshot_feed = snapshot_feed.unwrap_or_default();
    let rule_feed = latest_tx.subscribe();
    let (events_tx, _events_rx) = broadcast::channel(64);
    let action_engine = cli
        .allow_actions
        .then(|| actions::ActionEngine::new(cli.actions_config.clone(), cli.dry_run_controls));

    // Start the optional AI Bridge before the companion state so its port can
    // be advertised honestly in the HUD hello. A bridge failure must not take
    // telemetry down (matching the Node companion).
    let mut bridge = None;
    let mut bridge_port = None;
    if cli.ai_bridge {
        if token.is_empty() {
            tracing::warn!("AI Bridge disabled: --ai-bridge needs a non-empty shared token");
        } else {
            let requested_port = cli.ai_port.or_else(|| cli.port.checked_add(1));
            match requested_port {
                Some(port) if port != cli.port => {
                    let snapshot_source = {
                        let receiver = latest_tx.subscribe();
                        Arc::new(move || {
                            let envelope = receiver.borrow().clone()?;
                            let value: serde_json::Value = serde_json::from_str(&envelope).ok()?;
                            value.get("data").cloned()
                        })
                    };
                    let (voice, voice_events) = if cli.assistant {
                        let (voice, events) = voice_adapter::create_native_voice();
                        (Some(voice), Some(events))
                    } else {
                        (None, None)
                    };
                    let options = ai_bridge::BridgeOptions {
                        port,
                        token: token.clone(),
                        verbose: cli.verbose,
                        assistant: cli.assistant,
                        voice,
                        voice_events,
                        get_desktop_snapshot: Some(snapshot_source),
                        actions: action_engine.clone(),
                        ..Default::default()
                    };
                    match ai_bridge::start_ai_bridge(options).await {
                        Ok(started) => {
                            let actual = started.port();
                            bridge_port = Some(actual);
                            tracing::info!(port = actual, "AI Bridge listening on loopback (console + HUD state)");
                            bridge = Some(started);
                        }
                        Err(error) => {
                            tracing::warn!(%error, "AI Bridge disabled: startup failed; telemetry is unaffected");
                        }
                    }
                }
                Some(_) => {
                    tracing::warn!("AI Bridge disabled: --ai-port must differ from the telemetry --port");
                }
                None => {
                    tracing::warn!("AI Bridge disabled: port + 1 is outside 1024-65535; pass --ai-port explicitly");
                }
            }
        }
    } else if cli.assistant {
        tracing::warn!("desktop voice is only started by --assistant together with --ai-bridge");
    }

    let flags = server::FeatureConfig {
        controls_enabled: !cli.no_controls,
        allow_process_control: cli.allow_process_control && !token.is_empty(),
        dry_run_controls: cli.dry_run_controls,
        net_probes_enabled: !token.is_empty(),
        nexttrace_available: cli.dry_run_controls || nexttrace::locate_binary(cli.nexttrace_bin.as_deref()).is_some(),
        notifications_test: cli.notifications_test,
        local_events_test: cli.local_events_test,
        local_events_live: cli.local_events,
        ai_bridge_port: bridge_port,
        actions_enabled: action_engine.is_some(),
    };
    let nexttrace_bin = nexttrace::locate_binary(cli.nexttrace_bin.as_deref());
    let state = Arc::new(server::CompanionState {
        token,
        flags,
        latest: latest_tx,
        events: events_tx,
        media: (!cli.no_controls).then(|| media::MediaController::new(cli.dry_run_controls)),
        process_gate: Arc::new(Mutex::new(())),
        net_probe_gate: Arc::new(Mutex::new(())),
        probe: net_probe::ProbeConfig {
            host: cli.probe_host.clone(),
            dns: cli.probe_dns.clone(),
            url: cli.probe_url.clone(),
        },
        nexttrace_bin,
        own_pid: std::process::id(),
        notification_seq: AtomicU64::new(0),
        local_event_seq: AtomicU64::new(0),
        notifications_ready: AtomicBool::new(cli.notifications_test),
        event_log_ready: AtomicBool::new(false),
        hello_generation: watch::channel(0).0,
        stop: stop.clone(),
        snapshot_feed: snapshot_feed.clone(),
    });

    let mut monitors = Vec::new();
    if cli.notifications && !cli.notifications_test {
        monitors.push(toast::spawn_monitor(state.clone(), 1000, stop.clone()));
    }
    if cli.local_events && !cli.local_events_test {
        monitors.push(eventlog::spawn_monitor(
            state.clone(),
            eventlog::DEFAULT_INTERVAL_MS,
            stop.clone(),
        ));
    }
    monitors.push(server::spawn_telemetry(
        state.clone(),
        cli.interval,
        cli.latency_host.clone(),
        stop.clone(),
    ));
    if let Some(engine) = &action_engine {
        monitors.push(engine.rule_monitor(rule_feed, stop.clone()));
    }

    tracing::info!(version = version::APP_VERSION, port = cli.port, "clt-backend starting");
    let result = server::run(cli.port, state.clone(), stop.clone(), ready).await;
    if let Some(bridge) = bridge {
        bridge.close().await;
    }
    // A bind error (or any other server exit) must also stop the monitor
    // threads that were started above.
    stop.cancel();
    let _ = tokio::task::spawn_blocking(move || {
        for handle in monitors {
            let _ = handle.join();
        }
    })
    .await;
    result
}

/// Owned in-process service. `stop` cancels and joins; `cancel` only signals
/// (used on process exit so the UI loop is never blocked by a stuck worker).
pub struct ServiceHandle {
    stop: CancellationToken,
    thread: Option<std::thread::JoinHandle<()>>,
    error: Arc<StdMutex<Option<String>>>,
    snapshot_feed: SnapshotFeed,
}

impl ServiceHandle {
    /// Start the service on a dedicated thread and wait until the companion
    /// WebSocket port is bound. An error returned here includes a startup
    /// bind/runtime failure instead of leaving a silent dead service.
    pub fn start(cli: Cli) -> Result<Self> {
        let stop = CancellationToken::new();
        let stop_thread = stop.clone();
        let error: Arc<StdMutex<Option<String>>> = Arc::new(StdMutex::new(None));
        let error_thread = error.clone();
        let snapshot_feed: SnapshotFeed = Arc::new(StdMutex::new(None));
        let snapshot_feed_thread = snapshot_feed.clone();
        let (ready_tx, ready_rx) = mpsc::channel::<std::result::Result<(), String>>();
        let thread = std::thread::Builder::new()
            .name("clt-service".to_owned())
            .spawn(move || {
                let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
                    Ok(runtime) => runtime,
                    Err(error) => {
                        let message = format!("could not start the companion service runtime: {error}");
                        if let Ok(mut slot) = error_thread.lock() {
                            *slot = Some(message.clone());
                        }
                        let _ = ready_tx.send(Err(message));
                        return;
                    }
                };
                let result = runtime.block_on(run(
                    cli,
                    stop_thread,
                    Some(ready_tx),
                    Some(snapshot_feed_thread),
                ));
                if let Err(error) = result {
                    let message = format!("{error:#}");
                    if let Ok(mut slot) = error_thread.lock() {
                        *slot = Some(message);
                    }
                    tracing::error!(%error, "companion service stopped with an error");
                }
            })
            .context("start the in-process companion service thread")?;

        match ready_rx.recv_timeout(Duration::from_secs(8)) {
            Ok(Ok(())) => Ok(Self {
                stop,
                thread: Some(thread),
                error,
                snapshot_feed,
            }),
            Ok(Err(message)) => {
                stop.cancel();
                let _ = join_briefly(thread, Duration::from_secs(2));
                Err(anyhow::anyhow!(message))
            }
            Err(RecvTimeoutError::Timeout) => {
                stop.cancel();
                let _ = join_briefly(thread, Duration::from_secs(2));
                Err(anyhow::anyhow!(
                    "companion service did not become ready within 8 seconds"
                ))
            }
            Err(RecvTimeoutError::Disconnected) => {
                let message = error
                    .lock()
                    .ok()
                    .and_then(|slot| slot.clone())
                    .unwrap_or_else(|| "companion service exited before it became ready".to_owned());
                stop.cancel();
                let _ = join_briefly(thread, Duration::from_secs(2));
                Err(anyhow::anyhow!(message))
            }
        }
    }

    pub fn is_alive(&self) -> bool {
        self.thread
            .as_ref()
            .map(|handle| !handle.is_finished())
            .unwrap_or(false)
    }

    pub fn last_error(&self) -> Option<String> {
        self.error.lock().ok().and_then(|slot| slot.clone())
    }

    /// Latest telemetry envelope for the native mini HUD (display only).
    pub fn snapshot(&self) -> Option<String> {
        self.snapshot_feed.lock().ok().and_then(|slot| slot.clone())
    }

    /// Signal shutdown without waiting (used when the whole process exits).
    pub fn cancel(&self) {
        self.stop.cancel();
    }

    /// Cancel and wait for the service thread to release its ports/threads.
    /// Returns `false` if the wait timed out; the handle is retained so a
    /// caller can report the failure and retry rather than starting a second
    /// service on the same ports.
    pub fn stop(&mut self, timeout: Duration) -> bool {
        self.stop.cancel();
        let Some(handle) = self.thread.as_ref() else {
            return true;
        };
        let deadline = Instant::now() + timeout;
        while !handle.is_finished() {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        true
    }
}

impl Drop for ServiceHandle {
    fn drop(&mut self) {
        self.stop.cancel();
        // Only join when the worker has already finished. On explicit quit the
        // process is about to exit and the OS cleans up the detached thread;
        // joining here could hang the UI shutdown if a network/voice worker is
        // slow to wind down.
        if let Some(handle) = self.thread.take() {
            if handle.is_finished() {
                let _ = handle.join();
            }
        }
    }
}

fn join_briefly(handle: std::thread::JoinHandle<()>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while !handle.is_finished() {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = handle.join();
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn free_port() -> u16 {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        listener.local_addr().expect("ephemeral addr").port()
    }

    fn can_connect(port: u16) -> bool {
        std::net::TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
            Duration::from_millis(150),
        )
        .is_ok()
    }

    fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if check() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        check()
    }

    #[test]
    fn in_process_service_starts_stops_and_restarts_on_the_same_port() {
        let port = free_port();
        let cli = Cli::try_parse_from([
            "clt-backend",
            "--port",
            &port.to_string(),
            "--interval",
            "1000",
            "--no-controls",
            "--latency-host",
            "none",
        ])
        .expect("test CLI");
        let mut first = ServiceHandle::start(cli.clone()).expect("start in-process service");
        assert!(first.is_alive(), "service thread should be alive");
        assert!(
            wait_until(Duration::from_secs(5), || can_connect(port)),
            "companion port should accept connections"
        );

        assert!(first.stop(Duration::from_secs(5)), "service should stop within 5s");
        assert!(!first.is_alive(), "stopped service thread must be joined");
        assert!(
            wait_until(Duration::from_secs(3), || !can_connect(port)),
            "companion port should be released after stop"
        );

        // Starting a second service on the same port proves stop really
        // released the listener and all background threads are restartable.
        let mut second = ServiceHandle::start(cli).expect("restart in-process service");
        assert!(second.is_alive());
        assert!(
            wait_until(Duration::from_secs(5), || can_connect(port)),
            "restarted same-process service should listen again"
        );
        assert!(second.stop(Duration::from_secs(5)), "restarted service should stop cleanly");
        assert!(
            wait_until(Duration::from_secs(3), || !can_connect(port)),
            "companion port should be released after the second stop"
        );
    }
}

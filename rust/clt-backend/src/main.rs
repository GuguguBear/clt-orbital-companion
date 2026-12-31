mod ai_bridge;
mod ai_providers;
mod amd_temp;
mod assistant;
mod cli;
mod eventlog;
mod launcher;
mod local_events;
mod media;
mod net_audit;
mod net_probe;
mod nexttrace;
mod origin;
mod process_control;
mod protocol;
mod server;
mod telemetry;
mod toast;
mod token;
mod version;
mod voice;
mod voice_adapter;
mod win_net;
mod win_perf;

use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Arc;
use std::time::Duration;

use clap::Parser;
use tokio::sync::{broadcast, watch, Mutex};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut cli = cli::Cli::parse();
    cli.validate().map_err(anyhow::Error::msg)?;
    let filter = if cli.verbose {
        EnvFilter::new("debug")
    } else {
        EnvFilter::new("info")
    };
    tracing_subscriber::fmt().with_env_filter(filter).with_target(false).init();

    if cli.tray {
        return launcher::run_tray();
    }
    let token = cli.effective_token()?;
    if cli.once {
        let mut collector = telemetry::TelemetryCollector::new(&cli.latency_host);
        telemetry::wait_for_cpu_sample(Duration::from_millis(350));
        let snapshot = collector.sample();
        println!("{}", serde_json::to_string_pretty(&snapshot)?);
        return Ok(());
    }

    if let Some(parent) = cli.parent_pid {
        spawn_parent_watchdog(parent)?;
    }
    if cli.notifications {
        tracing::info!("Windows toast notifications enabled (availability is reported dynamically)");
    }
    if cli.local_events {
        tracing::info!("local health alerts and new System/Application error events enabled");
    }

    let (latest_tx, _latest_rx) = watch::channel::<Option<String>>(None);
    let (events_tx, _events_rx) = broadcast::channel(64);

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
        allow_process_control: cli.allow_process_control && !cli.once && !token.is_empty(),
        dry_run_controls: cli.dry_run_controls,
        net_probes_enabled: !cli.once && !token.is_empty(),
        nexttrace_available: !cli.once && (cli.dry_run_controls || nexttrace::locate_binary(cli.nexttrace_bin.as_deref()).is_some()),
        notifications_test: cli.notifications_test && !cli.once,
        local_events_test: cli.local_events_test && !cli.once,
        local_events_live: cli.local_events && !cli.once,
        ai_bridge_port: bridge_port,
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
        notifications_ready: AtomicBool::new(cli.notifications_test && !cli.once),
        event_log_ready: AtomicBool::new(false),
        hello_generation: watch::channel(0).0,
    });
    if cli.notifications && !cli.notifications_test && !cli.once {
        toast::spawn_monitor(state.clone(), 1000);
    }
    if cli.local_events && !cli.local_events_test && !cli.once {
        eventlog::spawn_monitor(state.clone(), eventlog::DEFAULT_INTERVAL_MS);
    }
    tracing::info!(version = version::APP_VERSION, port = cli.port, "clt-backend starting");
    let result = server::run(cli.port, state, cli.interval, cli.latency_host.clone()).await;
    if let Some(bridge) = bridge {
        bridge.close().await;
    }
    result
}

#[cfg(windows)]
fn spawn_parent_watchdog(parent_pid: u32) -> anyhow::Result<()> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, parent_pid) }
        .map_err(|error| anyhow::anyhow!("could not watch supervising parent PID {parent_pid}: {error}"))?;
    let raw_handle = handle.0 as usize;
    std::thread::Builder::new()
        .name("clt-parent-watch".to_owned())
        .spawn(move || {
            unsafe {
                let handle = windows::Win32::Foundation::HANDLE(raw_handle as *mut core::ffi::c_void);
                WaitForSingleObject(handle, u32::MAX);
                let _ = CloseHandle(handle);
            }
            tracing::info!("supervising parent exited; stopping companion");
            std::process::exit(0);
        })?;
    Ok(())
}

#[cfg(not(windows))]
fn spawn_parent_watchdog(_parent_pid: u32) -> anyhow::Result<()> {
    Ok(())
}

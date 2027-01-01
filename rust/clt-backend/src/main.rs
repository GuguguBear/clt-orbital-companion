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
mod service;
mod telemetry;
mod toast;
mod token;
mod version;
mod voice;
mod voice_adapter;
mod win_net;
mod win_perf;

use std::time::Duration;

use clap::Parser;
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut cli = cli::Cli::parse();
    cli.validate().map_err(anyhow::Error::msg)?;
    if cli.tray {
        // The tray host owns logging, the Win32 message loop and the
        // in-process service, so it must initialize tracing itself.
        return launcher::run_tray(cli);
    }
    let filter = if cli.verbose {
        EnvFilter::new("debug")
    } else {
        EnvFilter::new("info")
    };
    tracing_subscriber::fmt().with_env_filter(filter).with_target(false).init();

    let _token = cli.effective_token()?;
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
    let stop = CancellationToken::new();
    let ctrl_stop = stop.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            ctrl_stop.cancel();
        }
    });
    service::run(cli, stop, None).await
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

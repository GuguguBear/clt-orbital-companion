#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod actions;
mod ai_bridge;
mod ai_providers;
mod amd_temp;
mod assistant;
mod autostart;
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
mod ui_prefs;
mod update;
mod version;
mod voice;
mod voice_adapter;
mod win_net;
mod win_perf;

use std::ffi::{OsStr, OsString};
use std::time::Duration;

use clap::Parser;
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Release builds are GUI-subsystem executables: double-clicking the app
    // (or launching it with no arguments) opens the tray + Companion Center.
    // Exact `--tray` invocations (03/VBS and the UAC handoff) also stay
    // console-free. All other CLI/service invocations attach to the parent
    // terminal when needed so --version/--help/--once keep printing there.
    let raw_args: Vec<OsString> = std::env::args_os().collect();
    if !is_tray_invocation(&raw_args) {
        attach_console_for_cli();
    }
    let mut cli = cli_from_args(raw_args);
    cli.validate().map_err(anyhow::Error::msg)?;
    if cli.check_update {
        return update::print_check().await;
    }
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
    service::run(cli, stop, None, None).await
}

/// A no-argument launch (double-click, shortcut, Explorer) is the GUI entry
/// point. Exact `--tray` stays console-free for 03/VBS and the UAC handoff;
/// everything else is a terminal CLI/service invocation.
fn is_tray_invocation(raw_args: &[OsString]) -> bool {
    raw_args.len() <= 1 || (raw_args.len() == 2 && raw_args[1] == OsStr::new("--tray"))
}

fn cli_from_args(raw_args: Vec<OsString>) -> cli::Cli {
    if raw_args.len() <= 1 {
        cli::Cli::parse_from(["clt-backend", "--tray"])
    } else {
        cli::Cli::parse_from(raw_args)
    }
}

/// GUI-subsystem release builds have no console of their own. When invoked
/// from an existing terminal for CLI/service mode, attach to that console so
/// clap help/version, `--once` JSON and service diagnostics remain visible.
/// Redirected stdout/stderr (pipes/files, including the test harness) are left
/// untouched.
#[cfg(windows)]
fn attach_console_for_cli() {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Console::{
        AttachConsole, GetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
    };

    fn usable(handle: windows::core::Result<HANDLE>) -> bool {
        handle
            .ok()
            .is_some_and(|handle| !handle.0.is_null() && handle.0 as isize != -1)
    }

    let stdout = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    let stderr = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
    let stdout_valid = usable(stdout);
    let stderr_valid = usable(stderr);
    if stdout_valid && stderr_valid {
        return;
    }
    // An error here can mean "already attached" (or no parent console); try
    // opening CONOUT$ for the missing streams either way.
    let _ = unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    if !stdout_valid {
        attach_console_stream(STD_OUTPUT_HANDLE);
    }
    if !stderr_valid {
        attach_console_stream(STD_ERROR_HANDLE);
    }

    fn attach_console_stream(which: windows::Win32::System::Console::STD_HANDLE) {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::Console::SetStdHandle;

        if let Ok(file) = std::fs::OpenOptions::new().write(true).open("CONOUT$") {
            let raw = file.as_raw_handle();
            if unsafe { SetStdHandle(which, HANDLE(raw)) }.is_ok() {
                // The standard handle refers to the File; keep it open for the
                // lifetime of this short-lived CLI process.
                std::mem::forget(file);
            }
        }
    }
}

#[cfg(not(windows))]
fn attach_console_for_cli() {}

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

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn no_arguments_opens_the_tray_companion() {
        let cli = cli_from_args(args(&["clt-backend"]));
        assert!(cli.tray);
        assert!(!cli.once);
    }

    #[test]
    fn only_no_arguments_or_exact_tray_skips_console_attach() {
        assert!(is_tray_invocation(&args(&["clt-backend"])));
        assert!(is_tray_invocation(&args(&["clt-backend", "--tray"])));
        assert!(!is_tray_invocation(&args(&["clt-backend", "--version"])));
        assert!(!is_tray_invocation(&args(&["clt-backend", "--once"])));
        assert!(!is_tray_invocation(&args(&["clt-backend", "--tray", "--verbose"])));
    }

    #[test]
    fn diagnostic_flags_still_parse_as_cli_mode() {
        let cli = cli_from_args(args(&["clt-backend", "--once"]));
        assert!(cli.once);
        assert!(!cli.tray);
        assert!(cli_from_args(args(&["clt-backend", "--tray"])).tray);
    }
}

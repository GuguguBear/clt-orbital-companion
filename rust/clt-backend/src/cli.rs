use std::path::PathBuf;

use clap::Parser;

fn port(value: &str) -> Result<u16, String> {
    let parsed: u32 = value.parse().map_err(|_| "expected an integer port".to_owned())?;
    if !(1024..=65535).contains(&parsed) {
        return Err("expected a port between 1024 and 65535".to_owned());
    }
    Ok(parsed as u16)
}

fn interval(value: &str) -> Result<u64, String> {
    let parsed: u64 = value.parse().map_err(|_| "expected an integer interval".to_owned())?;
    if !(1000..=10000).contains(&parsed) {
        return Err("expected an interval between 1000 and 10000 ms".to_owned());
    }
    Ok(parsed)
}

#[derive(Debug, Clone, Parser)]
#[command(
    name = "clt-backend",
    version = crate::version::APP_VERSION,
    about = "Native backend for CLT // ORBITAL",
    after_help = "Run without arguments (or with --tray) to open the CLT // ORBITAL Companion tray + Companion Center. Service and diagnostic flags keep the existing CLI behavior."
)]
pub struct Cli {
    /// Loopback WebSocket port for the companion protocol.
    #[arg(long, env = "CLT_COMPANION_PORT", default_value = "17890", value_parser = port)]
    pub port: u16,

    /// Shared token. When omitted, no token is required (basic telemetry only).
    #[arg(long, env = "CLT_COMPANION_TOKEN", default_value = "")]
    pub token: String,

    /// Explicit token file path. Tray mode creates it when missing.
    #[arg(long, env = "CLT_TOKEN_FILE")]
    pub token_file: Option<PathBuf>,

    /// Create/read the shared token file when --token is omitted (tray/03 mode).
    #[arg(long)]
    pub ensure_token: bool,

    /// Telemetry cadence in milliseconds.
    #[arg(long, default_value = "2000", value_parser = interval)]
    pub interval: u64,

    /// ICMP probe target: "auto" = default gateway, "none" = off, or a hostname/IP.
    #[arg(long, env = "CLT_COMPANION_LATENCY_HOST", default_value = "auto")]
    pub latency_host: String,

    /// Collect one snapshot, print it as JSON and exit.
    #[arg(long)]
    pub once: bool,

    /// Check the GitHub Releases API for a newer version and exit (explicit
    /// network request; never runs during normal startup).
    #[arg(long)]
    pub check_update: bool,

    #[arg(long)]
    pub verbose: bool,

    /// Disable the media control channel.
    #[arg(long)]
    pub no_controls: bool,

    /// Accept media/process controls without side effects (tests).
    #[arg(long)]
    pub dry_run_controls: bool,

    /// Let a token-holding client terminate validated, non-protected processes.
    #[arg(long)]
    pub allow_process_control: bool,

    /// Enable the allowlisted native desktop actions and automation rules
    /// (full-feature tray mode enables this automatically).
    #[arg(long)]
    pub allow_actions: bool,

    /// Optional actions.json path (defaults to %APPDATA%\CLT-ORBITAL\actions.json).
    #[arg(long, env = "CLT_ACTIONS_CONFIG")]
    pub actions_config: Option<PathBuf>,

    #[arg(long, env = "CLT_NET_PROBE_HOST", default_value = "223.5.5.5")]
    pub probe_host: String,

    #[arg(long, env = "CLT_NET_PROBE_DNS", default_value = "example.com")]
    pub probe_dns: String,

    #[arg(long, env = "CLT_NET_PROBE_URL", default_value = "https://example.com/")]
    pub probe_url: String,

    /// Optional path to a user-installed NextTrace executable. When omitted it
    /// is discovered on PATH and common package-manager locations. It is never
    /// downloaded or installed automatically.
    #[arg(long, env = "CLT_NEXTTRACE_BIN")]
    pub nexttrace_bin: Option<PathBuf>,

    /// Read new Windows toast notifications (opt-in).
    #[arg(long)]
    pub notifications: bool,

    /// Test only: synthetic notification events, no Windows access.
    #[arg(long)]
    pub notifications_test: bool,

    /// Real local alerts: telemetry thresholds and new System/Application
    /// Critical/Error event-log records (never Security).
    #[arg(long)]
    pub local_events: bool,

    /// Test only: advertise the security bucket and accept synthetic events.
    #[arg(long)]
    pub local_events_test: bool,

    /// Exit when this supervising parent process exits.
    #[arg(long)]
    pub parent_pid: Option<u32>,

    /// Also start the local AI Bridge (requires a non-empty token).
    #[arg(long)]
    pub ai_bridge: bool,

    /// Override the AI Bridge/console loopback port (default: companion port + 1).
    #[arg(long, env = "CLT_AI_PORT", value_parser = port)]
    pub ai_port: Option<u16>,

    /// Add the desktop assistant voice (hotkey, capture, TTS, STT).
    #[arg(long)]
    pub assistant: bool,

    /// Open the full-feature Companion (tray icon + Companion Center + local
    /// service in one process). This is also the default when started with no
    /// arguments (double-click). Uses CLT_COMPANION_PORT/CLT_AI_PORT.
    #[arg(long)]
    pub tray: bool,
}

impl Cli {
    pub fn validate(&self) -> Result<(), String> {
        if !self.probe_host.is_empty()
            && (self.probe_host.len() > 120
                || !self.probe_host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '_' | '-')))
        {
            return Err("invalid --probe-host: expected a hostname or IP address without spaces".to_owned());
        }
        if self.probe_dns.is_empty()
            || self.probe_dns.len() > 160
            || !self.probe_dns.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
        {
            return Err("invalid --probe-dns: expected a hostname".to_owned());
        }
        if self.probe_url.len() > 300 {
            return Err("invalid --probe-url: expected an http:// or https:// URL".to_owned());
        }
        match url::Url::parse(&self.probe_url) {
            Ok(parsed) if matches!(parsed.scheme(), "http" | "https") => {}
            _ => return Err("invalid --probe-url: expected an http:// or https:// URL".to_owned()),
        }
        if self.parent_pid == Some(0) {
            return Err("invalid --parent-pid: expected a positive process id".to_owned());
        }
        if self.tray {
            if self.once
                || self.ai_bridge
                || self.assistant
                || self.ensure_token
                || self.token_file.is_some()
                || self.notifications
                || self.notifications_test
                || self.local_events
                || self.local_events_test
                || self.allow_process_control
                || self.allow_actions
                || self.check_update
                || self.parent_pid.is_some()
            {
                return Err("--tray is a standalone launcher and cannot be combined with service options or a token".to_owned());
            }
        }
        Ok(())
    }

    pub fn effective_token(&mut self) -> anyhow::Result<String> {
        if !self.token.is_empty() {
            return Ok(self.token.clone());
        }
        let Some(path) = self.token_file.clone() else {
            return Ok(String::new());
        };
        let token = if self.ensure_token {
            crate::token::read_or_create(&path)?
        } else {
            crate::token::read(&path)?.unwrap_or_default()
        };
        self.token = token.clone();
        Ok(token)
    }
}

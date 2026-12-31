//! Account-free local health alerts derived only from live telemetry.

use crate::protocol::Event;
use crate::telemetry::Snapshot;

const MINUTE: u64 = 60_000;
const HOUR: u64 = 60 * MINUTE;

pub fn system_prefers_zh() -> bool {
    if let Ok(lang) = std::env::var("LANG") {
        if !lang.trim().is_empty() {
            return lang.to_ascii_lowercase().starts_with("zh");
        }
    }
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Globalization::GetUserDefaultLocaleName;
        let mut buffer = [0u16; 85];
        let length = GetUserDefaultLocaleName(&mut buffer);
        if length > 0 {
            let text = String::from_utf16_lossy(&buffer[..(length as usize).saturating_sub(1)]);
            return text.to_ascii_lowercase().starts_with("zh");
        }
    }
    false
}

struct Rule {
    key: &'static str,
    threshold: f64,
    release: f64,
    samples: u32,
    cooldown_ms: u64,
    severity: &'static str,
}

const RULES: [Rule; 4] = [
    Rule { key: "cpu-load", threshold: 90.0, release: 75.0, samples: 3, cooldown_ms: 10 * MINUTE, severity: "warning" },
    Rule { key: "cpu-temp", threshold: 88.0, release: 80.0, samples: 2, cooldown_ms: 15 * MINUTE, severity: "warning" },
    Rule { key: "memory", threshold: 92.0, release: 85.0, samples: 3, cooldown_ms: 10 * MINUTE, severity: "warning" },
    Rule { key: "disk", threshold: 95.0, release: 92.0, samples: 2, cooldown_ms: 6 * HOUR, severity: "critical" },
];

#[derive(Default)]
struct RuleState {
    count: u32,
    latched: bool,
    last_event_at: Option<u64>,
}

pub struct HealthEventMonitor {
    language_zh: bool,
    gap_reset_ms: u64,
    last_snapshot_at: u64,
    sequence: u64,
    state: Vec<RuleState>,
}

impl HealthEventMonitor {
    pub fn new(language_zh: bool, gap_reset_ms: u64) -> Self {
        Self {
            language_zh,
            gap_reset_ms,
            last_snapshot_at: 0,
            sequence: 0,
            state: (0..RULES.len()).map(|_| RuleState::default()).collect(),
        }
    }

    pub fn reset(&mut self) {
        for item in &mut self.state {
            item.count = 0;
            item.latched = false;
        }
        self.last_snapshot_at = 0;
    }

    pub fn ingest(&mut self, snapshot: &Snapshot, now: u64) -> Vec<Event> {
        if snapshot.source != "live" {
            return Vec::new();
        }
        if self.last_snapshot_at != 0 && now.saturating_sub(self.last_snapshot_at) > self.gap_reset_ms {
            self.reset();
        }
        self.last_snapshot_at = now;
        let mut events = Vec::new();
        for (index, rule) in RULES.iter().enumerate() {
            let state = &mut self.state[index];
            let value = match rule.key {
                "cpu-load" => Some(snapshot.metrics.cpu_load),
                "cpu-temp" => snapshot.metrics.cpu_temp,
                "memory" => Some(snapshot.metrics.mem_used_pct),
                "disk" => snapshot.metrics.disk_used_pct,
                _ => None,
            };
            let Some(value) = value.filter(|value| value.is_finite()) else {
                state.count = 0;
                state.latched = false;
                continue;
            };
            if value < rule.release {
                state.count = 0;
                state.latched = false;
                continue;
            }
            if value < rule.threshold {
                if !state.latched {
                    state.count = 0;
                }
                continue;
            }
            if state.latched {
                continue;
            }
            state.count += 1;
            if state.count < rule.samples {
                continue;
            }
            if let Some(last) = state.last_event_at {
                if now.saturating_sub(last) < rule.cooldown_ms {
                    continue;
                }
            }
            state.latched = true;
            state.last_event_at = Some(now);
            let shown = (value * 10.0).round() / 10.0;
            self.sequence += 1;
            let (title, body) = describe(rule.key, shown, rule.samples, self.language_zh);
            events.push(Event {
                id: format!("local-health-{}-{}-{}", rule.key, base36(now), base36(self.sequence)),
                ts: now,
                bucket: "security".to_owned(),
                app: "CLT Monitor".to_owned(),
                title: title.chars().take(240).collect(),
                body: body.chars().take(600).collect(),
                severity: rule.severity.to_owned(),
            });
        }
        events
    }
}

fn number(value: f64) -> String {
    if (value.fract()).abs() < 1e-9 {
        format!("{value:.0}")
    } else {
        let text = format!("{value:.1}");
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

fn describe(key: &str, value: f64, sample_count: u32, zh: bool) -> (String, String) {
    let shown = number(value);
    if zh {
        match key {
            "cpu-load" => (
                format!("CPU 持续高负载 · {shown}%"),
                format!("连续 {sample_count} 个采样高于 90% 阈值。"),
            ),
            "cpu-temp" => (
                format!("CPU 温度偏高 · {shown}°C"),
                format!("连续 {sample_count} 个采样达到 88°C 阈值。"),
            ),
            "memory" => (
                format!("内存占用过高 · {shown}%"),
                format!("连续 {sample_count} 个采样高于 92% 阈值。"),
            ),
            _ => (
                format!("磁盘剩余空间不足 · 已用 {shown}%"),
                format!("连续 {sample_count} 个采样达到 95% 已用阈值。"),
            ),
        }
    } else {
        match key {
            "cpu-load" => (
                format!("Sustained CPU load · {shown}%"),
                format!("{sample_count} consecutive samples above the 90% threshold."),
            ),
            "cpu-temp" => (
                format!("High CPU temperature · {shown}°C"),
                format!("{sample_count} consecutive samples at or above 88°C."),
            ),
            "memory" => (
                format!("High memory usage · {shown}%"),
                format!("{sample_count} consecutive samples above the 92% threshold."),
            ),
            _ => (
                format!("Low disk space · {shown}% used"),
                format!("{sample_count} consecutive samples at or above 95% used."),
            ),
        }
    }
}

fn base36(mut value: u64) -> String {
    if value == 0 {
        return "0".to_owned();
    }
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::{HostInfo, Metrics, NetworkInfo};

    fn live(cpu_load: f64, cpu_temp: Option<f64>, mem: f64, disk: Option<f64>) -> Snapshot {
        Snapshot {
            ts: 0,
            source: "live".to_owned(),
            host: HostInfo::default(),
            metrics: Metrics { cpu_load, cpu_temp, mem_used_pct: mem, disk_used_pct: disk, ..Metrics::default() },
            processes: Vec::new(),
            network: NetworkInfo::default(),
            active_window: None,
        }
    }

    #[test]
    fn sustained_alerts_latch_and_ignore_simulated_snapshots() {
        let mut monitor = HealthEventMonitor::new(true, 60_000);
        let mut simulated = live(99.0, None, 0.0, None);
        simulated.source = "sim".to_owned();
        assert!(monitor.ingest(&simulated, 100_000).is_empty());
        assert!(monitor.ingest(&live(95.0, None, 0.0, None), 100_000).is_empty());
        assert!(monitor.ingest(&live(96.0, None, 0.0, None), 102_000).is_empty());
        let events = monitor.ingest(&live(95.0, None, 0.0, None), 104_000);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].bucket, "security");
        assert_eq!(events[0].app, "CLT Monitor");
        assert_eq!(events[0].severity, "warning");
        assert_eq!(events[0].title, "CPU 持续高负载 · 95%");
        assert_eq!(events[0].body, "连续 3 个采样高于 90% 阈值。");
        assert_eq!(events[0].ts, 104_000);
        assert!(events[0].id.starts_with("local-health-cpu-load-"));
        assert!(monitor.ingest(&live(99.0, None, 0.0, None), 106_000).is_empty());
        monitor.ingest(&live(60.0, None, 0.0, None), 108_000);
        assert!(monitor.ingest(&live(99.0, None, 0.0, None), 110_000).is_empty());
        assert!(monitor.ingest(&live(99.0, None, 0.0, None), 112_000).is_empty());
        assert!(monitor.ingest(&live(99.0, None, 0.0, None), 114_000).is_empty());

        let mixed = live(0.0, Some(89.0), 93.0, Some(96.0));
        assert!(monitor.ingest(&mixed, 116_000).is_empty());
        let two = monitor.ingest(&mixed, 118_000);
        assert_eq!(two.len(), 2);
        assert_eq!(two[0].title, "CPU 温度偏高 · 89°C");
        assert_eq!(two[0].severity, "warning");
        assert_eq!(two[1].title, "磁盘剩余空间不足 · 已用 96%");
        assert_eq!(two[1].severity, "critical");
        let memory = monitor.ingest(&mixed, 120_000);
        assert_eq!(memory.len(), 1);
        assert_eq!(memory[0].title, "内存占用过高 · 93%");
        assert!(two.iter().chain(memory.iter()).all(|event| event.bucket == "security"));
    }

    #[test]
    fn telemetry_gap_resets_partial_counts_and_cooldown_controls_repeats() {
        let mut monitor = HealthEventMonitor::new(false, 60_000);
        let high = live(96.0, None, 0.0, None);
        assert!(monitor.ingest(&high, 1_000).is_empty());
        assert!(monitor.ingest(&high, 3_000).is_empty());
        assert!(monitor.ingest(&high, 70_000).is_empty());
        assert!(monitor.ingest(&high, 72_000).is_empty());
        let first = monitor.ingest(&high, 74_000);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].title, "Sustained CPU load · 96%");
        assert_eq!(first[0].body, "3 consecutive samples above the 90% threshold.");
        monitor.ingest(&live(60.0, None, 0.0, None), 76_000);
        let mut fired_at = 0;
        for ts in (500_000..=1_200_000).step_by(2_000) {
            if !monitor.ingest(&high, ts).is_empty() {
                fired_at = ts;
                break;
            }
        }
        assert_eq!(fired_at, 674_000);
    }
}

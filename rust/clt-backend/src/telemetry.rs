use std::collections::VecDeque;
use std::net::ToSocketAddrs;
use std::net::UdpSocket;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sysinfo::{Disks, Gpus, Pid, ProcessesToUpdate, System};

use crate::win_net::{self, IfCounters, InterfaceEnv, SocketStats};
use crate::win_perf::PerfSampler;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub hostname: String,
    pub os: String,
    pub arch: String,
    pub uptime_sec: u64,
    pub cpu_model: String,
    pub cores: u32,
    pub threads: u32,
    pub total_mem_bytes: u64,
    pub gpu_model: String,
    pub gpu_mem_bytes: Option<u64>,
    pub disk_label: String,
    pub account: String,
    pub ip: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub cpu_load: f64,
    /// Per-logical-processor instantaneous load, in the order reported by Windows.
    #[serde(default)]
    pub cpu_core_loads: Vec<f64>,
    pub cpu_temp: Option<f64>,
    pub cpu_freq_ghz: Option<f64>,
    pub gpu_load: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_vram_used_pct: Option<f64>,
    pub mem_used_pct: f64,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub disk_used_pct: Option<f64>,
    pub disk_used_bytes: Option<u64>,
    pub disk_total_bytes: Option<u64>,
    pub disk_read_bps: f64,
    pub disk_write_bps: f64,
    pub net_down_bps: f64,
    pub net_up_bps: f64,
    pub net_latency_ms: Option<f64>,
    pub net_jitter_ms: Option<f64>,
    pub battery_pct: Option<f64>,
    pub process_count: u32,
    pub port_count: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
    pub mem_pct: f64,
    pub mem_mb: f64,
    pub path: String,
    pub started_at: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortInfo {
    pub port: u16,
    pub proto: String,
    pub count: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    pub iface: String,
    pub mode: String,
    pub detail: String,
    pub ports: Vec<PortInfo>,
    pub adapter: String,
    pub ipv4: String,
    pub prefix_length: Option<u32>,
    pub gateway: String,
    pub dns: Vec<String>,
    pub link_speed_mbps: Option<f64>,
    pub link_status: String,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_packets: u64,
    pub tx_packets: u64,
    pub rx_pps: f64,
    pub tx_pps: f64,
    pub rx_errors: u64,
    pub tx_errors: u64,
    pub rx_dropped: u64,
    pub tx_dropped: u64,
    pub util_pct: Option<f64>,
    pub loss_pct: Option<f64>,
    pub latency_min_ms: Option<f64>,
    pub latency_avg_ms: Option<f64>,
    pub latency_max_ms: Option<f64>,
    pub latency_target: String,
    pub tcp_connections: u64,
    pub tcp_established: u64,
    pub tcp_listen: u64,
    pub tcp_time_wait: u64,
    pub tcp_other: u64,
    pub udp_endpoints: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWindow {
    pub app: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub ts: u64,
    pub source: String,
    pub host: HostInfo,
    pub metrics: Metrics,
    pub processes: Vec<ProcessInfo>,
    pub network: NetworkInfo,
    pub active_window: Option<ActiveWindow>,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn local_ip() -> String {
    // Connecting a UDP socket does not send a packet, but it selects the
    // interface Windows would use for the default route.
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else { return String::new() };
    if socket.connect("8.8.8.8:80").is_err() {
        return String::new();
    }
    socket.local_addr().map(|addr| addr.ip().to_string()).unwrap_or_default()
}

pub struct TelemetryCollector {
    system: System,
    disks: Disks,
    gpus: Option<Gpus>,
    perf: Option<PerfSampler>,
    amd_temp: Option<crate::amd_temp::AmdTempCache>,
    net_env: InterfaceEnv,
    net_prev: Option<(Instant, IfCounters)>,
    sockets: SocketStats,
    latency_host: String,
    latency_samples: VecDeque<f64>,
    latency_results: VecDeque<bool>,
    latency_current: Option<f64>,
    latency_jitter: Option<f64>,
    tick: u64,
    static_host: HostInfo,
}

impl TelemetryCollector {
    pub fn new(latency_host: &str) -> Self {
        let mut system = System::new_all().expect("sysinfo initialization");
        system.refresh_memory();
        system.refresh_cpu_usage();
        system.refresh_processes(ProcessesToUpdate::All, true);
        let disks = Disks::new_with_refreshed_list().expect("disk enumeration");
        let mut gpus = Gpus::new_with_refreshed_list().ok();
        if let Some(gpus) = gpus.as_mut() {
            gpus.refresh(true);
        }
        let net_env = win_net::interface_env();
        let perf = PerfSampler::new();
        let amd_temp = crate::amd_temp::spawn_sampler();
        let net_prev = net_env.index.and_then(win_net::if_counters).map(|counters| (Instant::now(), counters));
        let sockets = win_net::socket_stats();
        let mut static_host = HostInfo {
            hostname: System::host_name().unwrap_or_default(),
            os: System::long_os_version().unwrap_or_else(|_| "Windows".to_owned()),
            arch: std::env::consts::ARCH.to_owned(),
            cpu_model: system.cpus().first().map(|cpu| cpu.brand().to_owned()).unwrap_or_default(),
            cores: System::physical_core_count().unwrap_or(0) as u32,
            threads: system.cpus().len() as u32,
            total_mem_bytes: system.total_memory(),
            disk_label: std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_owned()),
            account: std::env::var("USERNAME").unwrap_or_default(),
            ip: if net_env.ipv4.is_empty() { local_ip() } else { net_env.ipv4.clone() },
            ..HostInfo::default()
        };
        if let Some((name, mem)) = gpu_from_registry() {
            static_host.gpu_model = name;
            static_host.gpu_mem_bytes = mem;
        }
        if static_host.gpu_mem_bytes.is_none() {
            static_host.gpu_mem_bytes = gpus.as_ref().and_then(|list| list.iter().filter_map(|gpu| gpu.total_memory()).max());
        }
        Self {
            system,
            disks,
            gpus,
            perf,
            amd_temp,
            net_env,
            net_prev,
            sockets,
            latency_host: latency_host.to_owned(),
            latency_samples: VecDeque::new(),
            latency_results: VecDeque::new(),
            latency_current: None,
            latency_jitter: None,
            tick: 0,
            static_host,
        }
    }

    pub fn sample(&mut self) -> Snapshot {
        self.tick = self.tick.saturating_add(1);
        self.system.refresh_memory();
        self.system.refresh_cpu_usage();
        self.system.refresh_processes(ProcessesToUpdate::All, true);
        self.disks.refresh(true);
        if let Some(gpus) = self.gpus.as_mut() {
            gpus.refresh(true);
        }
        let perf = self.perf.as_mut().map(PerfSampler::sample).unwrap_or_default();
        if self.tick % 20 == 0 {
            let fresh = win_net::interface_env();
            if fresh.index != self.net_env.index {
                self.net_prev = fresh.index.and_then(win_net::if_counters).map(|counters| (Instant::now(), counters));
            }
            self.net_env = fresh;
        }
        if self.tick % 6 == 0 {
            self.sockets = win_net::socket_stats();
        }

        let total_mem = self.system.total_memory().max(1);
        let used_mem = self.system.used_memory();
        let cpu_load = if self.system.cpus().is_empty() {
            0.0
        } else {
            (self.system.cpus().iter().map(|cpu| cpu.usage() as f64).sum::<f64>()
                / self.system.cpus().len() as f64)
                .clamp(0.0, 100.0)
        };
        let freq = self.system.cpus().first().map(|cpu| cpu.frequency() as f64 / 1000.0).filter(|v| *v > 0.0);
        let cpu_core_loads: Vec<f64> = self
            .system
            .cpus()
            .iter()
            .take(64)
            .map(|cpu| (cpu.usage() as f64).clamp(0.0, 100.0))
            .collect();

        let (disk_used, disk_total) = self
            .disks
            .iter()
            .find(|disk| disk.mount_point().to_string_lossy().to_uppercase().starts_with("C:"))
            .or_else(|| self.disks.first())
            .map(|disk| {
                let total = disk.total_space();
                (total.saturating_sub(disk.available_space()), total)
            })
            .unwrap_or((0, 0));

        let now = Instant::now();
        let counters = self.net_env.index.and_then(win_net::if_counters).unwrap_or_default();
        let rx_bytes = counters.rx_bytes;
        let tx_bytes = counters.tx_bytes;
        let rx_packets = counters.rx_packets;
        let tx_packets = counters.tx_packets;
        let mut rx_pps = 0.0;
        let mut tx_pps = 0.0;
        let mut net_down_bps = 0.0;
        let mut net_up_bps = 0.0;
        if let Some((at, prev)) = self.net_prev {
            let elapsed = now.duration_since(at).as_secs_f64();
            if elapsed > 0.05 {
                net_down_bps = (rx_bytes.saturating_sub(prev.rx_bytes) as f64 / elapsed).max(0.0);
                net_up_bps = (tx_bytes.saturating_sub(prev.tx_bytes) as f64 / elapsed).max(0.0);
                rx_pps = (rx_packets.saturating_sub(prev.rx_packets) as f64 / elapsed).max(0.0);
                tx_pps = (tx_packets.saturating_sub(prev.tx_packets) as f64 / elapsed).max(0.0);
            }
        }
        self.net_prev = Some((now, counters));

        let (latency, jitter, lat_min, lat_avg, lat_max, loss_pct, latency_target) = self.sample_latency();

        let mut processes: Vec<ProcessInfo> = self
            .system
            .processes()
            .iter()
            .map(|(pid, proc_)| ProcessInfo {
                pid: pid.as_u32(),
                name: normalize_process_name(&proc_.name().to_string_lossy()),
                cpu: (proc_.cpu_usage() as f64).clamp(0.0, 100.0),
                mem_pct: (proc_.memory() as f64 / total_mem as f64 * 100.0).clamp(0.0, 100.0),
                mem_mb: proc_.memory() as f64 / 1024.0 / 1024.0,
                path: proc_.exe().map(|path| path.to_string_lossy().to_string()).unwrap_or_default(),
                started_at: (proc_.start_time() > 0).then(|| proc_.start_time().saturating_mul(1000)),
            })
            .collect();
        processes.sort_by(|a, b| b.cpu.partial_cmp(&a.cpu).unwrap_or(std::cmp::Ordering::Equal));
        // The dense 64-channel live preset can bind up to 40 distinct process
        // ranks. The protocol sanitizer and UI already accept 40 rows.
        processes.truncate(40);

        let active_window = active_window(&self.system);
        let host = HostInfo {
            uptime_sec: System::uptime().unwrap_or(0),
            total_mem_bytes: total_mem,
            ..self.static_host.clone()
        };
        let iface_text = if self.net_env.description != self.net_env.alias && !self.net_env.description.is_empty() {
            format!("{} - {}", self.net_env.alias, self.net_env.description)
        } else {
            self.net_env.alias.clone()
        };
        let util_pct = self.net_env.link_speed_mbps.filter(|speed| *speed > 0.0).map(|speed| {
            ((net_down_bps.max(net_up_bps) / (speed * 125_000.0) * 100.0) as f64).clamp(0.0, 100.0)
        });
        let network = NetworkInfo {
            iface: iface_text,
            mode: self.net_env.mode.clone(),
            detail: self.net_env.detail.clone(),
            ports: self
                .sockets
                .ports
                .iter()
                .map(|(port, proto, count)| PortInfo { port: *port, proto: (*proto).to_owned(), count: *count })
                .collect(),
            adapter: self.net_env.description.clone(),
            ipv4: self.net_env.ipv4.clone(),
            prefix_length: self.net_env.prefix_length,
            gateway: self.net_env.gateway.clone(),
            dns: self.net_env.dns.clone(),
            link_speed_mbps: self.net_env.link_speed_mbps,
            link_status: self.net_env.link_status.clone(),
            rx_bytes,
            tx_bytes,
            rx_packets,
            tx_packets,
            rx_pps,
            tx_pps,
            rx_errors: counters.rx_errors,
            tx_errors: counters.tx_errors,
            rx_dropped: counters.rx_dropped,
            tx_dropped: counters.tx_dropped,
            util_pct,
            loss_pct,
            latency_min_ms: lat_min,
            latency_avg_ms: lat_avg,
            latency_max_ms: lat_max,
            latency_target,
            tcp_connections: self.sockets.tcp_connections,
            tcp_established: self.sockets.tcp_established,
            tcp_listen: self.sockets.tcp_listen,
            tcp_time_wait: self.sockets.tcp_time_wait,
            tcp_other: self.sockets.tcp_other,
            udp_endpoints: self.sockets.udp_endpoints,
        };
        let (gpu_load, gpu_vram_used_pct) = self.gpus.as_ref().map(|gpus| {
            let load = gpus.iter().filter_map(|gpu| gpu.usage()).map(f64::from).reduce(f64::max);
            let vram = gpus
                .iter()
                .filter_map(|gpu| Some((gpu.used_memory()? as f64 / gpu.total_memory()?.max(1) as f64) * 100.0))
                .reduce(f64::max)
                .map(|value| value.clamp(0.0, 100.0));
            (load, vram)
        }).unwrap_or((None, None));
        let gpu_total = self.static_host.gpu_mem_bytes.or_else(|| {
            self.gpus
                .as_ref()
                .and_then(|gpus| gpus.iter().filter_map(|gpu| gpu.total_memory()).max())
        });
        let gpu_vram_used_pct = perf
            .gpu_dedicated_bytes
            .and_then(|used| gpu_total.filter(|total| *total > 0).map(|total| (used as f64 / total as f64 * 100.0).clamp(0.0, 100.0)))
            .or(gpu_vram_used_pct);
        let cpu_temp = self.amd_temp.as_ref().and_then(crate::amd_temp::AmdTempCache::current);

        Snapshot {
            ts: now_ms(),
            source: "live".to_owned(),
            host,
            metrics: Metrics {
                cpu_load,
                cpu_core_loads,
                cpu_temp,
                cpu_freq_ghz: freq,
                mem_used_pct: (used_mem as f64 / total_mem as f64 * 100.0).clamp(0.0, 100.0),
                mem_used_bytes: used_mem,
                mem_total_bytes: total_mem,
                gpu_load,
                gpu_vram_used_pct,
                disk_used_pct: (disk_total > 0).then_some(disk_used as f64 / disk_total as f64 * 100.0),
                disk_used_bytes: (disk_total > 0).then_some(disk_used),
                disk_total_bytes: (disk_total > 0).then_some(disk_total),
                disk_read_bps: perf.disk_read_bps,
                disk_write_bps: perf.disk_write_bps,
                net_down_bps,
                net_up_bps,
                net_latency_ms: latency,
                net_jitter_ms: jitter,
                battery_pct: battery_pct(),
                process_count: self.system.processes().len() as u32,
                port_count: self.sockets.port_count,
                ..Metrics::default()
            },
            processes,
            network,
            active_window,
        }
    }

    fn sample_latency(&mut self) -> (Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, String) {
        let target = if self.latency_host == "auto" {
            self.net_env.gateway.clone()
        } else if self.latency_host == "none" {
            String::new()
        } else {
            self.latency_host.clone()
        };
        if target.is_empty() {
            self.latency_samples.clear();
            self.latency_results.clear();
            self.latency_current = None;
            self.latency_jitter = None;
            return (None, None, None, None, None, None, String::new());
        }
        let ip = target.parse::<std::net::Ipv4Addr>().ok().or_else(|| {
            (target.as_str(), 80u16)
                .to_socket_addrs()
                .ok()
                .and_then(|mut addrs| addrs.find_map(|addr| match addr.ip() {
                    std::net::IpAddr::V4(v4) => Some(v4),
                    std::net::IpAddr::V6(_) => None,
                }))
        });
        let mut success = false;
        let mut current = None;
        if self.tick % 2 == 1 {
            if let Some(ip) = ip {
                if let Some(ms) = win_net::ping_ipv4(ip, 1000) {
                    success = true;
                    current = Some(ms);
                    self.latency_samples.push_back(ms);
                    while self.latency_samples.len() > 8 {
                        self.latency_samples.pop_front();
                    }
                }
            }
            self.latency_results.push_back(success);
            while self.latency_results.len() > 16 {
                self.latency_results.pop_front();
            }
            self.latency_current = current;
        }
        let lat_min = self.latency_samples.iter().copied().reduce(f64::min);
        let lat_max = self.latency_samples.iter().copied().reduce(f64::max);
        let lat_avg = if self.latency_samples.is_empty() {
            None
        } else {
            Some(self.latency_samples.iter().sum::<f64>() / self.latency_samples.len() as f64)
        };
        if self.tick % 2 == 1 {
            self.latency_jitter = if self.latency_current.is_some() {
                lat_avg.map(|mean| {
                    if self.latency_samples.len() >= 2 {
                        (self.latency_samples.iter().map(|value| (value - mean).powi(2)).sum::<f64>()
                            / self.latency_samples.len() as f64)
                            .sqrt()
                    } else {
                        0.0
                    }
                })
            } else {
                None
            };
        }
        let loss = if self.latency_results.is_empty() {
            None
        } else {
            let lost = self.latency_results.iter().filter(|ok| !**ok).count();
            Some(lost as f64 / self.latency_results.len() as f64 * 100.0)
        };
        (self.latency_current, self.latency_jitter, lat_min, lat_avg, lat_max, loss, target)
    }
}

fn battery_pct() -> Option<f64> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        let mut status = SYSTEM_POWER_STATUS::default();
        if GetSystemPowerStatus(&mut status).is_err() {
            return None;
        }
        if status.BatteryFlag & 128 != 0 || status.BatteryLifePercent == 255 {
            return None;
        }
        Some(status.BatteryLifePercent as f64)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn normalize_process_name(name: &str) -> String {
    let trimmed = name.trim().trim_end_matches('\0');
    if trimmed.len() > 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case(".exe") {
        trimmed[..trimmed.len() - 4].to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn active_window(system: &System) -> Option<ActiveWindow> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        };
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return None;
        }
        let mut buffer = vec![0u16; len as usize + 1];
        let copied = GetWindowTextW(hwnd, &mut buffer);
        if copied <= 0 {
            return None;
        }
        let title = String::from_utf16_lossy(&buffer[..copied as usize]);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let app = system
            .process(Pid::from_u32(pid))
            .map(|proc_| normalize_process_name(&proc_.name().to_string_lossy()))
            .unwrap_or_default();
        if app.is_empty() || title.trim().is_empty() {
            return None;
        }
        Some(ActiveWindow { app, title })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn gpu_from_registry() -> Option<(String, Option<u64>)> {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let root = hklm
            .open_subkey("SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}")
            .ok()?;
        let mut fallback: Option<(String, Option<u64>)> = None;
        for name in root.enum_keys().flatten() {
            if !name.starts_with("0000") {
                continue;
            }
            let Ok(key) = root.open_subkey(&name) else { continue };
            let Ok(desc) = key.get_value::<String, _>("DriverDesc") else { continue };
            if desc.trim().is_empty() {
                continue;
            }
            let memory = key
                .get_raw_value("HardwareInformation.qwMemorySize")
                .ok()
                .map(|value| value.bytes)
                .and_then(|bytes| {
                    if bytes.len() >= 8 {
                        Some(u64::from_le_bytes(bytes[..8].try_into().ok()?))
                    } else if bytes.len() >= 4 {
                        Some(u32::from_le_bytes(bytes[..4].try_into().ok()?) as u64)
                    } else {
                        None
                    }
                });
            if desc.contains("NVIDIA") || desc.contains("GeForce") || desc.contains("RTX") || desc.contains("GTX") || desc.contains("Radeon") || desc.contains("Arc") {
                return Some((desc, memory));
            }
            if fallback.is_none() {
                fallback = Some((desc, memory));
            }
        }
        fallback
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn wait_for_cpu_sample(duration: Duration) {
    std::thread::sleep(duration);
}

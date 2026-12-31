//! Windows network helpers used by the native telemetry collector.
//!
//! These are direct IP Helper / registry calls rather than shelling out to
//! PowerShell. The module is deliberately small so it can be replaced or
//! extended without touching the WebSocket protocol layer.

use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs};

#[derive(Debug, Clone, Default)]
pub struct InterfaceEnv {
    pub index: Option<u32>,
    pub alias: String,
    pub description: String,
    pub ipv4: String,
    pub prefix_length: Option<u32>,
    pub gateway: String,
    pub dns: Vec<String>,
    pub link_speed_mbps: Option<f64>,
    pub link_status: String,
    pub mode: String,
    pub detail: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProxyInfo {
    pub env_http: Option<String>,
    pub env_https: Option<String>,
    pub env_all: Option<String>,
    pub env_no_proxy: Option<String>,
    pub wininet_enabled: bool,
    pub wininet_server: String,
    pub auto_config_url: String,
}

#[derive(Debug, Clone, Default)]
pub struct AdapterInfo {
    pub name: String,
    pub description: String,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
    pub gateway: String,
    pub tunnel: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct IfCounters {
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_packets: u64,
    pub tx_packets: u64,
    pub rx_errors: u64,
    pub tx_errors: u64,
    pub rx_dropped: u64,
    pub tx_dropped: u64,
}

#[derive(Debug, Clone, Default)]
pub struct SocketStats {
    pub tcp_connections: u64,
    pub tcp_established: u64,
    pub tcp_listen: u64,
    pub tcp_time_wait: u64,
    pub tcp_other: u64,
    pub udp_endpoints: u64,
    pub ports: Vec<(u16, &'static str, u32)>,
    pub port_count: Option<u32>,
}

pub fn interface_env() -> InterfaceEnv {
    #[cfg(windows)]
    {
        // default-net's default-interface helper selects the adapter by
        // opening a UDP route probe (1.1.1.1). Some restricted/offline desktop
        // sessions reject that probe even while a real default route exists.
        // Fall back to the adapter list and prefer one that has both an IPv4
        // address and a gateway.
        let iface = default_net::get_default_interface().ok().or_else(|| {
            let mut interfaces = default_net::get_interfaces();
            if let Some(local) = local_ipv4() {
                if let Some(found) = interfaces
                    .iter()
                    .find(|iface| iface.ipv4.iter().any(|net| net.addr == local))
                    .cloned()
                {
                    return Some(found);
                }
            }
            if let Some(index) = interfaces.iter().position(|iface| iface.gateway.is_some() && !iface.ipv4.is_empty()) {
                return Some(interfaces.remove(index));
            }
            interfaces.into_iter().find(|iface| !iface.ipv4.is_empty())
        });
        let Some(iface) = iface else {
            return InterfaceEnv { mode: "offline".to_owned(), ..InterfaceEnv::default() };
        };
        let alias = iface.friendly_name.clone().unwrap_or_else(|| iface.name.clone());
        let description = iface
            .description
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| alias.clone());
        let ipv4 = iface.ipv4.first();
        let gateway = iface.gateway.as_ref().map(|gw| gw.ip_addr.to_string()).unwrap_or_default();
        let speed = iface.transmit_speed.or(iface.receive_speed).map(|bps| bps as f64 / 1_000_000.0);
        let iface_row = iface.index;
        let (link_speed_mbps, link_status) = if_counters_and_link(iface_row)
            .map(|(_, speed_bps, status)| {
                (
                    if speed_bps > 0 { Some(speed_bps as f64 / 1_000_000.0) } else { speed },
                    status,
                )
            })
            .unwrap_or((speed, String::new()));
        let mode = route_mode(!gateway.is_empty(), &format!("{alias} {description}"));
        let detail = if mode == "vpn" { alias.clone() } else { gateway.clone() };
        InterfaceEnv {
            index: Some(iface_row),
            alias,
            description,
            ipv4: ipv4.map(|net| net.addr.to_string()).unwrap_or_default(),
            prefix_length: ipv4.map(|net| net.prefix_len as u32),
            gateway,
            dns: dns_servers(),
            link_speed_mbps,
            link_status,
            mode,
            detail,
        }
    }
    #[cfg(not(windows))]
    {
        InterfaceEnv::default()
    }
}

fn local_ipv4() -> Option<std::net::Ipv4Addr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) => Some(ip),
        std::net::IpAddr::V6(_) => None,
    }
}

/// Parse one proxy value for display. Credentials and long opaque values are
/// removed because inspection results can be shown on a desktop wallpaper.
fn sanitize_proxy_value(value: &str) -> String {
    let mut text = value.trim().to_owned();
    if let Some(scheme_end) = text.find("://") {
        let authority_start = scheme_end + 3;
        if let Some(at) = text[authority_start..].rfind('@') {
            text.replace_range(authority_start..authority_start + at + 1, "***@");
        }
    }
    text.chars().take(180).collect()
}

fn env_proxy(names: &[&str]) -> Option<String> {
    for name in names {
        if let Ok(value) = std::env::var(name) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(sanitize_proxy_value(trimmed));
            }
        }
    }
    None
}

/// Read the explicit proxy switches that influence common desktop apps.
/// WinHTTP/auto-detect/PAC discovery are intentionally not executed here.
pub fn proxy_info() -> ProxyInfo {
    let mut info = ProxyInfo {
        env_http: env_proxy(&["HTTP_PROXY", "http_proxy"]),
        env_https: env_proxy(&["HTTPS_PROXY", "https_proxy"]),
        env_all: env_proxy(&["ALL_PROXY", "all_proxy"]),
        env_no_proxy: env_proxy(&["NO_PROXY", "no_proxy"]),
        ..ProxyInfo::default()
    };
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings") {
            info.wininet_enabled = key.get_value::<u32, _>("ProxyEnable").map(|value| value == 1).unwrap_or(false);
            info.wininet_server = key
                .get_value::<String, _>("ProxyServer")
                .map(|value| sanitize_proxy_value(&value))
                .unwrap_or_default();
            info.auto_config_url = key
                .get_value::<String, _>("AutoConfigURL")
                .map(|value| sanitize_proxy_value(&value))
                .unwrap_or_default();
        }
    }
    info
}

/// Human-readable tunnel/VPN/proxy adapter detection. This is only a signal:
/// some accelerators use WFP/per-process hooks and create no adapter at all.
pub fn looks_like_tunnel(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "vpn", "wireguard", "wintun", "tunnel", "tailscale", "zerotier", "openvpn",
        "tap-windows", "clash", "mihomo", "sing-box", "proxy", "warp", "accelerator",
        "加速器", "加速", "xunyou", "leigod", "uu booster",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

#[cfg(not(windows))]
fn default_net_adapters() -> Vec<AdapterInfo> {
    default_net::get_interfaces()
        .into_iter()
        .filter_map(|iface| {
            let name = iface.friendly_name.clone().unwrap_or_else(|| iface.name.clone());
            let description = iface.description.clone().unwrap_or_default();
            let ipv4: Vec<String> = iface.ipv4.iter().map(|net| net.addr.to_string()).collect();
            let ipv6: Vec<String> = iface.ipv6.iter().map(|net| net.addr.to_string()).collect();
            let gateway = iface.gateway.as_ref().map(|gw| gw.ip_addr.to_string()).unwrap_or_default();
            let tunnel = looks_like_tunnel(&format!("{name} {description}"));
            if ipv4.is_empty() && ipv6.is_empty() && gateway.is_empty() && !tunnel {
                return None;
            }
            Some(AdapterInfo { name, description, ipv4, ipv6, gateway, tunnel })
        })
        .collect()
}

#[cfg(windows)]
unsafe fn wide_to_string(ptr: *const u16) -> String {
    unsafe {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while len < 512 && *ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }
}

#[cfg(windows)]
unsafe fn sockaddr_ip(ptr: *const u8) -> Option<IpAddr> {
    unsafe {
        if ptr.is_null() {
            return None;
        }
        let family = u16::from_ne_bytes([*ptr, *ptr.add(1)]);
        match family {
            2 => Some(IpAddr::V4(std::net::Ipv4Addr::new(
                *ptr.add(4),
                *ptr.add(5),
                *ptr.add(6),
                *ptr.add(7),
            ))),
            23 => {
                let mut octets = [0u8; 16];
                for (index, value) in octets.iter_mut().enumerate() {
                    *value = *ptr.add(8 + index);
                }
                Some(IpAddr::V6(std::net::Ipv6Addr::from(octets)))
            }
            _ => None,
        }
    }
}

#[cfg(windows)]
fn windows_adapters() -> Vec<AdapterInfo> {
    use windows::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::NetworkManagement::Ndis::NET_IF_OPER_STATUS_UP;
    let mut size = 2000u32;
    let mut buffer = vec![0u64; (size as usize + 7) / 8 + 1];
    let mut result;
    let mut tries = 0;
    loop {
        let mut actual = (buffer.len() * 8) as u32;
        result = unsafe {
            GetAdaptersAddresses(
                0,
                GAA_FLAG_INCLUDE_GATEWAYS,
                None,
                Some(buffer.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH),
                &mut actual,
            )
        };
        if result != ERROR_BUFFER_OVERFLOW.0 || tries >= 4 {
            break;
        }
        size = actual.max(2000);
        buffer = vec![0u64; (size as usize + 7) / 8 + 1];
        tries += 1;
    }
    if result != NO_ERROR.0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut current = buffer.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    unsafe {
        while !current.is_null() && out.len() < 20 {
            let iface = &*current;
            let name = wide_to_string(iface.FriendlyName.0);
            let description = wide_to_string(iface.Description.0);
            let up = iface.OperStatus.0 == NET_IF_OPER_STATUS_UP.0;
            let tunnel = looks_like_tunnel(&format!("{name} {description}"));
            if up || tunnel {
                let mut ipv4 = Vec::new();
                let mut ipv6 = Vec::new();
                let mut address = iface.FirstUnicastAddress;
                while !address.is_null() && ipv4.len() + ipv6.len() < 8 {
                    if let Some(ip) = sockaddr_ip((*address).Address.lpSockaddr as *const u8) {
                        match ip {
                            IpAddr::V4(value) => ipv4.push(value.to_string()),
                            IpAddr::V6(value) => ipv6.push(value.to_string()),
                        }
                    }
                    address = (*address).Next;
                }
                let mut gateway = String::new();
                let mut gateway_address = iface.FirstGatewayAddress;
                while !gateway_address.is_null() && gateway.is_empty() {
                    if let Some(IpAddr::V4(value)) = sockaddr_ip((*gateway_address).Address.lpSockaddr as *const u8) {
                        gateway = value.to_string();
                    }
                    gateway_address = (*gateway_address).Next;
                }
                if !name.is_empty() || !description.is_empty() {
                    out.push(AdapterInfo { name, description, ipv4, ipv6, gateway, tunnel });
                }
            }
            current = iface.Next;
        }
    }
    out
}

pub fn adapters() -> Vec<AdapterInfo> {
    #[cfg(windows)]
    let mut out = windows_adapters();
    #[cfg(not(windows))]
    let mut out = default_net_adapters();
    out.sort_by(|a, b| b.tunnel.cmp(&a.tunnel).then_with(|| a.name.cmp(&b.name)));
    out.truncate(10);
    out
}

/// Local source address selected by the OS route table for a target. A UDP
/// connect performs route selection without sending a packet.
pub fn route_source(target: &str) -> Option<String> {
    match target.parse::<IpAddr>().ok()? {
        IpAddr::V4(ip) => {
            let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
            socket.connect(SocketAddr::from((ip, 80))).ok()?;
            match socket.local_addr().ok()?.ip() {
                IpAddr::V4(local) => Some(local.to_string()),
                IpAddr::V6(_) => None,
            }
        }
        IpAddr::V6(ip) => {
            let socket = std::net::UdpSocket::bind("[::]:0").ok()?;
            socket.connect(SocketAddr::from((ip, 80))).ok()?;
            match socket.local_addr().ok()?.ip() {
                IpAddr::V6(local) => Some(local.to_string()),
                IpAddr::V4(_) => None,
            }
        }
    }
}

pub fn if_counters(index: u32) -> Option<IfCounters> {
    if_counters_and_link(index).map(|(counters, _, _)| counters)
}

#[cfg(windows)]
fn if_counters_and_link(index: u32) -> Option<(IfCounters, u64, String)> {
    use windows::Win32::NetworkManagement::IpHelper::{GetIfEntry2, MIB_IF_ROW2};
    unsafe {
        let mut row = MIB_IF_ROW2::default();
        row.InterfaceIndex = index;
        if GetIfEntry2(&mut row).0 != 0 {
            return None;
        }
        let counters = IfCounters {
            rx_bytes: row.InOctets,
            tx_bytes: row.OutOctets,
            rx_packets: row.InUcastPkts,
            tx_packets: row.OutUcastPkts,
            rx_errors: row.InErrors,
            tx_errors: row.OutErrors,
            rx_dropped: row.InDiscards,
            tx_dropped: row.OutDiscards,
        };
        let status = match row.OperStatus.0 {
            1 => "Up",
            2 => "Down",
            3 => "Testing",
            4 => "Unknown",
            5 => "Dormant",
            6 => "NotPresent",
            7 => "LowerLayerDown",
            _ => "Unknown",
        }
        .to_owned();
        Some((counters, row.TransmitLinkSpeed, status))
    }
}

#[cfg(not(windows))]
fn if_counters_and_link(_index: u32) -> Option<(IfCounters, u64, String)> {
    None
}

pub fn route_mode(has_gateway: bool, iface_text: &str) -> String {
    if !has_gateway {
        return "offline".to_owned();
    }
    if proxy_configured() {
        return "proxy".to_owned();
    }
    let text = iface_text.to_lowercase();
    if ["vpn", "wireguard", "tunnel", "tailscale", "zerotier", "openvpn", "wintun", "tap-windows", "clash", "mihomo", "sing-box", "proxy"]
        .iter()
        .any(|needle| text.contains(needle))
    {
        return "vpn".to_owned();
    }
    "direct".to_owned()
}

#[cfg(windows)]
fn proxy_configured() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings") else {
        return false;
    };
    let enabled = key.get_value::<u32, _>("ProxyEnable").map(|value| value == 1).unwrap_or(false);
    let pac = key.get_value::<String, _>("AutoConfigURL").map(|value| !value.trim().is_empty()).unwrap_or(false);
    enabled || pac
}

#[cfg(not(windows))]
fn proxy_configured() -> bool {
    false
}

pub fn dns_servers() -> Vec<String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::ERROR_BUFFER_OVERFLOW;
        use windows::Win32::NetworkManagement::IpHelper::{GetNetworkParams, FIXED_INFO_W2KSP1, IP_ADDR_STRING};
        let mut size = 0u32;
        let first = GetNetworkParams(None, &mut size);
        if first.0 != ERROR_BUFFER_OVERFLOW.0 || size == 0 {
            return Vec::new();
        }
        // FIXED_INFO contains pointers; u64 storage keeps the buffer aligned.
        let mut buffer = vec![0u64; (size as usize + 7) / 8 + 1];
        let mut actual = (buffer.len() * 8) as u32;
        let status = GetNetworkParams(Some(buffer.as_mut_ptr() as *mut FIXED_INFO_W2KSP1), &mut actual);
        if status.0 != 0 {
            return Vec::new();
        }
        let info = &*(buffer.as_ptr() as *const FIXED_INFO_W2KSP1);
        let mut out = Vec::new();
        let mut current: *const IP_ADDR_STRING = &info.DnsServerList;
        while !current.is_null() && out.len() < 4 {
            let node = &*current;
            let raw = &node.IpAddress.String;
            let end = raw.iter().position(|byte| *byte == 0).unwrap_or(raw.len());
            let bytes: Vec<u8> = raw[..end].iter().map(|byte| *byte as u8).collect();
            let value = String::from_utf8_lossy(&bytes).trim().to_owned();
            if !value.is_empty() && !out.contains(&value) {
                out.push(value);
            }
            current = node.Next;
        }
        out
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub fn socket_stats() -> SocketStats {
    #[cfg(windows)]
    {
        let mut stats = SocketStats::default();
        let mut ports = std::collections::BTreeMap::<(u16, &'static str), u32>::new();
        for row in tcp_rows_v4() {
            stats.tcp_connections += 1;
            match row.0 {
                2 => stats.tcp_listen += 1,
                5 => stats.tcp_established += 1,
                11 => stats.tcp_time_wait += 1,
                _ => stats.tcp_other += 1,
            }
            if row.1 > 0 {
                *ports.entry((row.1, "TCP")).or_insert(0) += 1;
            }
        }
        for row in tcp_rows_v6() {
            stats.tcp_connections += 1;
            match row.0 {
                2 => stats.tcp_listen += 1,
                5 => stats.tcp_established += 1,
                11 => stats.tcp_time_wait += 1,
                _ => stats.tcp_other += 1,
            }
            if row.1 > 0 {
                *ports.entry((row.1, "TCP")).or_insert(0) += 1;
            }
        }
        for row in udp_rows_v4() {
            stats.udp_endpoints += 1;
            if row > 0 {
                *ports.entry((row, "UDP")).or_insert(0) += 1;
            }
        }
        for row in udp_rows_v6() {
            stats.udp_endpoints += 1;
            if row > 0 {
                *ports.entry((row, "UDP")).or_insert(0) += 1;
            }
        }
        let mut sorted: Vec<(u16, &'static str, u32)> = ports.into_iter().map(|((port, proto), count)| (port, proto, count)).collect();
        sorted.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.cmp(b.1)).then_with(|| a.0.cmp(&b.0)));
        stats.port_count = Some(sorted.len() as u32);
        stats.ports = sorted.into_iter().take(8).collect();
        stats
    }
    #[cfg(not(windows))]
    {
        SocketStats::default()
    }
}

#[cfg(windows)]
unsafe fn extended_tcp_table(af: u32, out: &mut Vec<u32>) -> bool {
    use windows::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_ALL};
    let mut size = 0u32;
    let probe = unsafe { GetExtendedTcpTable(None, &mut size, false, af, TCP_TABLE_OWNER_PID_ALL, 0) };
    if size == 0 || probe != 122 {
        return false;
    }
    out.clear();
    out.resize((size as usize + 3) / 4 + 1, 0);
    let mut actual = (out.len() * 4) as u32;
    unsafe {
        GetExtendedTcpTable(
            Some(out.as_mut_ptr() as *mut core::ffi::c_void),
            &mut actual,
            false,
            af,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        ) == 0
    }
}

#[cfg(windows)]
unsafe fn extended_udp_table(af: u32, out: &mut Vec<u32>) -> bool {
    use windows::Win32::NetworkManagement::IpHelper::{GetExtendedUdpTable, UDP_TABLE_OWNER_PID};
    let mut size = 0u32;
    let probe = unsafe { GetExtendedUdpTable(None, &mut size, false, af, UDP_TABLE_OWNER_PID, 0) };
    if size == 0 || probe != 122 {
        return false;
    }
    out.clear();
    out.resize((size as usize + 3) / 4 + 1, 0);
    let mut actual = (out.len() * 4) as u32;
    unsafe {
        GetExtendedUdpTable(
            Some(out.as_mut_ptr() as *mut core::ffi::c_void),
            &mut actual,
            false,
            af,
            UDP_TABLE_OWNER_PID,
            0,
        ) == 0
    }
}

fn port_from_dword(value: u32) -> u16 {
    u16::from_be(value as u16)
}

#[cfg(windows)]
fn tcp_rows_v4() -> Vec<(u32, u16)> {
    use windows::Win32::NetworkManagement::IpHelper::MIB_TCPROW_OWNER_PID;
    let mut buffer = Vec::new();
    unsafe {
        if !extended_tcp_table(2, &mut buffer) {
            return Vec::new();
        }
        let count = *buffer.as_ptr() as usize;
        let rows = (buffer.as_ptr() as *const u8).add(4) as *const MIB_TCPROW_OWNER_PID;
        (0..count)
            .map(|i| {
                let row = std::ptr::read_unaligned(rows.add(i));
                (row.dwState, port_from_dword(row.dwLocalPort))
            })
            .collect()
    }
}

#[cfg(windows)]
fn tcp_rows_v6() -> Vec<(u32, u16)> {
    use windows::Win32::NetworkManagement::IpHelper::MIB_TCP6ROW_OWNER_PID;
    let mut buffer = Vec::new();
    unsafe {
        if !extended_tcp_table(23, &mut buffer) {
            return Vec::new();
        }
        let count = *buffer.as_ptr() as usize;
        let rows = (buffer.as_ptr() as *const u8).add(4) as *const MIB_TCP6ROW_OWNER_PID;
        (0..count)
            .map(|i| {
                let row = std::ptr::read_unaligned(rows.add(i));
                (row.dwState, port_from_dword(row.dwLocalPort))
            })
            .collect()
    }
}

/// PIDs with a TCP socket in LISTEN state on this local port (IPv4 or IPv6).
pub fn listening_pids(port: u16) -> Vec<u32> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::NetworkManagement::IpHelper::{MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID};
        let mut pids = Vec::new();
        let mut buffer = Vec::new();
        if extended_tcp_table(2, &mut buffer) {
            let count = *buffer.as_ptr() as usize;
            let rows = (buffer.as_ptr() as *const u8).add(4) as *const MIB_TCPROW_OWNER_PID;
            for index in 0..count {
                let row = std::ptr::read_unaligned(rows.add(index));
                if row.dwState == 2 && port_from_dword(row.dwLocalPort) == port && !pids.contains(&row.dwOwningPid) {
                    pids.push(row.dwOwningPid);
                }
            }
        }
        let mut buffer = Vec::new();
        if extended_tcp_table(23, &mut buffer) {
            let count = *buffer.as_ptr() as usize;
            let rows = (buffer.as_ptr() as *const u8).add(4) as *const MIB_TCP6ROW_OWNER_PID;
            for index in 0..count {
                let row = std::ptr::read_unaligned(rows.add(index));
                if row.dwState == 2 && port_from_dword(row.dwLocalPort) == port && !pids.contains(&row.dwOwningPid) {
                    pids.push(row.dwOwningPid);
                }
            }
        }
        pids
    }
    #[cfg(not(windows))]
    {
        let _ = port;
        Vec::new()
    }
}

#[cfg(windows)]
fn udp_rows_v4() -> Vec<u16> {
    use windows::Win32::NetworkManagement::IpHelper::MIB_UDPROW_OWNER_PID;
    let mut buffer = Vec::new();
    unsafe {
        if !extended_udp_table(2, &mut buffer) {
            return Vec::new();
        }
        let count = *buffer.as_ptr() as usize;
        let rows = (buffer.as_ptr() as *const u8).add(4) as *const MIB_UDPROW_OWNER_PID;
        (0..count)
            .map(|i| port_from_dword(std::ptr::read_unaligned(rows.add(i)).dwLocalPort))
            .collect()
    }
}

#[cfg(windows)]
fn udp_rows_v6() -> Vec<u16> {
    use windows::Win32::NetworkManagement::IpHelper::MIB_UDP6ROW_OWNER_PID;
    let mut buffer = Vec::new();
    unsafe {
        if !extended_udp_table(23, &mut buffer) {
            return Vec::new();
        }
        let count = *buffer.as_ptr() as usize;
        let rows = (buffer.as_ptr() as *const u8).add(4) as *const MIB_UDP6ROW_OWNER_PID;
        (0..count)
            .map(|i| port_from_dword(std::ptr::read_unaligned(rows.add(i)).dwLocalPort))
            .collect()
    }
}

/// One ICMPv4 echo. Returns the RTT in milliseconds on success.
pub fn ping_ipv4(ip: Ipv4Addr, timeout_ms: u32) -> Option<f64> {
    if let Some(rtt) = ping_ipv4_native(ip, timeout_ms) {
        return Some(rtt);
    }
    ping_ipv4_system(ip, timeout_ms)
}

/// Resolve a hostname to IPv4 and run one echo. Returns None when resolution
/// or the echo itself fails.
pub fn ping_host(target: &str, timeout_ms: u32) -> Option<f64> {
    if let Ok(ip) = target.parse::<Ipv4Addr>() {
        return ping_ipv4(ip, timeout_ms);
    }
    let ip = (target, 80u16)
        .to_socket_addrs()
        .ok()?
        .find_map(|addr| match addr.ip() {
            std::net::IpAddr::V4(ip) => Some(ip),
            std::net::IpAddr::V6(_) => None,
        })?;
    ping_ipv4(ip, timeout_ms)
}

fn ping_ipv4_native(ip: Ipv4Addr, timeout_ms: u32) -> Option<f64> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::NetworkManagement::IpHelper::{IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY};
        let handle = IcmpCreateFile().ok()?;
        let request = *b"clt-orbital-ping-0123456789abcdef";
        let required = std::mem::size_of::<ICMP_ECHO_REPLY>() + request.len();
        let mut reply = vec![0u64; (required + 7) / 8 + 1];
        let destination = u32::from_ne_bytes(ip.octets());
        let count = IcmpSendEcho(
            handle,
            destination,
            request.as_ptr() as *const core::ffi::c_void,
            request.len() as u16,
            None,
            reply.as_mut_ptr() as *mut core::ffi::c_void,
            (reply.len() * 8) as u32,
            timeout_ms,
        );
        let result = if count > 0 {
            let parsed = &*(reply.as_ptr() as *const ICMP_ECHO_REPLY);
            if parsed.Status == 0 { Some(parsed.RoundTripTime as f64) } else { None }
        } else {
            None
        };
        let _ = IcmpCloseHandle(handle);
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (ip, timeout_ms);
        None
    }
}

/// Some locked-down Windows sessions deny the IP Helper ICMP API even to a
/// standard user. Windows' own ping.exe uses the supported system path, so it
/// is a small, dependency-free fallback. The address is always a typed
/// Ipv4Addr, never shell-interpolated input.
#[cfg(windows)]
fn ping_ipv4_system(ip: Ipv4Addr, timeout_ms: u32) -> Option<f64> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let system_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let exe = std::path::PathBuf::from(system_root).join("System32").join("ping.exe");
    let output = std::process::Command::new(exe)
        .args(["-4", "-n", "1", "-w", &timeout_ms.to_string(), &ip.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        let lower = line.to_lowercase();
        for (marker, less_than) in [("time<", true), ("time=", false), ("时间<", true), ("时间=", false)] {
            if let Some(pos) = lower.find(marker) {
                let rest = lower[pos + marker.len()..].trim_start();
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if let Ok(value) = digits.parse::<f64>() {
                    return Some(if less_than { 0.0 } else { value });
                }
            }
        }
    }
    None
}

#[cfg(not(windows))]
fn ping_ipv4_system(_ip: Ipv4Addr, _timeout_ms: u32) -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_byte_order_is_network_order() {
        assert_eq!(port_from_dword(0x0000_5000), 80);
        assert_eq!(port_from_dword(0x0000_bb01), 443);
    }

    #[test]
    #[ignore = "ICMP may be blocked by managed/AppContainer test sandboxes; verify with --once on a normal desktop"]
    fn loopback_ping_works_without_external_network() {
        let rtt = ping_ipv4(Ipv4Addr::LOCALHOST, 1000);
        assert!(rtt.is_some(), "loopback ICMP echo should succeed");
    }
}

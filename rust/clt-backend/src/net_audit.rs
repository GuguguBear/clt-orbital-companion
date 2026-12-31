//! User-triggered exit-IP / proxy / DNS audit and short line-quality sampling.
//!
//! The backend only answers explicit `net-audit` / `net-quality` requests from
//! an authenticated, origin-checked HUD client. No audit runs in the background
//! and no result is persisted. External requests go only to the fixed providers
//! listed below; the UI shows which providers were contacted. `dry_run` returns
//! clearly marked TEST-NET fixtures and never opens a socket.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use futures_util::future::join_all;
use serde_json::{json, Value};

use crate::telemetry::now_ms;
use crate::win_net;

const BODY_LIMIT: usize = 128 * 1024;
const PROVIDER_TIMEOUT_MS: u64 = 8000;

#[derive(Debug, Clone, Default)]
struct ExitView {
    id: &'static str,
    provider: &'static str,
    ok: bool,
    error: Option<&'static str>,
    ip: Option<String>,
    family: Option<String>,
    country_code: Option<String>,
    country: Option<String>,
    region: Option<String>,
    city: Option<String>,
    isp: Option<String>,
    org: Option<String>,
    asn: Option<String>,
    connection_type: Option<String>,
    domain: Option<String>,
    note: Option<String>,
}

impl ExitView {
    fn failed(id: &'static str, provider: &'static str, error: &'static str) -> Self {
        Self { id, provider, ok: false, error: Some(error), ..Self::default() }
    }

    fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert("id".into(), json!(self.id));
        out.insert("provider".into(), json!(self.provider));
        out.insert("ok".into(), json!(self.ok));
        for (key, value) in [
            ("error", self.error.map(str::to_owned)),
            ("ip", self.ip.clone()),
            ("family", self.family.clone()),
            ("countryCode", self.country_code.clone()),
            ("country", self.country.clone()),
            ("region", self.region.clone()),
            ("city", self.city.clone()),
            ("isp", self.isp.clone()),
            ("org", self.org.clone()),
            ("asn", self.asn.clone()),
            ("connectionType", self.connection_type.clone()),
            ("domain", self.domain.clone()),
            ("note", self.note.clone()),
        ] {
            if let Some(value) = value {
                if !value.trim().is_empty() {
                    out.insert(key.into(), json!(value));
                }
            }
        }
        Value::Object(out)
    }
}

fn clip(value: Option<&str>, max: usize) -> Option<String> {
    let text = value?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(max).collect())
}

fn text(value: &Value, key: &str) -> Option<String> {
    clip(value.get(key).and_then(Value::as_str), 160)
}

fn asn_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Number(number) => number.as_u64().map(|n| format!("AS{n}")),
        Value::String(text) => {
            let raw = text.trim();
            if raw.is_empty() {
                None
            } else if raw.to_ascii_uppercase().starts_with("AS") {
                clip(Some(raw), 32)
            } else {
                Some(format!("AS{}", raw.chars().take(24).collect::<String>()))
            }
        }
        _ => None,
    }
}

fn family_for_ip(ip: &str) -> Option<String> {
    match ip.parse::<IpAddr>().ok()? {
        IpAddr::V4(_) => Some("IPv4".to_owned()),
        IpAddr::V6(_) => Some("IPv6".to_owned()),
    }
}

pub fn valid_target(target: &str) -> bool {
    let target = target.trim();
    if target.is_empty() || target.len() > 253 || target.starts_with('-') {
        return false;
    }
    if target.parse::<IpAddr>().is_ok() {
        return true;
    }
    if target.contains(':') || target.contains(' ') || target.contains('/') || target.contains('\\') {
        return false;
    }
    target.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

fn parse_ipwho(body: &str) -> ExitView {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return ExitView::failed("ipwho", "ipwho.is", "invalid-json");
    };
    if value.get("success").and_then(Value::as_bool) == Some(false) {
        return ExitView::failed("ipwho", "ipwho.is", "provider-error");
    }
    let Some(ip) = text(&value, "ip") else {
        return ExitView::failed("ipwho", "ipwho.is", "invalid-response");
    };
    let conn = value.get("connection");
    ExitView {
        id: "ipwho",
        provider: "ipwho.is",
        ok: true,
        ip: Some(ip.clone()),
        family: text(&value, "type").or_else(|| family_for_ip(&ip)),
        country_code: text(&value, "country_code"),
        country: text(&value, "country"),
        region: text(&value, "region"),
        city: text(&value, "city"),
        isp: conn.and_then(|c| text(c, "isp")),
        org: conn.and_then(|c| text(c, "org")),
        asn: conn.and_then(|c| asn_text(c.get("asn"))),
        connection_type: conn.and_then(|c| text(c, "type")),
        domain: conn.and_then(|c| text(c, "domain")),
        ..ExitView::default()
    }
}

fn parse_ipsb(body: &str) -> ExitView {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return ExitView::failed("ipsb", "ip.sb", "invalid-json");
    };
    let Some(ip) = text(&value, "ip") else {
        return ExitView::failed("ipsb", "ip.sb", "invalid-response");
    };
    ExitView {
        id: "ipsb",
        provider: "ip.sb",
        ok: true,
        ip: Some(ip.clone()),
        family: family_for_ip(&ip),
        country_code: text(&value, "country_code"),
        country: text(&value, "country"),
        region: text(&value, "region"),
        city: text(&value, "city"),
        isp: text(&value, "isp"),
        org: text(&value, "organization").or_else(|| text(&value, "asn_organization")),
        asn: asn_text(value.get("asn")),
        ..ExitView::default()
    }
}

fn parse_ipip(body: &str) -> ExitView {
    let Some(ip) = body
        .split_whitespace()
        .map(|token| token.trim_matches(|c: char| !c.is_ascii_digit() && c != '.'))
        .find_map(|token| token.parse::<Ipv4Addr>().ok())
    else {
        return ExitView::failed("ipip", "ipip.net", "invalid-response");
    };
    let note = body
        .split_once("来自于：")
        .or_else(|| body.split_once("来自于:"))
        .map(|(_, value)| value)
        .unwrap_or(body);
    let text_value = clip(Some(note), 180).map(|value| value.replace(['\r', '\n'], " "));
    ExitView {
        id: "ipip",
        provider: "ipip.net",
        ok: true,
        ip: Some(ip.to_string()),
        family: Some("IPv4".to_owned()),
        note: text_value,
        ..ExitView::default()
    }
}

fn parse_provider(id: &str, body: &str) -> ExitView {
    match id {
        "ipwho" => parse_ipwho(body),
        "ipsb" => parse_ipsb(body),
        "ipip" => parse_ipip(body),
        _ => ExitView::failed("unknown", "unknown", "bad-provider"),
    }
}

fn provider_spec(id: &str) -> Option<(&'static str, &'static str)> {
    match id {
        "ipwho" => Some(("ipwho", "https://ipwho.is/")),
        "ipsb" => Some(("ipsb", "https://api.ip.sb/geoip")),
        "ipip" => Some(("ipip", "https://myip.ipip.net")),
        _ => None,
    }
}

fn audit_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("CLT-ORBITAL/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_millis(PROVIDER_TIMEOUT_MS))
        .build()
        .ok()
}

async fn limited_text(mut response: reqwest::Response) -> Option<String> {
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        if bytes.len() + chunk.len() > BODY_LIMIT {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

async fn fetch_provider(client: Option<&reqwest::Client>, id: &str) -> ExitView {
    let Some((id, url)) = provider_spec(id) else {
        return ExitView::failed("unknown", "unknown", "bad-provider");
    };
    let Some(client) = client else {
        return ExitView::failed(id, id, "unavailable");
    };
    let Ok(response) = client.get(url).send().await else {
        return ExitView::failed(id, id, "request-failed");
    };
    if !response.status().is_success() {
        return ExitView::failed(id, id, "http-error");
    }
    let Some(body) = limited_text(response).await else {
        return ExitView::failed(id, id, "empty-response");
    };
    parse_provider(id, &body)
}

async fn lookup_ip(client: Option<&reqwest::Client>, ip: &str) -> Option<Value> {
    let ip: IpAddr = ip.parse().ok()?;
    if !ip_is_public(ip) {
        return None;
    }
    let client = client?;
    let response = client.get(format!("https://ipwho.is/{ip}")).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body = limited_text(response).await?;
    let view = parse_ipwho(&body);
    if !view.ok {
        return None;
    }
    Some(view.to_json())
}

fn ip_is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !(ip.is_private()
            || ip.is_loopback()
            || ip.is_link_local()
            || ip.is_broadcast()
            || ip.is_unspecified()
            || ip.is_multicast()),
        IpAddr::V6(ip) => {
            let segments = ip.segments();
            !(ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || (segments[0] & 0xfe00) == 0xfc00
                || (segments[0] & 0xffc0) == 0xfe80)
        }
    }
}

fn build_dns_query(id: u16, name: &str) -> Vec<u8> {
    let mut query = Vec::with_capacity(64);
    query.extend_from_slice(&id.to_be_bytes());
    query.extend_from_slice(&0x0100u16.to_be_bytes());
    query.extend_from_slice(&1u16.to_be_bytes());
    query.extend_from_slice(&[0u8; 6]);
    for label in name.split('.') {
        query.push(label.len().min(63) as u8);
        query.extend_from_slice(&label.as_bytes()[..label.len().min(63)]);
    }
    query.push(0);
    query.extend_from_slice(&1u16.to_be_bytes());
    query.extend_from_slice(&1u16.to_be_bytes());
    query
}

fn skip_dns_name(data: &[u8], mut offset: usize) -> Option<usize> {
    let mut jumps = 0;
    loop {
        let length = *data.get(offset)?;
        if length & 0xc0 == 0xc0 {
            return Some(offset + 2);
        }
        if length == 0 {
            return Some(offset + 1);
        }
        offset += 1 + length as usize;
        jumps += 1;
        if jumps > 64 {
            return None;
        }
    }
}

fn parse_dns_a(data: &[u8], id: u16) -> Option<Ipv4Addr> {
    if data.len() < 12 {
        return None;
    }
    if u16::from_be_bytes([data[0], data[1]]) != id {
        return None;
    }
    let flags = u16::from_be_bytes([data[2], data[3]]);
    if flags & 0x8000 == 0 || flags & 0x000f != 0 {
        return None;
    }
    let questions = u16::from_be_bytes([data[4], data[5]]) as usize;
    let answers = u16::from_be_bytes([data[6], data[7]]) as usize;
    let mut offset = 12usize;
    for _ in 0..questions {
        offset = skip_dns_name(data, offset)?;
        offset += 4;
        if offset > data.len() {
            return None;
        }
    }
    for _ in 0..answers {
        offset = skip_dns_name(data, offset)?;
        if offset + 10 > data.len() {
            return None;
        }
        let rtype = u16::from_be_bytes([data[offset], data[offset + 1]]);
        let class = u16::from_be_bytes([data[offset + 2], data[offset + 3]]);
        let rdlength = u16::from_be_bytes([data[offset + 8], data[offset + 9]]) as usize;
        offset += 10;
        if offset + rdlength > data.len() {
            return None;
        }
        if rtype == 1 && class == 1 && rdlength == 4 {
            return Some(Ipv4Addr::new(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]));
        }
        offset += rdlength;
    }
    None
}

async fn query_whoami(server: &str) -> Result<Ipv4Addr, &'static str> {
    let ip: IpAddr = server.trim().parse().map_err(|_| "bad-server")?;
    let bind = match ip {
        IpAddr::V4(_) => "0.0.0.0:0",
        IpAddr::V6(_) => "[::]:0",
    };
    let socket = tokio::net::UdpSocket::bind(bind).await.map_err(|_| "socket-failed")?;
    socket.connect(SocketAddr::new(ip, 53)).await.map_err(|_| "connect-failed")?;
    let id = (now_ms() & 0xffff) as u16 ^ 0x5a3c;
    let query = build_dns_query(id, "whoami.akamai.net");
    socket.send(&query).await.map_err(|_| "send-failed")?;
    let mut buffer = [0u8; 768];
    let received = tokio::time::timeout(Duration::from_millis(1800), socket.recv(&mut buffer))
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "recv-failed")?;
    parse_dns_a(&buffer[..received], id).ok_or("no-answer")
}

async fn dns_checks(client: Option<&reqwest::Client>, servers: &[String], dry_run: bool) -> Vec<Value> {
    if dry_run {
        return vec![json!({
            "server": "198.51.100.53",
            "ok": true,
            "resolverIp": "198.51.100.54",
            "lookup": {
                "id": "ipwho", "provider": "ipwho.is", "ok": true,
                "ip": "198.51.100.54", "family": "IPv4", "countryCode": "ZZ",
                "country": "TEST-NET", "org": "DRY RUN resolver", "asn": "AS64500",
                "connectionType": "documentation"
            }
        })];
    }
    let mut unique: Vec<String> = Vec::new();
    for server in servers {
        if !unique.contains(server) && unique.len() < 4 {
            unique.push(server.clone());
        }
    }
    let mut tasks = Vec::new();
    for server in unique {
        tasks.push(async move {
            let mut out = serde_json::Map::new();
            out.insert("server".into(), json!(server));
            match query_whoami(&server).await {
                Ok(resolver) => {
                    let resolver_text = resolver.to_string();
                    out.insert("ok".into(), json!(true));
                    out.insert("resolverIp".into(), json!(resolver_text));
                    if let Some(lookup) = lookup_ip(client, &resolver_text).await {
                        out.insert("lookup".into(), lookup);
                    }
                }
                Err(reason) => {
                    out.insert("ok".into(), json!(false));
                    out.insert("error".into(), json!(reason));
                }
            }
            Value::Object(out)
        });
    }
    join_all(tasks).await
}

fn dry_run_providers() -> Vec<ExitView> {
    let ipwho = ExitView {
        id: "ipwho",
        provider: "ipwho.is",
        ok: true,
        ip: Some("198.51.100.23".into()),
        family: Some("IPv4".into()),
        country_code: Some("ZZ".into()),
        country: Some("TEST-NET".into()),
        region: Some("Beijing".into()),
        city: Some("Beijing".into()),
        isp: Some("DRY RUN ISP".into()),
        org: Some("DRY RUN NETWORK".into()),
        asn: Some("AS64500".into()),
        connection_type: Some("isp".into()),
        domain: None,
        note: None,
        ..ExitView::default()
    };
    let ipsb = ExitView {
        id: "ipsb",
        provider: "ip.sb",
        ok: true,
        ip: Some("2001:db8::23".into()),
        family: Some("IPv6".into()),
        country_code: Some("ZZ".into()),
        country: Some("TEST-NET".into()),
        org: Some("DRY RUN IPv6".into()),
        asn: Some("AS64500".into()),
        ..ExitView::default()
    };
    let ipip = ExitView {
        id: "ipip",
        provider: "ipip.net",
        ok: true,
        ip: Some("198.51.100.23".into()),
        family: Some("IPv4".into()),
        note: Some("DRY RUN 198.51.100.23 TEST-NET".into()),
        ..ExitView::default()
    };
    vec![ipwho, ipsb, ipip]
}

pub async fn run_audit(dry_run: bool) -> Value {
    let env = win_net::interface_env();
    let proxy = win_net::proxy_info();
    let adapters = win_net::adapters();
    let route_v4 = win_net::route_source("1.1.1.1");
    let route_v6 = win_net::route_source("2606:4700:4700::1111");
    let client = if dry_run { None } else { audit_client() };
    let providers = if dry_run {
        dry_run_providers()
    } else {
        let client = client.as_ref();
        let (a, b, c) = tokio::join!(
            fetch_provider(client, "ipwho"),
            fetch_provider(client, "ipsb"),
            fetch_provider(client, "ipip"),
        );
        vec![a, b, c]
    };
    let dns = dns_checks(client.as_ref(), &env.dns, dry_run).await;
    let adapters_json: Vec<Value> = adapters
        .iter()
        .map(|adapter| {
            json!({
                "name": adapter.name,
                "description": adapter.description,
                "ipv4": adapter.ipv4,
                "ipv6": adapter.ipv6,
                "gateway": adapter.gateway,
                "tunnel": adapter.tunnel
            })
        })
        .collect();
    json!({
        "generatedAt": now_ms(),
        "dryRun": dry_run,
        "providers": providers.iter().map(ExitView::to_json).collect::<Vec<_>>(),
        "local": {
            "iface": if env.description.is_empty() { env.alias.clone() } else { env.description.clone() },
            "adapter": env.description.clone(),
            "alias": env.alias.clone(),
            "ipv4": env.ipv4,
            "gateway": env.gateway,
            "dns": env.dns,
            "mode": env.mode,
            "linkStatus": env.link_status,
            "linkSpeedMbps": env.link_speed_mbps,
            "routeSourceIpv4": route_v4,
            "routeSourceIpv6": route_v6,
            "adapters": adapters_json,
        },
        "proxy": {
            "env": {
                "http": proxy.env_http,
                "https": proxy.env_https,
                "all": proxy.env_all,
                "noProxy": proxy.env_no_proxy,
            },
            "wininetEnabled": proxy.wininet_enabled,
            "wininetServer": proxy.wininet_server,
            "autoConfigUrl": proxy.auto_config_url,
        },
        "dns": dns,
    })
}

async fn ping_summary(target: String, count: u32, timeout_ms: u32, dry_run: bool, id: &'static str) -> Value {
    if dry_run {
        let avg: f64 = match id {
            "gateway" => 0.9,
            "public" => 4.2,
            _ => 12.5,
        };
        let jitter: f64 = match id {
            "gateway" => 0.3,
            "public" => 0.8,
            _ => 2.4,
        };
        return json!({
            "id": id, "target": target, "ok": true, "sent": count, "received": count,
            "lossPct": 0.0, "minMs": round1((avg - jitter).max(0.1)), "avgMs": avg,
            "maxMs": round1(avg + jitter), "jitterMs": jitter, "sourceIp": "192.0.2.10"
        });
    }
    let source = win_net::route_source(&target);
    let target_clone = target.clone();
    let samples = tokio::task::spawn_blocking(move || {
        let mut sent = 0u32;
        let mut received = 0u32;
        let mut times = Vec::new();
        for _ in 0..count {
            sent += 1;
            if let Some(ms) = win_net::ping_host(&target_clone, timeout_ms) {
                received += 1;
                times.push(ms);
            }
        }
        (sent, received, times)
    })
    .await;
    let Ok((sent, received, times)) = samples else {
        return json!({ "id": id, "target": target, "ok": false, "reason": "probe-failed", "sourceIp": source });
    };
    if received == 0 {
        return json!({ "id": id, "target": target, "ok": false, "reason": "timeout", "sent": sent, "received": 0, "lossPct": 100.0, "sourceIp": source });
    }
    let min = times.iter().copied().reduce(f64::min).unwrap_or(0.0);
    let max = times.iter().copied().reduce(f64::max).unwrap_or(0.0);
    let avg = times.iter().sum::<f64>() / times.len() as f64;
    let jitter = if times.len() >= 2 {
        (times.iter().map(|value| (value - avg).powi(2)).sum::<f64>() / times.len() as f64).sqrt()
    } else {
        0.0
    };
    json!({
        "id": id, "target": target, "ok": true,
        "sent": sent, "received": received,
        "lossPct": round1((sent.saturating_sub(received)) as f64 / sent.max(1) as f64 * 100.0),
        "minMs": round1(min), "avgMs": round1(avg), "maxMs": round1(max),
        "jitterMs": round1(jitter), "sourceIp": source
    })
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

pub async fn run_quality(
    gateway: &str,
    public_host: &str,
    custom: Option<&str>,
    dry_run: bool,
) -> Value {
    let mut targets: Vec<(&'static str, String)> = Vec::new();
    if !gateway.trim().is_empty() {
        targets.push(("gateway", gateway.trim().to_owned()));
    }
    if !public_host.trim().is_empty() {
        targets.push(("public", public_host.trim().to_owned()));
    }
    if let Some(custom) = custom.map(str::trim).filter(|value| !value.is_empty()) {
        if valid_target(custom) && !targets.iter().any(|(_, target)| target == custom) {
            targets.push(("custom", custom.to_owned()));
        }
    }
    let count = 10u32;
    let timeout_ms = 700u32;
    let tasks = targets.into_iter().map(|(id, target)| {
        let target = target.clone();
        async move { ping_summary(target, count, timeout_ms, dry_run, id).await }
    });
    let samples = join_all(tasks).await;
    json!({
        "generatedAt": now_ms(),
        "dryRun": dry_run,
        "samples": samples,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ipwho_payload() {
        let body = r#"{"ip":"203.0.113.4","success":true,"type":"IPv4","country_code":"JP","country":"Japan","region":"Tokyo","city":"Tokyo","connection":{"asn":64500,"org":"Example Transit","isp":"Example ISP","type":"hosting","domain":"example.net"}}"#;
        let view = parse_ipwho(body);
        assert!(view.ok);
        assert_eq!(view.ip.as_deref(), Some("203.0.113.4"));
        assert_eq!(view.asn.as_deref(), Some("AS64500"));
        assert_eq!(view.connection_type.as_deref(), Some("hosting"));
        assert_eq!(view.country_code.as_deref(), Some("JP"));
    }

    #[test]
    fn parses_ipsb_payload_and_ipip_text() {
        let ipsb = parse_ipsb(r#"{"ip":"2001:db8::7","country":"Japan","country_code":"JP","isp":"Example","organization":"Example Org","asn":64500}"#);
        assert!(ipsb.ok);
        assert_eq!(ipsb.family.as_deref(), Some("IPv6"));
        assert_eq!(ipsb.asn.as_deref(), Some("AS64500"));
        assert_eq!(ipsb.org.as_deref(), Some("Example Org"));
        let ipip = parse_ipip("当前 IP：198.51.100.9  来自于：中国 香港   example.com");
        assert!(ipip.ok);
        assert_eq!(ipip.ip.as_deref(), Some("198.51.100.9"));
        assert!(ipip.note.unwrap_or_default().contains("中国 香港"));
    }

    #[test]
    fn rejects_bad_provider_payloads() {
        assert!(!parse_ipwho("not json").ok);
        assert!(!parse_ipwho(r#"{"success":false}"#).ok);
        assert!(!parse_ipsb(r#"{"ip":5}"#).ok);
        assert!(!parse_ipip("no address here").ok);
    }

    #[test]
    fn validates_targets_without_shell_characters() {
        for good in ["1.1.1.1", "example.com", "2606:4700:4700::1111", "sub.example.co.uk"] {
            assert!(valid_target(good), "{good}");
        }
        let too_long = "a".repeat(300);
        for bad in ["", "-example.com", "example.com/path", "exa mple.com", "a;b", "$(whoami)", too_long.as_str()] {
            assert!(!valid_target(bad), "{}", &bad[..bad.len().min(20)]);
        }
    }

    #[test]
    fn dns_query_round_trip_parses_a_record() {
        let id = 0x1234u16;
        let query = build_dns_query(id, "whoami.akamai.net");
        assert_eq!(&query[..2], &id.to_be_bytes());
        // Minimal answer: one A record for the queried name.
        let mut answer = query[..12].to_vec();
        answer[2] = 0x81;
        answer[3] = 0x80;
        answer[6] = 0x00;
        answer[7] = 0x01;
        answer.extend_from_slice(&query[12..]);
        answer.extend_from_slice(&[0xc0, 0x0c, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3c, 0x00, 0x04, 192, 0, 2, 44]);
        assert_eq!(parse_dns_a(&answer, id), Some(Ipv4Addr::new(192, 0, 2, 44)));
        assert_eq!(parse_dns_a(&answer, id.wrapping_add(1)), None);
        // A non-zero RCODE must not be treated as an answer.
        answer[3] = 0x83;
        assert_eq!(parse_dns_a(&answer, id), None);
    }

    #[test]
    fn public_ip_filter_skips_local_ranges() {
        assert!(ip_is_public("1.1.1.1".parse().unwrap()));
        assert!(!ip_is_public("127.0.2.2".parse().unwrap()));
        assert!(!ip_is_public("10.10.10.9".parse().unwrap()));
        assert!(!ip_is_public("::1".parse().unwrap()));
        assert!(!ip_is_public("fd00::1".parse().unwrap()));
    }
}

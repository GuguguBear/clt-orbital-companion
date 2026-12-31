//! Server-chosen, on-demand network diagnostics. Clients may only choose one
//! of five fixed probe kinds; addresses always come from CompanionConfig.

use std::net::{Ipv4Addr, ToSocketAddrs};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub struct ProbeConfig {
    pub host: String,
    pub dns: String,
    pub url: String,
}

#[derive(Debug, Clone)]
pub struct ProbeOutcome {
    pub ok: bool,
    pub target: String,
    pub result: Option<Value>,
    pub reason: Option<&'static str>,
}

impl ProbeOutcome {
    fn failed(target: impl Into<String>, reason: &'static str) -> Self {
        Self { ok: false, target: target.into(), result: None, reason: Some(reason) }
    }

    fn success(target: String, result: Value) -> Self {
        Self { ok: true, target, result: Some(result), reason: None }
    }
}

pub fn valid_kind(kind: &str) -> bool {
    matches!(kind, "ping-gateway" | "ping-public" | "dns" | "tcp" | "http")
}

fn round(value: f64, digits: i32) -> f64 {
    let factor = 10f64.powi(digits);
    (value * factor).round() / factor
}

pub async fn run(
    kind: &str,
    config: &ProbeConfig,
    gateway: &str,
    dry_run: bool,
) -> ProbeOutcome {
    let target = match kind {
        "ping-gateway" => {
            if dry_run {
                "192.0.2.1".to_owned()
            } else {
                let gateway = gateway.trim();
                if gateway.is_empty() || gateway.len() > 120 || !gateway.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '_' | '-')) {
                    return ProbeOutcome::failed("", "no-gateway");
                }
                gateway.to_owned()
            }
        }
        "ping-public" => config.host.clone(),
        "dns" | "tcp" => config.dns.clone(),
        "http" => config.url.clone(),
        _ => return ProbeOutcome::failed("", "bad-request"),
    };

    if dry_run {
        tokio::time::sleep(Duration::from_millis(90)).await;
        let mock = match kind {
            "dns" => json!({ "addresses": ["192.0.2.10", "192.0.2.11"], "durationMs": 12 }),
            "tcp" => json!({ "port": 443, "durationMs": 9 }),
            "http" => json!({ "httpStatus": 200, "dnsMs": 4, "connectMs": 7, "tlsMs": 12, "ttfbMs": 38, "totalMs": 44 }),
            _ => json!({
                "sent": 4, "received": 4, "lossPct": 0,
                "minMs": 0.8, "avgMs": 1.5, "maxMs": 2.2, "jitterMs": 0.4
            }),
        };
        return ProbeOutcome::success(target, mock);
    }

    match kind {
        "ping-gateway" | "ping-public" => {
            let target_clone = target.clone();
            let samples = tokio::task::spawn_blocking(move || {
                let mut sent = 0u32;
                let mut received = 0u32;
                let mut times = Vec::new();
                for _ in 0..4 {
                    sent += 1;
                    if let Some(ms) = crate::win_net::ping_host(&target_clone, 1000) {
                        received += 1;
                        times.push(ms);
                    }
                }
                (sent, received, times)
            })
            .await;
            let Ok((sent, received, times)) = samples else {
                return ProbeOutcome::failed(target, "probe-failed");
            };
            let loss_pct = round((sent.saturating_sub(received)) as f64 / sent.max(1) as f64 * 100.0, 1);
            let min = times.iter().copied().reduce(f64::min);
            let max = times.iter().copied().reduce(f64::max);
            let avg = if times.is_empty() { None } else { Some(times.iter().sum::<f64>() / times.len() as f64) };
            let jitter = if times.len() >= 2 {
                avg.map(|mean| (times.iter().map(|value| (value - mean).powi(2)).sum::<f64>() / times.len() as f64).sqrt())
            } else if times.is_empty() {
                None
            } else {
                Some(0.0)
            };
            let mut result = serde_json::Map::new();
            result.insert("sent".into(), json!(sent));
            result.insert("received".into(), json!(received));
            result.insert("lossPct".into(), json!(loss_pct));
            for (key, value) in [("minMs", min), ("avgMs", avg), ("maxMs", max), ("jitterMs", jitter)] {
                if let Some(value) = value {
                    result.insert(key.into(), json!(round(value, 1)));
                }
            }
            ProbeOutcome::success(target, Value::Object(result))
        }
        "dns" => {
            let target_clone = target.clone();
            let lookup = tokio::task::spawn_blocking(move || {
                let started = Instant::now();
                let addresses = (target_clone.as_str(), 0u16)
                    .to_socket_addrs()
                    .map(|addrs| {
                        let mut values: Vec<String> = addrs
                            .filter_map(|addr| match addr.ip() {
                                std::net::IpAddr::V4(ip) => Some(ip.to_string()),
                                std::net::IpAddr::V6(_) => None,
                            })
                            .collect();
                        values.sort();
                        values.dedup();
                        values.truncate(4);
                        values
                    })
                    .unwrap_or_default();
                (addresses, started.elapsed().as_secs_f64() * 1000.0)
            })
            .await;
            let Ok((addresses, duration)) = lookup else {
                return ProbeOutcome::failed(target, "dns-failed");
            };
            if addresses.is_empty() {
                ProbeOutcome::failed(target, "dns-failed")
            } else {
                ProbeOutcome::success(target, json!({ "addresses": addresses, "durationMs": round(duration, 0) }))
            }
        }
        "tcp" => {
            let started = Instant::now();
            match tokio::time::timeout(Duration::from_millis(1000), tokio::net::TcpStream::connect((target.as_str(), 443u16))).await {
                Ok(Ok(_stream)) => ProbeOutcome::success(
                    target,
                    json!({ "port": 443, "durationMs": round(started.elapsed().as_secs_f64() * 1000.0, 0) }),
                ),
                _ => ProbeOutcome::failed(target, "connect-failed"),
            }
        }
        "http" => {
            let Ok(url) = url::Url::parse(&target) else {
                return ProbeOutcome::failed(target, "bad-request");
            };
            if !matches!(url.scheme(), "http" | "https") {
                return ProbeOutcome::failed(target, "http-failed");
            }
            let client = match reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(8))
                .build()
            {
                Ok(client) => client,
                Err(_) => return ProbeOutcome::failed(target, "unavailable"),
            };
            let started = Instant::now();
            let response = match client.get(url).send().await {
                Ok(response) => response,
                Err(_) => return ProbeOutcome::failed(target, "http-failed"),
            };
            let ttfb = started.elapsed().as_secs_f64() * 1000.0;
            let status = response.status().as_u16();
            let mut response = response;
            let mut total_bytes = 0usize;
            let body = tokio::time::timeout(Duration::from_secs(8), async {
                while let Ok(Some(chunk)) = response.chunk().await {
                    total_bytes += chunk.len();
                    if total_bytes >= 4 * 1024 * 1024 {
                        break;
                    }
                }
            })
            .await;
            if body.is_err() {
                return ProbeOutcome::failed(target, "http-failed");
            }
            let total = started.elapsed().as_secs_f64() * 1000.0;
            ProbeOutcome::success(
                target,
                json!({
                    "httpStatus": status,
                    "ttfbMs": round(ttfb, 0),
                    "totalMs": round(total, 0)
                }),
            )
        }
        _ => ProbeOutcome::failed(target, "bad-request"),
    }
}

#[allow(dead_code)]
fn _parse_ipv4_target(target: &str) -> Option<Ipv4Addr> {
    target.parse().ok()
}


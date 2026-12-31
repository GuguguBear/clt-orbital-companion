//! Optional, user-installed NextTrace adapter.
//!
//! We deliberately do not download, bundle or install NextTrace at runtime.
//! The adapter only runs an explicit executable when the user clicks "trace",
//! uses a fixed argument list (never a shell), pins traditional traceroute
//! mode, and disables NextTrace's own GeoIP lookup unless the user opted in.
//! `dry_run` returns documentation-range fixtures and never starts a process.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Value};

use crate::net_audit::valid_target;
use crate::telemetry::now_ms;

pub struct TraceOutcome {
    pub ok: bool,
    pub reason: Option<&'static str>,
    pub result: Option<Value>,
}

impl TraceOutcome {
    fn failed(reason: &'static str) -> Self {
        Self { ok: false, reason: Some(reason), result: None }
    }

    fn success(result: Value) -> Self {
        Self { ok: true, reason: None, result: Some(result) }
    }
}

fn existing_binary(path: &Path) -> Option<PathBuf> {
    if path.is_file() {
        return Some(path.to_path_buf());
    }
    if cfg!(windows) && path.extension().is_none() {
        let with_exe = path.with_extension("exe");
        if with_exe.is_file() {
            return Some(with_exe);
        }
    }
    None
}

/// Explicit path -> beside the backend -> PATH -> common package manager shims.
pub fn locate_binary(explicit: Option<&Path>) -> Option<PathBuf> {
    if let Some(path) = explicit {
        return existing_binary(path);
    }
    let names: &[&str] = if cfg!(windows) {
        &["nexttrace.exe", "nexttrace-tiny.exe"]
    } else {
        &["nexttrace", "nexttrace-tiny"]
    };
    if let Ok(current) = std::env::current_exe() {
        if let Some(dir) = current.parent() {
            for name in names {
                if let Some(found) = existing_binary(&dir.join(name)) {
                    return Some(found);
                }
            }
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for name in names {
                if let Some(found) = existing_binary(&dir.join(name)) {
                    return Some(found);
                }
            }
        }
    }
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(&local).join("Microsoft/WinGet/Links"));
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        dirs.push(PathBuf::from(&profile).join("scoop/shims"));
    }
    if let Some(program_data) = std::env::var_os("ProgramData") {
        dirs.push(PathBuf::from(&program_data).join("chocolatey/bin"));
    }
    for dir in dirs {
        for name in names {
            if let Some(found) = existing_binary(&dir.join(name)) {
                return Some(found);
            }
        }
    }
    None
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(next) = chars.next() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn decode_output(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xff, 0xfe]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
        String::from_utf8_lossy(bytes).into_owned()
    }
}

async fn capture(bin: &Path, args: &[&str], timeout_ms: u64) -> Result<(bool, String, String), &'static str> {
    let mut command = tokio::process::Command::new(bin);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let output = tokio::time::timeout(Duration::from_millis(timeout_ms), command.output())
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "spawn-failed")?;
    let stdout = decode_output(&output.stdout);
    let stderr = decode_output(&output.stderr);
    Ok((output.status.success(), stdout, stderr))
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

fn version_line(stdout: &str, stderr: &str) -> String {
    let combined = if stdout.trim().is_empty() { stderr } else { stdout };
    let clean = strip_ansi(combined);
    clean
        .lines()
        .find(|line| line.to_ascii_lowercase().contains("nexttrace"))
        .or_else(|| clean.lines().find(|line| !line.trim().is_empty()))
        .map(|line| clip(line, 100))
        .unwrap_or_default()
}

pub async fn status(bin: Option<&Path>, dry_run: bool) -> Value {
    if dry_run {
        return json!({ "available": true, "version": "NextTrace dry-run", "dryRun": true });
    }
    let Some(bin) = bin else {
        return json!({ "available": false, "version": "", "dryRun": false });
    };
    match capture(bin, &["--version"], 4000).await {
        Ok((_success, stdout, stderr)) => {
            let version = version_line(&stdout, &stderr);
            json!({ "available": true, "version": version, "dryRun": false })
        }
        Err("timeout") => json!({ "available": false, "version": "", "dryRun": false, "reason": "timeout" }),
        Err(reason) => json!({ "available": false, "version": "", "dryRun": false, "reason": reason }),
    }
}

fn strings_from_geo(geo: &Value) -> (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>) {
    let get = |key: &str| {
        geo.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.chars().take(120).collect::<String>())
    };
    (
        get("asnumber"),
        get("country"),
        get("country_en"),
        get("prov"),
        get("city"),
        get("isp"),
    )
}

/// Parse NextTrace traditional-traceroute JSON (`Hops` = array of TTL groups).
/// RTT is nanoseconds in NextTrace's JSON. Multiple replies per TTL are
/// aggregated into loss/RTT/jitter; destination geolocation is only included
/// when the probe requested it and the service returned it.
pub fn parse_trace_json(text: &str) -> Option<Value> {
    let root: Value = serde_json::from_str(text).ok()?;
    let groups = root.get("Hops")?.as_array()?;
    let mut hops: Vec<Value> = Vec::new();
    for group in groups {
        let Some(items) = group.as_array() else { continue };
        let mut sent = 0u32;
        let mut times: Vec<f64> = Vec::new();
        let mut ip: Option<String> = None;
        let mut hostname: Option<String> = None;
        let mut ttl: Option<u64> = None;
        let mut geo: Option<Value> = None;
        for item in items {
            sent += 1;
            if ttl.is_none() {
                ttl = item.get("TTL").and_then(Value::as_u64);
            }
            let success = item.get("Success").and_then(Value::as_bool).unwrap_or(false);
            if !success {
                continue;
            }
            if let Some(ns) = item.get("RTT").and_then(Value::as_f64) {
                let ms = ns / 1_000_000.0;
                if ms.is_finite() && ms >= 0.0 && ms < 120_000.0 {
                    times.push(ms);
                }
            }
            if ip.is_none() {
                ip = item
                    .pointer("/Address/IP")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| value.chars().take(64).collect());
            }
            if hostname.is_none() {
                hostname = item
                    .get("Hostname")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| value.chars().take(120).collect());
            }
            if geo.is_none() {
                if let Some(value) = item.get("Geo").filter(|value| value.is_object()) {
                    geo = Some(value.clone());
                }
            }
        }
        if sent == 0 {
            continue;
        }
        let received = times.len() as u32;
        let loss = (sent.saturating_sub(received)) as f64 / sent.max(1) as f64 * 100.0;
        let min = times.iter().copied().reduce(f64::min);
        let max = times.iter().copied().reduce(f64::max);
        let avg = if times.is_empty() { None } else { Some(times.iter().sum::<f64>() / times.len() as f64) };
        let jitter = if times.len() >= 2 {
            avg.map(|mean| (times.iter().map(|value| (value - mean).powi(2)).sum::<f64>() / times.len() as f64).sqrt())
        } else {
            None
        };
        let mut out = serde_json::Map::new();
        out.insert("ttl".into(), json!(ttl.unwrap_or((hops.len() + 1) as u64)));
        out.insert("sent".into(), json!(sent));
        out.insert("received".into(), json!(received));
        out.insert("lossPct".into(), json!((loss * 10.0).round() / 10.0));
        if let Some(ip) = ip {
            out.insert("ip".into(), json!(ip));
        }
        if let Some(hostname) = hostname {
            out.insert("hostname".into(), json!(hostname));
        }
        if let Some(min) = min {
            out.insert("minMs".into(), json!((min * 100.0).round() / 100.0));
        }
        if let Some(avg) = avg {
            out.insert("avgMs".into(), json!((avg * 100.0).round() / 100.0));
        }
        if let Some(max) = max {
            out.insert("maxMs".into(), json!((max * 100.0).round() / 100.0));
        }
        if let Some(jitter) = jitter {
            out.insert("jitterMs".into(), json!((jitter * 100.0).round() / 100.0));
        }
        if let Some(geo) = geo.as_ref() {
            let (asn, country, country_en, prov, city, isp) = strings_from_geo(geo);
            if let Some(value) = asn {
                out.insert("asn".into(), json!(value));
            }
            if let Some(value) = country {
                out.insert("country".into(), json!(value));
            }
            if let Some(value) = country_en {
                out.insert("countryEn".into(), json!(value));
            }
            if let Some(value) = prov {
                out.insert("prov".into(), json!(value));
            }
            if let Some(value) = city {
                out.insert("city".into(), json!(value));
            }
            if let Some(value) = isp {
                out.insert("isp".into(), json!(value));
            }
            if let Some(owner) = geo.get("owner").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()) {
                out.insert("owner".into(), json!(owner.chars().take(120).collect::<String>()));
            }
        }
        hops.push(Value::Object(out));
        if hops.len() >= 64 {
            break;
        }
    }
    hops.sort_by_key(|hop| hop.get("ttl").and_then(Value::as_u64).unwrap_or(0));
    let stop_reason = root
        .pointer("/StopReason/reason")
        .and_then(Value::as_str)
        .map(|value| value.chars().take(80).collect::<String>());
    let stop_hop = root.pointer("/StopReason/hop").and_then(Value::as_u64);
    Some(json!({ "hops": hops, "stopReason": stop_reason, "stopHop": stop_hop }))
}

fn dry_run_result(target: &str, geo: bool) -> Value {
    let mut hops = vec![
        json!({ "ttl": 1, "ip": "192.0.2.1", "sent": 2, "received": 2, "lossPct": 0.0, "minMs": 0.7, "avgMs": 0.9, "maxMs": 1.1, "jitterMs": 0.2 }),
        json!({ "ttl": 2, "ip": "198.51.100.1", "sent": 2, "received": 2, "lossPct": 0.0, "minMs": 2.1, "avgMs": 2.4, "maxMs": 2.7, "jitterMs": 0.3 }),
        json!({ "ttl": 3, "ip": "203.0.113.10", "sent": 2, "received": 1, "lossPct": 50.0, "minMs": 7.9, "avgMs": 7.9, "maxMs": 7.9, "jitterMs": 0.0 }),
        json!({ "ttl": 4, "ip": "203.0.113.20", "sent": 2, "received": 2, "lossPct": 0.0, "minMs": 10.2, "avgMs": 10.6, "maxMs": 11.0, "jitterMs": 0.4 }),
    ];
    if geo {
        for (index, hop) in hops.iter_mut().enumerate() {
            if let Some(object) = hop.as_object_mut() {
                object.insert("countryEn".into(), json!("DRY RUN"));
                object.insert("asn".into(), json!(format!("AS{}", 64500 + index)));
                object.insert("isp".into(), json!("TEST-NET"));
            }
        }
    }
    json!({
        "generatedAt": now_ms(),
        "dryRun": true,
        "target": target,
        "geo": geo,
        "hops": hops,
        "stopReason": "destination_reached",
        "stopHop": 4
    })
}

pub async fn trace(bin: Option<&Path>, target: &str, geo: bool, dry_run: bool) -> TraceOutcome {
    if !valid_target(target) {
        return TraceOutcome::failed("bad-target");
    }
    if dry_run {
        return TraceOutcome::success(dry_run_result(target, geo));
    }
    let Some(bin) = bin else {
        return TraceOutcome::failed("not-installed");
    };
    let mut args: Vec<&str> = vec![
        "--json",
        "--no-color",
        "--no-rdns",
        "-M",
        "-m",
        "24",
        "-q",
        "2",
        "--timeout",
        "800",
        "-i",
        "400",
    ];
    if !geo {
        args.push("--data-provider");
        args.push("disable-geoip");
    }
    args.push(target);
    let (success, stdout, stderr) = match capture(&bin, &args, 45_000).await {
        Ok(result) => result,
        Err(reason) => return TraceOutcome::failed(reason),
    };
    let parsed = parse_trace_json(&stdout);
    let Some(mut parsed) = parsed else {
        if !success {
            let _ = stderr;
            return TraceOutcome::failed("trace-failed");
        }
        return TraceOutcome::failed("parse-failed");
    };
    if let Some(object) = parsed.as_object_mut() {
        object.insert("generatedAt".into(), json!(now_ms()));
        object.insert("dryRun".into(), json!(false));
        object.insert("target".into(), json!(target));
        object.insert("geo".into(), json!(geo));
    }
    TraceOutcome::success(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = r#"{
      "Hops": [
        [{"Success":false,"Address":null,"Hostname":"","TTL":1,"RTT":0,"Geo":null}],
        [{"Success":true,"Address":{"IP":"192.0.2.1","Zone":""},"Hostname":"","TTL":2,"RTT":1594800,"Geo":{"asnumber":"64500","country":"美国","country_en":"United States","prov":"加州","city_en":"Los Angeles","isp":"Example ISP","owner":"Example Owner"}},
         {"Success":true,"Address":{"IP":"192.0.2.1","Zone":""},"Hostname":"","TTL":2,"RTT":3000000,"Geo":null}],
        [{"Success":true,"Address":{"IP":"1.1.1.1","Zone":""},"Hostname":"one.one.one.one","TTL":3,"RTT":5000000,"Geo":null}]
      ],
      "StopReason": {"hop":3,"reason":"destination_reached","responses":["ICMP Echo Reply from 1.1.1.1"]},
      "TraceMapUrl": "https://example.invalid/ignored"
    }"#;

    #[test]
    fn parses_nexttrace_hops_and_nanosecond_rtts() {
        let parsed = parse_trace_json(FIXTURE).expect("valid fixture");
        let hops = parsed["hops"].as_array().unwrap();
        assert_eq!(hops.len(), 3);
        assert_eq!(hops[0]["ttl"], 1);
        assert_eq!(hops[0]["received"], 0);
        assert_eq!(hops[0]["lossPct"], 100.0);
        assert_eq!(hops[1]["ttl"], 2);
        assert_eq!(hops[1]["received"], 2);
        assert_eq!(hops[1]["avgMs"], 2.3);
        assert_eq!(hops[1]["ip"], "192.0.2.1");
        assert_eq!(hops[1]["asn"], "64500");
        assert_eq!(hops[1]["countryEn"], "United States");
        assert_eq!(hops[2]["hostname"], "one.one.one.one");
        assert_eq!(parsed["stopReason"], "destination_reached");
        assert!(parsed.get("TraceMapUrl").is_none());
    }

    #[test]
    fn handles_disabled_geo_and_bad_payloads() {
        let minimal = r#"{"Hops":[[{"Success":true,"Address":{"IP":"203.0.113.1"},"TTL":1,"RTT":1200000,"Geo":{"ip":"","asnumber":""}}]],"StopReason":{"reason":"destination_reached"}}"#;
        let parsed = parse_trace_json(minimal).unwrap();
        assert_eq!(parsed["hops"][0]["avgMs"], 1.2);
        assert!(parsed["hops"][0].get("asn").is_none());
        assert!(!parsed["hops"][0].as_object().unwrap().contains_key("country"));
        assert!(parse_trace_json("not json").is_none());
        assert!(parse_trace_json("{}").is_none());
        assert!(parse_trace_json(r#"{"Hops":[]}"#).is_some());
    }

    #[test]
    fn trace_rejects_injection_targets_even_in_dry_run() {
        let outcome = tokio::runtime::Runtime::new().unwrap().block_on(trace(None, "1.1.1.1 --init", false, true));
        assert!(!outcome.ok);
        assert_eq!(outcome.reason, Some("bad-target"));
    }

    #[test]
    fn dry_run_route_is_marked_and_uses_documentation_addresses() {
        let outcome = tokio::runtime::Runtime::new().unwrap().block_on(trace(None, "1.1.1.1", false, true));
        assert!(outcome.ok);
        let result = outcome.result.unwrap();
        assert_eq!(result["dryRun"], true);
        assert_eq!(result["hops"].as_array().unwrap().len(), 4);
        assert_eq!(result["hops"][0]["ip"], "192.0.2.1");
    }
}

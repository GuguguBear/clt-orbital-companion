use serde::Serialize;

pub const PROTOCOL: &str = "clt-hud";

#[derive(Serialize)]
struct Envelope<'a, T: Serialize> {
    protocol: &'static str,
    v: u8,
    #[serde(rename = "type")]
    kind: &'a str,
    ts: u64,
    data: T,
}

pub fn envelope<T: Serialize>(kind: &str, data: T) -> String {
    serde_json::to_string(&Envelope { protocol: PROTOCOL, v: 1, kind, ts: crate::telemetry::now_ms(), data })
        .unwrap_or_else(|_| "{}".to_owned())
}

pub fn pong() -> String {
    serde_json::to_string(&serde_json::json!({
        "protocol": PROTOCOL, "v": 1, "type": "pong", "ts": crate::telemetry::now_ms()
    }))
    .unwrap_or_else(|_| "{}".to_owned())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloData {
    pub server: &'static str,
    pub version: &'static str,
    pub capabilities: Vec<&'static str>,
    pub event_buckets: Vec<&'static str>,
    pub ai_port: u16,
}

pub fn hello(data: &HelloData) -> String {
    envelope("hello", data)
}

#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: String,
    pub ts: u64,
    pub bucket: String,
    pub app: String,
    pub title: String,
    pub body: String,
    pub severity: String,
}

pub fn clean_text(value: &str, max_chars: usize) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max_chars).collect()
}

pub fn event_batch(events: Vec<Event>) -> String {
    envelope("events", events)
}


//! Wire-level smoke test for the Rust companion preview. It launches the real
//! binary on a loopback port and speaks the same JSON protocol as the
//! Wallpaper Engine client. No external network or user secrets are involved.

use std::process::Stdio;
use std::time::Duration;

use futures_util::{SinkExt, Stream, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

const TOKEN: &str = "rust-integration-test-token";

async fn next_json(
    ws: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    label: &str,
) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        let message = tokio::time::timeout(remaining, ws.next())
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for {label}"))
            .unwrap_or_else(|| panic!("socket closed while waiting for {label}"))
            .unwrap_or_else(|err| panic!("websocket error while waiting for {label}: {err}"));
        if let Message::Text(text) = message {
            return serde_json::from_str(text.as_str()).unwrap_or_else(|err| panic!("invalid JSON for {label}: {err}"));
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn companion_preview_speaks_hello_snapshot_events_and_controls() {
    let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);

    let exe = env!("CARGO_BIN_EXE_clt-backend");
    let mut child = tokio::process::Command::new(exe)
        .args([
            "--port",
            &port.to_string(),
            "--token",
            TOKEN,
            "--interval",
            "1000",
            "--notifications-test",
            "--local-events-test",
            "--dry-run-controls",
            "--allow-process-control",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn clt-backend");

    let connect = async {
        let url = format!("ws://127.0.0.1:{port}/?token={TOKEN}");
        loop {
            if let Ok(pair) = tokio_tungstenite::connect_async(&url).await {
                break pair;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let Ok((mut ws, _response)) = tokio::time::timeout(Duration::from_secs(15), connect).await else {
        let _ = child.kill().await;
        panic!("Rust companion did not start listening");
    };

    let hello = next_json(&mut ws, "hello").await;
    assert_eq!(hello["protocol"], "clt-hud");
    assert_eq!(hello["v"], 1);
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["data"]["server"], "clt-companion");
    assert_eq!(hello["data"]["version"], env!("CARGO_PKG_VERSION"));
    let caps = hello["data"]["capabilities"].as_array().unwrap();
    assert!(caps.iter().any(|value| value == "host"));
    assert!(caps.iter().any(|value| value == "controls"));
    assert!(caps.iter().any(|value| value == "process-controls"));
    assert!(caps.iter().any(|value| value == "net-probes"));
    assert!(caps.iter().any(|value| value == "notifications"));
    assert!(caps.iter().any(|value| value == "local-events"));
    assert!(!caps.iter().any(|value| value == "event-log"));
    assert_eq!(hello["data"]["eventBuckets"], json!(["notification", "security"]));

    let snapshot = next_json(&mut ws, "snapshot").await;
    assert_eq!(snapshot["type"], "snapshot");
    assert_eq!(snapshot["data"]["source"], "live");
    assert!(snapshot["data"]["host"]["hostname"].is_string());
    assert!(snapshot["data"]["metrics"]["cpuLoad"].is_number());
    assert!(snapshot["data"]["processes"].is_array());
    assert!(snapshot["data"]["network"].is_object());

    ws.send(Message::Text(json!({"protocol":"clt-hud","type":"ping"}).to_string().into()))
        .await
        .unwrap();
    let pong = next_json(&mut ws, "pong").await;
    assert_eq!(pong["type"], "pong");
    assert_eq!(pong["v"], 1);

    ws.send(Message::Text(
        json!({
            "protocol":"clt-hud","v":1,"type":"test-notification",
            "app":"Rust Test","title":"Wire notification","body":"line one\nline two"
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    let mut note = next_json(&mut ws, "notification events").await;
    while note["type"] != "events" {
        note = next_json(&mut ws, "notification events").await;
    }
    assert_eq!(note["data"][0]["bucket"], "notification");
    assert_eq!(note["data"][0]["app"], "Rust Test");
    assert_eq!(note["data"][0]["title"], "Wire notification");

    ws.send(Message::Text(
        json!({
            "protocol":"clt-hud","v":1,"type":"test-local-event",
            "app":"Rust Monitor","title":"Wire local event","body":"synthetic","severity":"warning"
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    let mut local = next_json(&mut ws, "local events").await;
    while local["type"] != "events" {
        local = next_json(&mut ws, "local events").await;
    }
    assert_eq!(local["data"][0]["bucket"], "security");
    assert_eq!(local["data"][0]["severity"], "warning");

    ws.send(Message::Text(
        json!({
            "protocol":"clt-hud","v":1,"type":"control","action":"kill-process",
            "pid":4,"name":"System","requestId":"wire-protected-check"
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    let mut result = next_json(&mut ws, "process control result").await;
    while result["type"] != "control-result" {
        result = next_json(&mut ws, "process control result").await;
    }
    assert_eq!(result["data"]["requestId"], "wire-protected-check");
    assert_eq!(result["data"]["ok"], false);
    assert_eq!(result["data"]["reason"], "protected");

    for (probe, expected_target, expected_field) in [
        ("ping-gateway", "192.0.2.1", "sent"),
        ("ping-public", "223.5.5.5", "sent"),
        ("dns", "example.com", "addresses"),
        ("tcp", "example.com", "port"),
        ("http", "https://example.com/", "httpStatus"),
    ] {
        let request_id = format!("wire-{probe}");
        ws.send(Message::Text(
            json!({
                "protocol":"clt-hud","v":1,"type":"control","action":"net-probe",
                "probe":probe,"requestId":request_id
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
        let mut probe_result = next_json(&mut ws, "net probe result").await;
        while probe_result["type"] != "control-result"
            || probe_result["data"]["requestId"] != request_id.as_str()
        {
            probe_result = next_json(&mut ws, "net probe result").await;
        }
        assert_eq!(probe_result["data"]["ok"], true, "{probe} dry-run succeeds");
        assert_eq!(probe_result["data"]["probe"], probe);
        assert_eq!(probe_result["data"]["target"], expected_target);
        assert!(probe_result["data"]["result"][expected_field].is_number() || probe_result["data"]["result"][expected_field].is_array());
    }

    let bad = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/?token=wrong")).await;
    assert!(bad.is_ok(), "the server accepts the upgrade and then closes with policy code 1008");
    let (mut bad_ws, _) = bad.unwrap();
    let close_code = loop {
        match next_json_raw(&mut bad_ws).await {
            RawFrame::Close(code) => break code,
            RawFrame::Other => {}
        }
    };
    assert_eq!(close_code, Some(1008));

    let _ = ws.close(None).await;
    let _ = child.kill().await;
}

async fn next_json_raw<S>(ws: &mut S) -> RawFrame
where
    S: Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let message = tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("timed out waiting for close")
        .expect("stream ended before close")
        .expect("websocket error while waiting for close");
    match message {
        Message::Close(frame) => RawFrame::Close(frame.map(|frame| frame.code.into())),
        _ => RawFrame::Other,
    }
}

enum RawFrame {
    Close(Option<u16>),
    Other,
}

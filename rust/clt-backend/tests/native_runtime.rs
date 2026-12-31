//! Native process-level checks that do not touch real user services, wallpapers
//! or default companion ports.

use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;

async fn reserve_port() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind temporary port");
    let port = listener.local_addr().expect("local address").port();
    drop(listener);
    port
}

#[tokio::test]
async fn once_emits_a_json_snapshot_with_compatible_top_level_fields() {
    let exe = env!("CARGO_BIN_EXE_clt-backend");
    let output = Command::new(exe)
        .arg("--once")
        .stdin(Stdio::null())
        .output()
        .await
        .expect("run --once");
    assert!(output.status.success(), "--once failed: {}", String::from_utf8_lossy(&output.stderr));
    let value: Value = serde_json::from_slice(&output.stdout).expect("--once prints JSON only");
    assert_eq!(value["source"], "live");
    assert!(value["ts"].is_u64());
    assert!(value["host"]["hostname"].is_string());
    assert!(value["host"]["cpuModel"].is_string());
    assert!(value["metrics"]["cpuLoad"].is_number());
    assert!(value["metrics"]["memUsedPct"].is_number());
    assert!(value["processes"].is_array());
    assert!(value["network"].is_object());
    assert!(value["network"]["dns"].is_array());
}

#[tokio::test]
async fn tray_launcher_rejects_service_options_without_starting_any_ui() {
    let exe = env!("CARGO_BIN_EXE_clt-backend");
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(exe).args(["--tray", "--ai-bridge"]).stdin(Stdio::null()).output(),
    )
    .await
    .expect("tray validation must not block on a prompt or tray loop")
    .expect("run tray flag validation");
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("--tray is a standalone launcher"),
        "unexpected failure: {stderr}"
    );
}

#[cfg(windows)]
#[tokio::test]
async fn parent_watchdog_stops_the_backend_when_its_supervisor_exits() {
    let exe = env!("CARGO_BIN_EXE_clt-backend");
    let port = reserve_port().await;

    // A tiny long-running supervisor for this test only. Production code never
    // launches PowerShell.
    let mut parent = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 60"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .kill_on_drop(true)
        .spawn()
        .expect("spawn test supervisor");
    let parent_pid = parent.id().expect("supervisor pid").to_string();

    let mut child = Command::new(exe)
        .args([
            "--port",
            &port.to_string(),
            "--token",
            "watchdog-test-token-0123456789",
            "--interval",
            "1000",
            "--parent-pid",
            &parent_pid,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn watched backend");

    let connect = async {
        loop {
            if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(15), connect)
        .await
        .expect("watched backend starts listening while its parent is alive");

    parent.start_kill().expect("signal test supervisor");
    let _ = tokio::time::timeout(Duration::from_secs(5), parent.wait()).await;
    let exited = tokio::time::timeout(Duration::from_secs(10), child.wait()).await;
    match exited {
        Ok(Ok(status)) => assert!(status.success(), "watchdog exit should be clean"),
        Ok(Err(error)) => panic!("waiting for watched backend failed: {error}"),
        Err(_) => {
            let _ = child.kill().await;
            panic!("watched backend kept running after its supervising parent exited");
        }
    }
}

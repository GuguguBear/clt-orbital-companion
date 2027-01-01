//! Windows toast notification reader (WinRT UserNotificationListener).
//!
//! Only the identity of toasts present at startup is kept. Text is read only
//! for new toasts observed while this process is running, and is never written
//! to disk or logs. This mirrors companion/notifications.ps1.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use crate::protocol::{clean_text, Event};
use crate::server::CompanionState;

const SEEN_CAP: usize = 512;

pub fn spawn_monitor(
    state: Arc<CompanionState>,
    interval_ms: u64,
    stop: CancellationToken,
) -> std::thread::JoinHandle<()> {
    std::thread::Builder::new()
        .name("clt-toast".to_owned())
        .spawn(move || {
            if let Err(reason) = run_monitor(&state, interval_ms, &stop) {
                tracing::warn!(reason, "Windows toast notifications unavailable");
            }
            state.set_notifications_ready(false);
        })
        .expect("spawn toast monitor")
}

#[cfg(windows)]
fn run_monitor(
    state: &Arc<CompanionState>,
    interval_ms: u64,
    stop: &CancellationToken,
) -> Result<(), &'static str> {
    use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus};
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
        let listener = UserNotificationListener::Current().map_err(|_| "listener-unavailable")?;
        let mut status = listener.GetAccessStatus().map_err(|_| "status-failed")?;
        if status == UserNotificationListenerAccessStatus::Unspecified {
            status = listener
                .RequestAccessAsync()
                .and_then(|operation| operation.join())
                .map_err(|_| "permission-failed")?;
        }
        if status != UserNotificationListenerAccessStatus::Allowed {
            return Err("access-denied");
        }
        let baseline = active_toasts(&listener).map_err(|_| "baseline-failed")?;
        let mut seen = BoundedSeen::default();
        for item in &baseline {
            if let Some(key) = notification_key(item) {
                seen.insert(key);
            }
        }
        state.set_notifications_ready(true);
        tracing::info!(ignored = baseline.len(), "Windows notifications: live (new toasts only)");
        let mut failures = 0u32;
        loop {
            if stop.is_cancelled() {
                return Ok(());
            }
            if crate::service::wait_for_stop(stop, Duration::from_millis(interval_ms.max(250))) {
                return Ok(());
            }
            let active = match active_toasts(&listener) {
                Ok(items) => {
                    failures = 0;
                    items
                }
                Err(_) => {
                    failures += 1;
                    if failures >= 12 {
                        return Err("query-failed");
                    }
                    continue;
                }
            };
            let mut events = Vec::new();
            for item in &active {
                let Some(key) = notification_key(item) else { continue };
                if seen.contains(&key) {
                    continue;
                }
                seen.insert(key);
                if let Some(event) = event_from_notification(item) {
                    events.push(event);
                    if events.len() >= 32 {
                        let _ = state.events.send(std::mem::take(&mut events));
                    }
                }
            }
            if !events.is_empty() {
                let _ = state.events.send(events);
            }
        }
    }
}

#[cfg(not(windows))]
fn run_monitor(
    _state: &Arc<CompanionState>,
    _interval_ms: u64,
    _stop: &CancellationToken,
) -> Result<(), &'static str> {
    Err("not-windows")
}

#[derive(Default)]
struct BoundedSeen {
    set: HashSet<String>,
    order: VecDeque<String>,
}

impl BoundedSeen {
    fn contains(&self, key: &str) -> bool {
        self.set.contains(key)
    }

    fn insert(&mut self, key: String) {
        if !self.set.insert(key.clone()) {
            return;
        }
        self.order.push_back(key);
        while self.set.len() > SEEN_CAP {
            if let Some(old) = self.order.pop_front() {
                self.set.remove(&old);
            }
        }
    }
}

#[cfg(windows)]
fn active_toasts(
    listener: &windows::UI::Notifications::Management::UserNotificationListener,
) -> Result<Vec<windows::UI::Notifications::UserNotification>, ()> {
    use windows::UI::Notifications::NotificationKinds;
    let view = listener
        .GetNotificationsAsync(NotificationKinds::Toast)
        .and_then(|operation| operation.join())
        .map_err(|_| ())?;
    let count = view.Size().map_err(|_| ())?;
    let mut items = Vec::with_capacity(count as usize);
    for index in 0..count {
        if let Ok(item) = view.GetAt(index) {
            items.push(item);
        }
    }
    Ok(items)
}

#[cfg(windows)]
fn notification_key(item: &windows::UI::Notifications::UserNotification) -> Option<String> {
    let app_info = item.AppInfo().ok()?;
    let aumid = app_info.AppUserModelId().map(|value| value.to_string_lossy()).unwrap_or_default();
    let source_id = item.Id().map(|value| value.to_string()).unwrap_or_default();
    let ticks = item
        .CreationTime()
        .map(|value| value.universal_time.to_string())
        .unwrap_or_default();
    Some(format!("{aumid}|{source_id}|{ticks}"))
}

#[cfg(windows)]
fn event_from_notification(item: &windows::UI::Notifications::UserNotification) -> Option<Event> {
    let app_info = item.AppInfo().ok()?;
    let aumid = app_info.AppUserModelId().map(|value| value.to_string_lossy()).unwrap_or_default();
    let source_id = item.Id().map(|value| value.to_string()).unwrap_or_default();
    let created_ticks = item.CreationTime().map(|value| value.universal_time).unwrap_or(0);
    let created_ms = if created_ticks > 0 {
        (created_ticks / 10_000).saturating_sub(11_644_473_600_000)
    } else {
        crate::telemetry::now_ms() as i64
    };
    let display = app_info.DisplayInfo().ok();
    let mut app = display
        .as_ref()
        .and_then(|info| info.DisplayName().ok())
        .map(|value| value.to_string_lossy())
        .unwrap_or_default();
    if app.trim().is_empty() {
        app = display
            .as_ref()
            .and_then(|info| info.Description().ok())
            .map(|value| value.to_string_lossy())
            .unwrap_or_default();
    }
    if app.trim().is_empty() {
        app = aumid.clone();
    }
    let app = {
        let cleaned = clean_text(&app, 80);
        if cleaned.is_empty() { "Windows".to_owned() } else { cleaned }
    };

    let mut parts = Vec::new();
    if let Ok(notification) = item.Notification() {
        if let Ok(visual) = notification.Visual() {
            if let Ok(bindings) = visual.Bindings() {
                if let Ok(count) = bindings.Size() {
                    for binding_index in 0..count {
                        let Ok(binding) = bindings.GetAt(binding_index) else { continue };
                        let Ok(elements) = binding.GetTextElements() else { continue };
                        let Ok(element_count) = elements.Size() else { continue };
                        for element_index in 0..element_count {
                            let Ok(element) = elements.GetAt(element_index) else { continue };
                            let Ok(text) = element.Text() else { continue };
                            let text = text.to_string_lossy();
                            if !text.trim().is_empty() {
                                parts.push(text);
                            }
                        }
                    }
                }
            }
        }
    }
    if parts.is_empty() {
        return None;
    }
    let title = clean_text(&parts[0], 200);
    let body = if parts.len() > 1 {
        clean_text(&parts[1..].join(" · "), 500)
    } else {
        String::new()
    };
    if title.is_empty() && body.is_empty() {
        return None;
    }
    let ts = if created_ms > 0 { created_ms as u64 } else { crate::telemetry::now_ms() };
    let hash = {
        let digest = Sha256::digest(aumid.as_bytes());
        let text = hex::encode(&digest[..5]);
        if text.is_empty() { "app".to_owned() } else { text }
    };
    Some(Event {
        id: format!("win-{hash}-{source_id}-{ts}"),
        ts,
        bucket: "notification".to_owned(),
        app,
        title,
        body,
        severity: "info".to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_seen_evicts_oldest_entries() {
        let mut seen = BoundedSeen::default();
        for index in 0..(SEEN_CAP + 10) {
            seen.insert(format!("k{index}"));
        }
        assert_eq!(seen.order.len(), SEEN_CAP);
        assert!(!seen.contains("k0"));
        assert!(seen.contains(&format!("k{}", SEEN_CAP + 9)));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "depends on Windows notification access and installed toast sources"]
    fn probe_winrt_notification_listener_access() {
        use windows::UI::Notifications::NotificationKinds;
        use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus};
        use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
            let status = UserNotificationListener::Current()
                .ok()
                .and_then(|listener| listener.GetAccessStatus().ok())
                .map(|status| {
                    if status == UserNotificationListenerAccessStatus::Allowed {
                        "allowed"
                    } else if status == UserNotificationListenerAccessStatus::Denied {
                        "denied"
                    } else {
                        "unspecified"
                    }
                });
            let _ = NotificationKinds::Toast;
            println!("notification listener status={status:?}");
        }
    }
}

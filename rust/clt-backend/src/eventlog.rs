//! Native Windows Event Log reader (Win32 Event Log API).
//!
//! Mirrors `companion/eventlog.ps1`: polls only new Critical/Error (Level 1 and
//! 2) records in the System and Application logs. Records already present when
//! the monitor starts are used only as a per-channel RecordId baseline and are
//! never emitted. The Security log is never requested.
//!
//! Event text is untrusted: it is cleaned and truncated before it is placed in
//! a `clt-hud` v1 event. Event content is only sent to the HUD event channel;
//! it is never written to disk or to the tracing log.

use std::sync::Arc;
use std::time::Duration;

use tokio_util::sync::CancellationToken;

use crate::protocol::Event;
use crate::server::CompanionState;

/// Channels this module is allowed to query. The Security log is deliberately absent.
pub const LOG_CHANNELS: [&str; 2] = ["System", "Application"];
/// Poll interval used by the companion event-log helper.
pub const DEFAULT_INTERVAL_MS: u64 = 1600;
/// Lower bound for the configured interval (same floor as the PowerShell helper).
pub const MIN_INTERVAL_MS: u64 = 500;
/// Newest records fetched per channel per poll, and maximum events sent per batch.
pub const MAX_BATCH: usize = 16;
/// Failed poll rounds, with no successful round in between, before re-baselining.
pub const MAX_CONSECUTIVE_FAILURES: u32 = 12;
/// Delay before trying to establish a new baseline after the reader became unavailable.
const RETRY_DELAY_MS: u64 = 2500;
/// XPath filter: only Critical (1) and Error (2) records of the requested channel.
const LEVEL_QUERY: &str = "*[System[(Level=1 or Level=2)]]";
const APP_NAME: &str = "Windows Event Log";

/// One Win32 event reduced to the fields needed for a HUD event.
///
/// This is a plain data type so baseline/dedupe/conversion logic can be tested
/// without touching the live Windows Event Log.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawEvent {
    /// EventRecordID; monotonic within a channel (until the log is cleared).
    pub record_id: u64,
    pub event_id: u32,
    /// Event level: 1 = Critical, 2 = Error.
    pub level: u8,
    pub provider: String,
    /// Formatted message (may be empty when the publisher message DLL is unavailable).
    pub message: String,
    /// Event TimeCreated converted to Unix milliseconds; `None` falls back to "now".
    pub time_created_ms: Option<u64>,
}

/// Spawn the polling monitor. The returned handle mirrors `toast::spawn_monitor`.
///
/// The thread owns its baseline, retries by itself after the log becomes
/// unavailable, and updates `event_log_ready` on `CompanionState`.
pub fn spawn_monitor(
    state: Arc<CompanionState>,
    interval_ms: u64,
    stop: CancellationToken,
) -> std::thread::JoinHandle<()> {
    std::thread::Builder::new()
        .name("clt-eventlog".to_owned())
        .spawn(move || {
            run_monitor(&state, interval_ms, &stop);
            state.set_event_log_ready(false);
        })
        .expect("spawn event log monitor")
}

#[cfg(windows)]
fn run_monitor(state: &Arc<CompanionState>, interval_ms: u64, stop: &CancellationToken) {
    let poll_interval = Duration::from_millis(interval_ms.max(MIN_INTERVAL_MS));
    let retry_delay = Duration::from_millis(RETRY_DELAY_MS.max(interval_ms.max(MIN_INTERVAL_MS)));
    let mut unavailable_reported = false;
    loop {
        if stop.is_cancelled() {
            break;
        }
        let mut cursors: Vec<Cursor> = Vec::with_capacity(LOG_CHANNELS.len());
        for channel in LOG_CHANNELS {
            match win::latest_record_id(channel) {
                Ok(watermark) => cursors.push(Cursor { channel, watermark }),
                // A missing, disabled or unreadable channel is skipped; the
                // other channel can still provide useful events.
                Err(_) => {}
            }
        }
        if cursors.is_empty() {
            state.set_event_log_ready(false);
            // Retry quietly; only report the unavailable state once until it recovers.
            if !unavailable_reported {
                tracing::warn!(
                    "Windows event log unavailable (no readable System/Application channel); retrying"
                );
                unavailable_reported = true;
            }
            if crate::service::wait_for_stop(stop, retry_delay) {
                break;
            }
            continue;
        }
        unavailable_reported = false;

        state.set_event_log_ready(true);
        tracing::info!(
            logs = cursors.len(),
            "Windows event log: live (new System/Application Critical+Error records only; Security log not read)"
        );

        let reason = poll_session(state, &mut cursors, poll_interval, stop);
        if stop.is_cancelled() {
            break;
        }
        // Analogous to the PowerShell helper exiting and the companion
        // restarting it: drop the old watermark and baseline again.
        state.set_event_log_ready(false);
        tracing::warn!(reason, "Windows event log disconnected; retrying");
        if crate::service::wait_for_stop(stop, retry_delay) {
            break;
        }
    }
}

#[cfg(not(windows))]
fn run_monitor(_state: &Arc<CompanionState>, _interval_ms: u64, _stop: &CancellationToken) {
    tracing::warn!("Windows event log unavailable (not-windows)");
}

/// A channel and the highest RecordId already accounted for.
#[derive(Debug, Clone, Copy)]
struct Cursor {
    channel: &'static str,
    watermark: u64,
}

/// Polls the active channels until too many consecutive rounds fail.
///
/// Mirrors the PowerShell helper: records are fetched newest-first (up to
/// [`MAX_BATCH`]), fresh records (`RecordId > watermark`) are emitted oldest
/// first, the watermark advances to the newest fetched record on every
/// successful query, and a round with any failed channel counts as a failure.
/// A round without `hadRealFailure` resets the failure streak.
#[cfg(windows)]
fn poll_session(
    state: &Arc<CompanionState>,
    cursors: &mut [Cursor],
    poll_interval: Duration,
    stop: &CancellationToken,
) -> &'static str {
    let mut failures = FailureStreak::default();
    loop {
        if crate::service::wait_for_stop(stop, poll_interval) {
            return "stopped";
        }
        let now_ms = crate::telemetry::now_ms();
        let mut events: Vec<Event> = Vec::new();
        let mut round_failed = false;
        for cursor in cursors.iter_mut() {
            match win::query_channel(cursor.channel, MAX_BATCH) {
                Ok(records) => {
                    let capacity = MAX_BATCH.saturating_sub(events.len());
                    let fresh = collect_new_events(
                        cursor.channel,
                        &mut cursor.watermark,
                        &records,
                        now_ms,
                        capacity,
                    );
                    events.extend(fresh);
                }
                Err(_) => round_failed = true,
            }
        }
        if failures.record_round(round_failed) {
            return "query-failed";
        }
        if !events.is_empty() {
            // No subscribers is fine; the broadcast channel stays alive.
            let _ = state.events.send(events);
        }
    }
}

/// Consecutive failed poll rounds, reset by any fully successful round.
#[derive(Debug, Default)]
pub struct FailureStreak {
    consecutive: u32,
}

impl FailureStreak {
    /// Records one poll round. Returns `true` when the round hit the failure
    /// threshold (12 consecutive failed rounds), matching the helper's exit-5
    /// condition.
    pub fn record_round(&mut self, any_failure: bool) -> bool {
        if any_failure {
            self.consecutive = self.consecutive.saturating_add(1);
            self.consecutive >= MAX_CONSECUTIVE_FAILURES
        } else {
            self.consecutive = 0;
            false
        }
    }

    #[cfg(test)]
    pub fn consecutive(&self) -> u32 {
        self.consecutive
    }
}

/// PowerShell-style `Limit-Text`: optional first non-empty line, control
/// characters replaced by spaces, whitespace collapsed, trimmed, then cut to
/// `max_chars` characters and trimmed again.
pub fn limit_text(value: &str, max_chars: usize, first_line: bool) -> String {
    let source = if first_line {
        match value
            .split('\n')
            .map(str::trim)
            .find(|line| !line.is_empty())
        {
            Some(line) => line,
            None => return String::new(),
        }
    } else {
        value
    };
    let replaced: String = source
        .chars()
        .map(|c| if c.is_ascii_control() { ' ' } else { c })
        .collect();
    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > max_chars {
        collapsed
            .chars()
            .take(max_chars)
            .collect::<String>()
            .trim()
            .to_owned()
    } else {
        collapsed
    }
}

/// `System` -> `system`, `Application` -> `application`; all characters other
/// than ASCII letters/digits are dropped before lowercasing, like the helper.
pub fn log_key(channel: &str) -> String {
    channel
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// Converts a FILETIME (100 ns ticks since 1601) to Unix milliseconds.
/// Returns `None` for missing or pre-epoch values so callers can fall back to "now".
pub fn unix_ms_from_filetime(filetime: u64) -> Option<u64> {
    const FILETIME_UNIX_EPOCH_MS: u64 = 11_644_473_600_000;
    let millis = filetime / 10_000;
    let unix = millis.checked_sub(FILETIME_UNIX_EPOCH_MS)?;
    (unix > 0).then_some(unix)
}

/// Converts one raw record to the clt-hud v1 event shape. Returns `None` for
/// levels other than Critical (1) and Error (2).
pub fn event_from_record(channel: &str, record: &RawEvent, now_ms: u64) -> Option<Event> {
    if record.level != 1 && record.level != 2 {
        return None;
    }
    let mut provider = limit_text(&record.provider, 100, false);
    if provider.is_empty() {
        provider = "Windows".to_owned();
    }
    let title = {
        let text = limit_text(&record.message, 220, true);
        if text.is_empty() {
            format!("{provider} event {}", record.event_id)
        } else {
            text
        }
    };
    let severity = if record.level == 1 {
        "critical"
    } else {
        "warning"
    };
    let ts = record
        .time_created_ms
        .filter(|value| *value > 0)
        .unwrap_or(now_ms);
    let body_source = format!("{provider} - {channel} - Event {}", record.event_id);
    Some(Event {
        id: format!("eventlog-{}-{}", log_key(channel), record.record_id),
        ts,
        bucket: "security".to_owned(),
        app: APP_NAME.to_owned(),
        title,
        body: limit_text(&body_source, 600, false),
        severity: severity.to_owned(),
    })
}

/// Applies one successful channel query to its watermark and returns the new
/// events in ascending RecordId order.
///
/// * The watermark advances to the newest fetched RecordId even when the batch
///   cap drops some records, matching `Get-WinEvent -MaxEvents 16` semantics.
/// * Records at or below the previous watermark are never emitted.
/// * Duplicate record IDs inside a batch are emitted once.
/// * `capacity` caps emitted events but does not stop the watermark advancing.
pub fn collect_new_events(
    channel: &str,
    watermark: &mut u64,
    records: &[RawEvent],
    now_ms: u64,
    capacity: usize,
) -> Vec<Event> {
    let previous = *watermark;
    let highest = records
        .iter()
        .map(|record| record.record_id)
        .filter(|record_id| *record_id > 0)
        .max()
        .unwrap_or(0);
    if highest > previous {
        *watermark = highest;
    }
    if capacity == 0 {
        return Vec::new();
    }
    let mut fresh: Vec<&RawEvent> = records
        .iter()
        .filter(|record| record.record_id > previous && record.record_id > 0)
        .collect();
    fresh.sort_by_key(|record| record.record_id);
    fresh.dedup_by_key(|record| record.record_id);
    let mut events = Vec::new();
    for record in fresh {
        if events.len() >= capacity {
            break;
        }
        if let Some(event) = event_from_record(channel, record, now_ms) {
            events.push(event);
        }
    }
    events
}

/// Thin, safe-ish wrappers around the Win32 Event Log functions.
#[cfg(windows)]
mod win {
    use std::collections::HashMap;

    use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_ITEMS, WIN32_ERROR};
    use windows::Win32::System::EventLog::{
        EVT_HANDLE, EVT_VARIANT, EVT_VARIANT_TYPE_MASK, EvtClose, EvtCreateRenderContext,
        EvtFormatMessage, EvtFormatMessageEvent, EvtNext, EvtOpenPublisherMetadata, EvtQuery,
        EvtQueryChannelPath, EvtQueryReverseDirection, EvtRender, EvtRenderContextValues,
        EvtRenderEventValues, EvtVarTypeByte, EvtVarTypeFileTime, EvtVarTypeString,
        EvtVarTypeUInt16, EvtVarTypeUInt32, EvtVarTypeUInt64,
    };
    use windows::core::PCWSTR;

    use super::{LEVEL_QUERY, RawEvent, unix_ms_from_filetime};

    /// Render-context value paths, in the order read by [`read_record`].
    const VALUE_PATHS: [&str; 5] = [
        "Event/System/Provider/@Name",
        "Event/System/EventID",
        "Event/System/Level",
        "Event/System/TimeCreated/@SystemTime",
        "Event/System/EventRecordID",
    ];
    /// Upper bound for a single formatted message allocation (UTF-16 code units).
    const MAX_MESSAGE_CHARS: u32 = 1 << 20;

    /// Owns an `EVT_HANDLE` and closes it with `EvtClose`.
    struct OwnedEvt(EVT_HANDLE);

    impl OwnedEvt {
        fn new(handle: EVT_HANDLE) -> Self {
            Self(handle)
        }

        fn handle(&self) -> EVT_HANDLE {
            self.0
        }
    }

    impl Drop for OwnedEvt {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = EvtClose(self.0);
                }
            }
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn win_err(error: &windows::core::Error) -> u32 {
        WIN32_ERROR::from_error(error)
            .map(|value| value.0)
            .unwrap_or(error.code().0 as u32)
    }

    fn is_error(error: &windows::core::Error, expected: WIN32_ERROR) -> bool {
        WIN32_ERROR::from_error(error) == Some(expected)
    }

    fn render_context() -> Result<OwnedEvt, u32> {
        let paths: Vec<Vec<u16>> = VALUE_PATHS.into_iter().map(wide).collect();
        let pointers: Vec<PCWSTR> = paths.iter().map(|path| PCWSTR(path.as_ptr())).collect();
        let handle = unsafe { EvtCreateRenderContext(Some(&pointers), EvtRenderContextValues.0) }
            .map_err(|error| win_err(&error))?;
        Ok(OwnedEvt::new(handle))
    }

    /// Highest RecordId among current Critical/Error records in `channel`, or 0
    /// when the channel has no matching records. An unreadable channel is `Err`.
    pub(super) fn latest_record_id(channel: &str) -> Result<u64, u32> {
        let records = query_channel(channel, 1)?;
        Ok(records.first().map(|record| record.record_id).unwrap_or(0))
    }

    /// Returns up to `limit` newest matching records (newest first).
    pub(super) fn query_channel(channel: &str, limit: usize) -> Result<Vec<RawEvent>, u32> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let channel_w = wide(channel);
        let query_w = wide(LEVEL_QUERY);
        let flags = EvtQueryChannelPath.0 | EvtQueryReverseDirection.0;
        let resultset = unsafe {
            EvtQuery(
                None,
                PCWSTR(channel_w.as_ptr()),
                PCWSTR(query_w.as_ptr()),
                flags,
            )
        }
        .map(OwnedEvt::new)
        .map_err(|error| win_err(&error))?;
        let context = render_context()?;

        let mut raw_handles = vec![0isize; limit];
        let mut returned = 0u32;
        let next = unsafe { EvtNext(resultset.handle(), &mut raw_handles, 0, 0, &mut returned) };
        if let Err(error) = next {
            if !is_error(&error, ERROR_NO_MORE_ITEMS) {
                return Err(win_err(&error));
            }
        }
        let count = (returned as usize).min(raw_handles.len());
        // Take ownership of every returned handle before decoding so an early
        // error still closes all of them.
        let events: Vec<OwnedEvt> = raw_handles
            .into_iter()
            .take(count)
            .map(|raw| OwnedEvt::new(EVT_HANDLE(raw)))
            .collect();

        // Publisher metadata handles are formatting contexts for message
        // resources. Cache them per batch (at most `limit` entries) and let the
        // map close them when the query returns.
        let mut publishers: HashMap<String, Option<OwnedEvt>> = HashMap::new();
        let mut records = Vec::with_capacity(events.len());
        for event in &events {
            records.push(read_record(&context, event, &mut publishers)?);
        }
        Ok(records)
    }

    /// Decodes the five rendered system properties and the formatted message.
    /// A missing message is not an error; a missing RecordId is.
    fn read_record(
        context: &OwnedEvt,
        event: &OwnedEvt,
        publishers: &mut HashMap<String, Option<OwnedEvt>>,
    ) -> Result<RawEvent, u32> {
        let values = render_values(context, event)?;
        let provider = values.first().and_then(variant_string).unwrap_or_default();
        let event_id = values
            .get(1)
            .and_then(variant_u64)
            .and_then(|value| u32::try_from(value).ok())
            .unwrap_or(0);
        let level = values.get(2).and_then(variant_level).unwrap_or(0);
        let time_created_ms = values
            .get(3)
            .and_then(variant_filetime)
            .and_then(unix_ms_from_filetime);
        let record_id = values.get(4).and_then(variant_u64).unwrap_or(0);
        if record_id == 0 {
            return Err(0);
        }
        let message =
            format_message(event, publisher_metadata(&provider, publishers)).unwrap_or_default();
        Ok(RawEvent {
            record_id,
            event_id,
            level,
            provider,
            message,
            time_created_ms,
        })
    }

    fn render_values(context: &OwnedEvt, event: &OwnedEvt) -> Result<Vec<EVT_VARIANT>, u32> {
        let mut used = 0u32;
        let mut property_count = 0u32;
        let first = unsafe {
            EvtRender(
                Some(context.handle()),
                event.handle(),
                EvtRenderEventValues.0,
                0,
                None,
                &mut used,
                &mut property_count,
            )
        };
        if let Err(error) = first {
            if !is_error(&error, ERROR_INSUFFICIENT_BUFFER) {
                return Err(win_err(&error));
            }
        }
        if used == 0 {
            return Ok(Vec::new());
        }
        let variant_size = std::mem::size_of::<EVT_VARIANT>();
        let count = (used as usize).div_ceil(variant_size);
        let mut buffer = vec![EVT_VARIANT::default(); count];
        let mut used_second = 0u32;
        let mut property_count_second = 0u32;
        let byte_len = u32::try_from(count.saturating_mul(variant_size)).map_err(|_| 0u32)?;
        unsafe {
            EvtRender(
                Some(context.handle()),
                event.handle(),
                EvtRenderEventValues.0,
                byte_len,
                Some(buffer.as_mut_ptr().cast()),
                &mut used_second,
                &mut property_count_second,
            )
        }
        .map_err(|error| win_err(&error))?;
        buffer.truncate((property_count_second as usize).min(buffer.len()));
        Ok(buffer)
    }

    /// Opens (and caches) the publisher metadata used as the formatting context
    /// for `EvtFormatMessage`. A provider may have no message resources, so a
    /// failure is cached as `None` for this batch.
    fn publisher_metadata<'a>(
        provider: &str,
        cache: &'a mut HashMap<String, Option<OwnedEvt>>,
    ) -> Option<&'a OwnedEvt> {
        if provider.is_empty() {
            return None;
        }
        cache
            .entry(provider.to_owned())
            .or_insert_with(|| {
                let provider_w = wide(provider);
                unsafe {
                    EvtOpenPublisherMetadata(
                        None,
                        PCWSTR(provider_w.as_ptr()),
                        PCWSTR::null(),
                        0,
                        0,
                    )
                }
                .ok()
                .map(OwnedEvt::new)
            })
            .as_ref()
    }

    fn format_message(event: &OwnedEvt, publisher: Option<&OwnedEvt>) -> Option<String> {
        if let Some(metadata) = publisher {
            if let Some(text) = format_message_with(Some(metadata.handle()), event) {
                return Some(text);
            }
        }
        // Forwarded events carry their own RenderingInfo, and Winmeta-owned
        // strings can be formatted without publisher metadata.
        format_message_with(None, event)
    }

    fn format_message_with(metadata: Option<EVT_HANDLE>, event: &OwnedEvt) -> Option<String> {
        let mut used = 0u32;
        let first = unsafe {
            EvtFormatMessage(
                metadata,
                Some(event.handle()),
                0,
                None,
                EvtFormatMessageEvent.0,
                None,
                &mut used,
            )
        };
        if let Err(error) = first {
            if !is_error(&error, ERROR_INSUFFICIENT_BUFFER) {
                return None;
            }
        }
        if used == 0 || used > MAX_MESSAGE_CHARS {
            return None;
        }
        let mut buffer = vec![0u16; used as usize];
        let mut used_second = 0u32;
        unsafe {
            EvtFormatMessage(
                metadata,
                Some(event.handle()),
                0,
                None,
                EvtFormatMessageEvent.0,
                Some(&mut buffer),
                &mut used_second,
            )
        }
        .ok()?;
        let mut length = (used_second as usize).min(buffer.len());
        if length > 0 && buffer[length - 1] == 0 {
            length -= 1;
        }
        Some(String::from_utf16_lossy(&buffer[..length]))
    }

    fn variant_string(variant: &EVT_VARIANT) -> Option<String> {
        if variant.Type & EVT_VARIANT_TYPE_MASK != EvtVarTypeString.0 as u32 {
            return None;
        }
        let pointer = unsafe { variant.Anonymous.StringVal };
        if pointer.is_null() {
            return None;
        }
        Some(String::from_utf16_lossy(unsafe { pointer.as_wide() }))
    }

    fn variant_u64(variant: &EVT_VARIANT) -> Option<u64> {
        let kind = variant.Type & EVT_VARIANT_TYPE_MASK;
        if kind == EvtVarTypeUInt64.0 as u32 {
            Some(unsafe { variant.Anonymous.UInt64Val })
        } else if kind == EvtVarTypeUInt32.0 as u32 {
            Some(unsafe { variant.Anonymous.UInt32Val } as u64)
        } else if kind == EvtVarTypeUInt16.0 as u32 {
            Some(unsafe { variant.Anonymous.UInt16Val } as u64)
        } else {
            None
        }
    }

    fn variant_level(variant: &EVT_VARIANT) -> Option<u8> {
        let kind = variant.Type & EVT_VARIANT_TYPE_MASK;
        if kind == EvtVarTypeByte.0 as u32 {
            Some(unsafe { variant.Anonymous.ByteVal })
        } else if kind == EvtVarTypeUInt16.0 as u32 {
            u8::try_from(unsafe { variant.Anonymous.UInt16Val }).ok()
        } else if kind == EvtVarTypeUInt32.0 as u32 {
            u8::try_from(unsafe { variant.Anonymous.UInt32Val }).ok()
        } else {
            None
        }
    }

    fn variant_filetime(variant: &EVT_VARIANT) -> Option<u64> {
        if variant.Type & EVT_VARIANT_TYPE_MASK == EvtVarTypeFileTime.0 as u32 {
            Some(unsafe { variant.Anonymous.FileTimeVal })
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(record_id: u64, level: u8, provider: &str, message: &str, event_id: u32) -> RawEvent {
        RawEvent {
            record_id,
            event_id,
            level,
            provider: provider.to_owned(),
            message: message.to_owned(),
            time_created_ms: Some(1_700_000_000_000),
        }
    }

    #[test]
    fn limit_text_matches_helper_cleaning_and_limits() {
        assert_eq!(
            limit_text("  first line \r\nsecond line", 220, true),
            "first line"
        );
        assert_eq!(limit_text("\n\n  \nsecond\nthird", 220, true), "second");
        assert_eq!(limit_text("keep\nnext", 100, true), "keep");
        assert_eq!(
            limit_text("a\u{0000}b\tc\u{007f}d\r\ne", 220, false),
            "a b c d e"
        );
        assert_eq!(
            limit_text("  one   two\tthree  ", 220, false),
            "one two three"
        );
        assert_eq!(limit_text("", 220, false), "");
        assert_eq!(limit_text("abcdefghij", 5, false), "abcde");
        assert_eq!(
            limit_text("abcde fghij", 6, false),
            "abcde",
            "limit is applied before the final trim"
        );
        assert_eq!(
            limit_text(&"x".repeat(300), 220, false).chars().count(),
            220
        );
    }

    #[test]
    fn converts_critical_and_error_records_to_clt_hud_v1_shape() {
        let record = raw(
            42,
            1,
            "Microsoft-Windows-Ntfs",
            "Disk error fixture\nsecond line",
            7,
        );
        let event =
            event_from_record("System", &record, 1_700_000_000_999).expect("critical event");
        assert_eq!(event.id, "eventlog-system-42");
        assert_eq!(event.ts, 1_700_000_000_000);
        assert_eq!(event.bucket, "security");
        assert_eq!(event.app, "Windows Event Log");
        assert_eq!(event.title, "Disk error fixture");
        assert_eq!(event.body, "Microsoft-Windows-Ntfs - System - Event 7");
        assert_eq!(event.severity, "critical");

        let error = raw(
            43,
            2,
            "Application Error",
            "Application crash fixture",
            1000,
        );
        let event =
            event_from_record("Application", &error, 1_700_000_000_999).expect("error event");
        assert_eq!(event.id, "eventlog-application-43");
        assert_eq!(event.severity, "warning");
        assert_eq!(event.title, "Application crash fixture");
        assert_eq!(event.body, "Application Error - Application - Event 1000");

        // Only Critical and Error are eligible; Warning (3) and Information (4) are not.
        assert!(event_from_record("System", &raw(44, 3, "P", "warning", 1), 1).is_none());
        assert!(event_from_record("System", &raw(45, 4, "P", "info", 1), 1).is_none());
        assert!(event_from_record("System", &raw(46, 0, "P", "log always", 1), 1).is_none());
    }

    #[test]
    fn falls_back_when_provider_message_or_timestamp_is_missing_or_oversized() {
        let mut record = raw(7, 2, "  ", "", 7031);
        record.time_created_ms = None;
        let event = event_from_record("System", &record, 1234).unwrap();
        assert_eq!(event.title, "Windows event 7031");
        assert_eq!(event.body, "Windows - System - Event 7031");
        assert_eq!(event.ts, 1234);

        let record = RawEvent {
            record_id: 8,
            event_id: 99,
            level: 1,
            provider: "P".repeat(200),
            message: "line one ".repeat(80),
            time_created_ms: Some(0),
        };
        let event = event_from_record("System", &record, 4321).unwrap();
        assert_eq!(event.title.chars().count(), 220);
        assert_eq!(
            event.body,
            format!("{} - System - Event 99", "P".repeat(100))
        );
        assert!(event.body.chars().count() <= 600);
        assert_eq!(event.ts, 4321, "missing timestamp falls back to now");

        let long_provider = "Q".repeat(50);
        let record = raw(9, 2, &long_provider, "", 5);
        let event = event_from_record("Application", &record, 1).unwrap();
        assert_eq!(event.title, format!("{long_provider} event 5"));
        assert_eq!(
            event.body,
            format!("{long_provider} - Application - Event 5")
        );
    }

    #[test]
    fn baseline_dedupes_existing_records_and_emits_only_new_ones_in_order() {
        let mut watermark = 100u64;
        let records = vec![
            raw(103, 2, "P", "third", 3),
            raw(101, 2, "P", "first", 1),
            raw(100, 2, "P", "existing", 0),
            raw(102, 1, "P", "second", 2),
        ];
        let events = collect_new_events("System", &mut watermark, &records, 10, MAX_BATCH);
        assert_eq!(watermark, 103);
        assert_eq!(
            events
                .iter()
                .map(|event| event.id.as_str())
                .collect::<Vec<_>>(),
            vec![
                "eventlog-system-101",
                "eventlog-system-102",
                "eventlog-system-103"
            ]
        );
        assert_eq!(events[0].title, "first");
        assert_eq!(events[1].severity, "critical");
        assert_eq!(events[2].severity, "warning");

        // Re-reading the same newest records (e.g. poll overlap) emits nothing.
        let again = collect_new_events("System", &mut watermark, &records, 11, MAX_BATCH);
        assert!(again.is_empty());
        assert_eq!(watermark, 103);

        // Existing records at startup are ignored: the newest one is the baseline.
        let mut baseline = 500u64;
        let startup = vec![
            raw(500, 1, "P", "already there", 77),
            raw(499, 2, "P", "older", 76),
        ];
        assert!(
            collect_new_events("Application", &mut baseline, &startup, 10, MAX_BATCH).is_empty()
        );
        assert_eq!(baseline, 500);

        // An empty batch (no matching records yet) keeps the watermark.
        assert!(collect_new_events("Application", &mut baseline, &[], 10, MAX_BATCH).is_empty());
        assert_eq!(baseline, 500);

        // A channel that was empty at baseline (watermark 0) emits its first records.
        let mut empty = 0u64;
        let fresh = collect_new_events(
            "Application",
            &mut empty,
            &[raw(1, 2, "P", "first ever", 5)],
            10,
            MAX_BATCH,
        );
        assert_eq!(fresh.len(), 1);
        assert_eq!(empty, 1);
    }

    #[test]
    fn batch_cap_limits_emitted_events_but_still_advances_watermark_and_dedupes_ids() {
        let mut watermark = 0u64;
        let records: Vec<RawEvent> = (1..=20)
            .rev()
            .map(|id| raw(id, 2, "P", "msg", id as u32))
            .collect();
        let events = collect_new_events("System", &mut watermark, &records, 10, 5);
        assert_eq!(watermark, 20, "watermark follows the newest fetched record");
        assert_eq!(
            events
                .iter()
                .map(|event| event.id.clone())
                .collect::<Vec<_>>(),
            (1..=5)
                .map(|id| format!("eventlog-system-{id}"))
                .collect::<Vec<_>>(),
            "oldest fresh records are emitted first up to the cap"
        );
        assert!(collect_new_events("System", &mut watermark, &records, 10, 5).is_empty());

        // A zero capacity still advances the watermark but emits nothing.
        let mut saturated = 0u64;
        assert!(collect_new_events("System", &mut saturated, &records, 10, 0).is_empty());
        assert_eq!(saturated, 20);

        // Duplicate RecordIds within one batch are emitted once.
        let mut watermark = 0u64;
        let duplicate = vec![
            raw(7, 2, "P", "a", 1),
            raw(7, 2, "P", "a", 1),
            raw(8, 2, "P", "b", 2),
        ];
        let events = collect_new_events("System", &mut watermark, &duplicate, 10, MAX_BATCH);
        assert_eq!(events.len(), 2);
        assert_eq!(watermark, 8);

        // RecordId 0 is malformed and never emitted or allowed to move the watermark.
        let mut zero = 0u64;
        assert!(
            collect_new_events(
                "System",
                &mut zero,
                &[raw(0, 2, "P", "bad", 1)],
                10,
                MAX_BATCH
            )
            .is_empty()
        );
        assert_eq!(zero, 0);
    }

    #[test]
    fn failure_streak_trips_after_twelve_consecutive_failed_rounds_and_resets_on_success() {
        let mut streak = FailureStreak::default();
        for round in 1..MAX_CONSECUTIVE_FAILURES {
            assert!(
                !streak.record_round(true),
                "round {round} must not trip the threshold"
            );
        }
        assert_eq!(streak.consecutive(), MAX_CONSECUTIVE_FAILURES - 1);
        assert!(
            !streak.record_round(false),
            "a fully successful round resets the streak"
        );
        assert_eq!(streak.consecutive(), 0);
        for _ in 0..(MAX_CONSECUTIVE_FAILURES - 1) {
            assert!(!streak.record_round(true));
        }
        assert!(
            streak.record_round(true),
            "twelfth consecutive failure trips the threshold"
        );
        assert_eq!(streak.consecutive(), MAX_CONSECUTIVE_FAILURES);
    }

    #[test]
    fn filetime_and_log_keys_match_helper_contract() {
        assert_eq!(unix_ms_from_filetime(116_444_736_000_000_000), None);
        assert_eq!(unix_ms_from_filetime(116_444_736_010_000_000), Some(1_000));
        assert_eq!(
            unix_ms_from_filetime(133_444_736_000_000_000),
            Some(1_700_000_000_000)
        );
        assert_eq!(unix_ms_from_filetime(0), None);
        assert_eq!(log_key("System"), "system");
        assert_eq!(log_key("Application"), "application");
        assert_eq!(
            log_key("Microsoft-Windows/Foo Bar"),
            "microsoftwindowsfoobar"
        );
        assert_eq!(LOG_CHANNELS, ["System", "Application"]);
        assert!(
            !LOG_CHANNELS
                .iter()
                .any(|name| name.eq_ignore_ascii_case("Security")),
            "the Security log must never be queried"
        );
        assert_eq!(DEFAULT_INTERVAL_MS, 1600);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "reads the live Windows System/Application event logs"]
    fn probe_windows_event_log_channels() {
        let now = crate::telemetry::now_ms();
        for channel in LOG_CHANNELS {
            match win::latest_record_id(channel) {
                Ok(baseline) => match win::query_channel(channel, MAX_BATCH) {
                    Ok(records) => {
                        // Aggregate diagnostics only: never print event text.
                        let critical = records.iter().filter(|record| record.level == 1).count();
                        let error = records.iter().filter(|record| record.level == 2).count();
                        let formatted = records
                            .iter()
                            .filter(|record| !record.message.trim().is_empty())
                            .count();
                        let converted: Vec<Event> = records
                            .iter()
                            .filter_map(|record| event_from_record(channel, record, now))
                            .collect();
                        let max_title = converted
                            .iter()
                            .map(|event| event.title.chars().count())
                            .max()
                            .unwrap_or(0);
                        let max_body = converted
                            .iter()
                            .map(|event| event.body.chars().count())
                            .max()
                            .unwrap_or(0);
                        let newest_first = records
                            .windows(2)
                            .all(|pair| pair[0].record_id > pair[1].record_id);
                        let baseline_matches_newest = records
                            .first()
                            .is_some_and(|record| record.record_id == baseline);
                        println!(
                            "{channel}: baseline={baseline} recent={} critical={critical} error={error} formatted={formatted} converted={} newest_first={newest_first} baseline_matches_newest={baseline_matches_newest} max_title={max_title} max_body={max_body}",
                            records.len(),
                            converted.len()
                        );
                    }
                    Err(code) => println!(
                        "{channel}: baseline={baseline} recent query failed code={code:#x}"
                    ),
                },
                Err(code) => println!("{channel}: unavailable code={code:#x}"),
            }
        }
    }
}

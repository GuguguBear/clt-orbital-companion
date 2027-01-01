//! Pure helpers for the Rust AI Bridge.
//!
//! Every function here is a close port of a helper in `ai/bridge.mjs`,
//! `ai/providers.mjs` or `ai/assistant.mjs`: token/origin checks, secret
//! redaction, request-value validation, cached model sanitising, the assistant
//! system prompt / read-only desktop context builders and a few JavaScript
//! compatible string/number routines.  Nothing in this file touches the
//! network, the filesystem or global state.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::fmt;

use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, TimeZone};
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use url::Url;

use crate::ai_providers::{ModelInfo, ProviderDef};

/* -------------------------------------------------------------------------- */
/* Protocol constants (mirrors ai/bridge.mjs)                                  */
/* -------------------------------------------------------------------------- */

pub const AI_BRIDGE_VERSION: &str = env!("CLT_APP_VERSION");
pub const AI_BRIDGE_SERVER: &str = "clt-ai-bridge";
pub const AI_HUD_IDLE_AFTER_DONE_MS: u64 = 10_000;
pub const DEFAULT_REFRESH_MS: u64 = 6 * 60 * 60 * 1000;
pub const MIN_REFRESH_MS: u64 = 60 * 1000;
pub const MAX_REFRESH_MS: u64 = 30 * 24 * 60 * 60 * 1000;
pub const MAX_BODY_BYTES: usize = 512 * 1024;
pub const MAX_MESSAGES: usize = 24;
pub const MAX_MESSAGE_CHARS: usize = 12_000;
pub const MAX_TOTAL_CHARS: usize = 60_000;
pub const MAX_ASSISTANT_CHARS: usize = 32_000;
pub const MAX_HUD_USER_CHARS: usize = 1_600;
pub const MAX_HUD_ASSISTANT_CHARS: usize = 6_000;
pub const MAX_ERROR_CHARS: usize = 360;
pub const MAX_MODELS_PER_PROVIDER: usize = 5_000;
pub const MAX_HISTORY_MESSAGES: usize = 12;
pub const MAX_HISTORY_CHARS: usize = 24_000;
pub const MAX_STT_MODEL_CHARS: usize = 120;
pub const MAX_ASSISTANT_CONTEXT_CHARS: usize = 1_800;
pub const MODEL_TIMEOUT_SECS: u64 = 20;
pub const CHAT_TIMEOUT_SECS: u64 = 180;
pub const HEARTBEAT_MS: u64 = 30_000;
pub const MAX_WS_MESSAGE_BYTES: usize = 64 * 1024;
pub const MAX_WS_TEXT_BYTES: usize = 4_096;
pub const MAX_KEY_CHARS: usize = 512;
pub const MAX_BASE_URL_CHARS: usize = 500;

pub const DEFAULT_SYSTEM_PROMPT: &str = "你是 CLT // ORBITAL 桌面 HUD 的 AI 助手。\n作为 HUD 里的智能核心，用简洁、准确、可执行的方式回答。\n默认使用用户当前使用的语言；除非用户要求细节，否则优先给出直接答案，避免冗长客套。\n不要声称能读取系统遥测、通知、屏幕、剪贴板或文件，除非用户在对话中提供了这些内容。";

/// Same-origin console fonts. This is an explicit allow-list; the console never
/// loads a CDN, a remote stylesheet or a user-supplied path.
pub const CONSOLE_FONT_FILES: [&str; 7] = [
    "Rajdhani-Regular.woff2",
    "Rajdhani-SemiBold.woff2",
    "Rajdhani-Bold.woff2",
    "Orbitron-Medium.woff2",
    "JetBrainsMono-Regular.woff2",
    "JetBrainsMono-Medium.woff2",
    "JetBrainsMono-SemiBold.woff2",
];

pub const ADMIN_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub const STATIC_HEADERS: [(&str, &str); 4] = [
    ("x-content-type-options", "nosniff"),
    ("referrer-policy", "no-referrer"),
    ("x-frame-options", "DENY"),
    ("permissions-policy", "microphone=(self), camera=(), geolocation=()"),
];

/* -------------------------------------------------------------------------- */
/* Errors                                                                      */
/* -------------------------------------------------------------------------- */

/// An HTTP error carrying the exact status/message shape `sendError` uses in
/// the Node bridge. `allow` is only set for 405 responses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpError {
    pub(crate) status: u16,
    pub(crate) message: String,
    pub(crate) allow: Option<&'static str>,
}

impl HttpError {
    pub(crate) fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            allow: None,
        }
    }

    pub(crate) fn with_allow(mut self, allow: &'static str) -> Self {
        self.allow = Some(allow);
        self
    }

    #[allow(dead_code)]
    pub fn status(&self) -> u16 {
        self.status
    }

    #[allow(dead_code)]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for HttpError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "HTTP {}: {}", self.status, self.message)
    }
}

impl std::error::Error for HttpError {}

/* -------------------------------------------------------------------------- */
/* Token, bearer and origin checks                                             */
/* -------------------------------------------------------------------------- */

/// Constant-time token comparison over SHA-256 digests (`tokenMatches`).
/// Missing or empty values never match.
pub fn token_matches(provided: &str, expected: &str) -> bool {
    if provided.is_empty() || expected.is_empty() {
        return false;
    }
    let left = Sha256::digest(provided.as_bytes());
    let right = Sha256::digest(expected.as_bytes());
    left.ct_eq(&right).into()
}

/// `bearerToken(req)`: `/^Bearer\s+/i` followed by trimming.
pub fn bearer_token(header: Option<&str>) -> String {
    let Some(header) = header else {
        return String::new();
    };
    let bytes = header.as_bytes();
    if bytes.len() < 6 || !bytes[..6].eq_ignore_ascii_case(b"bearer") {
        return String::new();
    }
    // Index 6 is a char boundary because the first six bytes are ASCII.
    let rest = &header[6..];
    let after_space = rest.trim_start();
    if after_space.len() == rest.len() {
        // No whitespace after "Bearer" -> the regex does not match.
        return String::new();
    }
    after_space.trim().to_string()
}

/// `providedToken(req)`: a non-empty `X-CLT-AI-Token` wins, then Bearer.
pub fn provided_token(direct: Option<&str>, authorization: Option<&str>) -> String {
    if let Some(value) = direct {
        if !value.is_empty() {
            return value.to_string();
        }
    }
    bearer_token(authorization)
}

/// `isAllowedOrigin(origin)`: no Origin, `null`, `file://` or a loopback
/// http(s) origin. Everything else (including malformed origins) is rejected.
pub fn origin_allowed(origin: Option<&str>) -> bool {
    let Some(origin) = origin else {
        return true;
    };
    if origin.is_empty() || origin == "null" || origin.starts_with("file://") {
        return true;
    }
    match Url::parse(origin) {
        Ok(url) => {
            matches!(url.scheme(), "http" | "https")
                && matches!(
                    url.host_str(),
                    Some("localhost") | Some("127.0.0.1") | Some("::1") | Some("[::1]")
                )
        }
        Err(_) => false,
    }
}

/* -------------------------------------------------------------------------- */
/* Small text helpers                                                          */
/* -------------------------------------------------------------------------- */

pub(crate) fn take_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

pub(crate) fn is_control_char(ch: char) -> bool {
    matches!(ch, '\u{0000}'..='\u{001f}' | '\u{007f}')
}

/// `Math.round` for finite values (rounds .5 towards +infinity).
pub(crate) fn js_round(value: f64) -> f64 {
    (value + 0.5).floor()
}

pub(crate) fn js_round_i64(value: f64) -> Option<i64> {
    if !value.is_finite() {
        return None;
    }
    Some(js_round(value) as i64)
}

fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => "null".to_string(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

fn first_non_null<'a>(object: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .filter_map(|key| object.get(*key))
        .find(|value| !value.is_null())
}

/// `maskSecret(key)`: eight bullets, plus the last four characters only when
/// the key is longer than ten characters. The full key never leaves the process.
pub fn mask_secret(key: &str) -> String {
    if key.is_empty() {
        return String::new();
    }
    let count = key.chars().count();
    if count <= 10 {
        return "••••••••".to_string();
    }
    let tail: String = key.chars().skip(count - 4).collect();
    format!("••••••••{tail}")
}

fn is_bearer_token_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '~' | '+' | '/' | '=' | '-')
}

/// Replace `Bearer <token>` (case-insensitive keyword, 8+ token chars) with
/// `Bearer [redacted]`, matching `/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi`.
fn redact_bearer_tokens(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < chars.len() {
        let is_bearer = index + 6 <= chars.len()
            && chars[index..index + 6]
                .iter()
                .zip("bearer".chars())
                .all(|(actual, expected)| actual.eq_ignore_ascii_case(&expected));
        if is_bearer {
            let mut cursor = index + 6;
            let whitespace_start = cursor;
            while cursor < chars.len() && chars[cursor].is_whitespace() {
                cursor += 1;
            }
            if cursor > whitespace_start {
                let token_start = cursor;
                while cursor < chars.len() && is_bearer_token_char(chars[cursor]) {
                    cursor += 1;
                }
                if cursor - token_start >= 8 {
                    out.push_str("Bearer [redacted]");
                    index = cursor;
                    continue;
                }
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn is_js_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

fn is_sk_token_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'
}

/// Redact `\bsk-[A-Za-z0-9_-]{12,}\b` tokens, reproducing the trailing-boundary
/// backtracking so trailing hyphens stay untouched.
fn redact_sk_tokens(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < chars.len() {
        let at_boundary = index == 0 || !is_js_word_char(chars[index - 1]);
        if at_boundary
            && index + 3 <= chars.len()
            && chars[index] == 's'
            && chars[index + 1] == 'k'
            && chars[index + 2] == '-'
        {
            let token_start = index + 3;
            let mut token_end = token_start;
            while token_end < chars.len() && is_sk_token_char(chars[token_end]) {
                token_end += 1;
            }
            let mut match_end = token_end;
            while match_end > token_start && !is_js_word_char(chars[match_end - 1]) {
                match_end -= 1;
            }
            if match_end - token_start >= 12 {
                out.push_str("[redacted]");
                index = match_end;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

/// `redactText(value, key)`: remove the caller's key, Bearer/sk tokens and
/// control characters, collapse whitespace, trim and cap at 360 characters.
pub fn redact_text(value: &str, key: &str) -> String {
    let mut out = value.to_string();
    if !key.is_empty() {
        out = out.replace(key, "[redacted]");
    }
    let out = redact_bearer_tokens(&out);
    let out = redact_sk_tokens(&out);
    let mut flattened = String::with_capacity(out.len());
    let mut in_control_run = false;
    for ch in out.chars() {
        if is_control_char(ch) {
            if !in_control_run {
                flattened.push(' ');
                in_control_run = true;
            }
        } else {
            in_control_run = false;
            flattened.push(ch);
        }
    }
    let collapsed = flattened.split_whitespace().collect::<Vec<_>>().join(" ");
    take_chars(&collapsed, MAX_ERROR_CHARS).trim().to_string()
}

/// `cleanError(err, key)` for an already-extracted error message. Provider
/// adapters in `ai_providers` already map timeouts/transport failures to the
/// same Chinese strings the JavaScript provider layer used, so this handles the
/// remaining fetch/URL fallbacks plus redaction.
pub fn clean_error(message: &str, key: &str) -> String {
    let mut message = message.to_string();
    if message.is_empty() {
        message = "未知错误".to_string();
    }
    let lower = message.to_ascii_lowercase();
    if lower.contains("fetch failed") {
        message = "无法连接厂商 API".to_string();
    }
    if lower.contains("invalid url") || lower.contains("failed to parse url") {
        message = "Base URL 无效".to_string();
    }
    let redacted = redact_text(&message, key);
    if redacted.is_empty() {
        "未知错误".to_string()
    } else {
        redacted
    }
}

/// `clipDialogue(value, max)`: keep line breaks, replace other control
/// characters with spaces, normalise CRLF/CR to LF and clip to `max` chars.
pub fn clip_dialogue(value: &str, max: usize) -> String {
    let normalized = value.replace("\r\n", "\n").replace('\r', "\n");
    normalized
        .chars()
        .take(max)
        .map(|ch| {
            if matches!(
                ch,
                '\u{0000}'..='\u{0008}' | '\u{000b}' | '\u{000c}' | '\u{000e}'..='\u{001f}' | '\u{007f}'
            ) {
                ' '
            } else {
                ch
            }
        })
        .collect()
}

/// Clip a dialogue field coming from JSON: non-strings become the empty string,
/// exactly like `clipDialogue(body.x, max)` in JavaScript.
pub(crate) fn clip_dialogue_value(value: Option<&Value>, max: usize) -> String {
    match value {
        Some(Value::String(text)) => clip_dialogue(text, max),
        _ => String::new(),
    }
}

/* -------------------------------------------------------------------------- */
/* Request value validation                                                    */
/* -------------------------------------------------------------------------- */

/// `validateKey(value)`. Trims first, then enforces <= 512 chars and no control
/// characters in the trimmed value.
pub fn validate_key(value: &Value) -> Result<String, HttpError> {
    let Some(text) = value.as_str() else {
        return Err(HttpError::new(400, "API Key 必须是字符串"));
    };
    let text = text.trim();
    if text.chars().count() > MAX_KEY_CHARS {
        return Err(HttpError::new(400, "API Key 过长（最多 512 字符）"));
    }
    if text.chars().any(is_control_char) {
        return Err(HttpError::new(400, "API Key 包含非法控制字符"));
    }
    Ok(text.to_string())
}

/// `validateBaseUrl(value)`: empty is allowed and clears the override; otherwise
/// an absolute http(s) URL without credentials or a fragment, with trailing
/// slashes stripped from the trimmed original text.
pub fn validate_base_url(value: &str) -> Result<String, HttpError> {
    let text = value.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    if text.chars().count() > MAX_BASE_URL_CHARS {
        return Err(HttpError::new(400, "Base URL 过长（最多 500 字符）"));
    }
    let parsed = Url::parse(text).map_err(|_| {
        HttpError::new(
            400,
            "Base URL 无效，请输入 http:// 或 https:// 开头的地址",
        )
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(HttpError::new(400, "Base URL 只支持 http:// 或 https://"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some_and(|value| !value.is_empty()) {
        return Err(HttpError::new(400, "Base URL 不能包含用户名或密码"));
    }
    if parsed.fragment().is_some_and(|fragment| !fragment.is_empty()) {
        return Err(HttpError::new(400, "Base URL 不能包含 # 片段"));
    }
    Ok(text.trim_end_matches('/').to_string())
}

/* -------------------------------------------------------------------------- */
/* Refresh interval options                                                    */
/* -------------------------------------------------------------------------- */

/// `resolveRefreshInterval(env.CLT_AI_MODEL_REFRESH_MS)`: empty/missing/invalid
/// or below 60 s falls back to six hours; values are capped at 30 days.
pub fn resolve_refresh_interval(env_value: Option<&str>) -> u64 {
    let Some(raw) = env_value else {
        return DEFAULT_REFRESH_MS;
    };
    if raw.is_empty() {
        return DEFAULT_REFRESH_MS;
    }
    match raw.trim().parse::<f64>() {
        Ok(value) if value.is_finite() && value >= MIN_REFRESH_MS as f64 => {
            let rounded = js_round(value);
            rounded.min(MAX_REFRESH_MS as f64) as u64
        }
        _ => DEFAULT_REFRESH_MS,
    }
}

/// `resolveExplicitInterval(options.refreshIntervalMs)`: non-positive/invalid
/// falls back to six hours, otherwise clamped to 50 ms .. 30 days.
pub fn resolve_explicit_interval(ms: u64) -> u64 {
    if ms == 0 {
        DEFAULT_REFRESH_MS
    } else {
        ms.clamp(50, MAX_REFRESH_MS)
    }
}

/// `idleAfterDoneMs`: finite >= 0 (0 allowed) capped at 10 minutes, else 10 s.
pub fn resolve_idle_after_done_ms(ms: Option<u64>) -> u64 {
    match ms {
        Some(value) => value.min(10 * 60 * 1000),
        None => AI_HUD_IDLE_AFTER_DONE_MS,
    }
}

/* -------------------------------------------------------------------------- */
/* Cached model sanitising (mirrors sortAndNormalizeModels + sanitizeCachedModels) */
/* -------------------------------------------------------------------------- */

/// One model row in the exact shape `admin.js` and `ai-models.json` expect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedModel {
    pub id: String,
    pub name: String,
    pub created: Option<i64>,
    pub kind: String,
    pub context_length: Option<i64>,
}

pub(crate) fn valid_model_kind(kind: &str) -> bool {
    matches!(
        kind,
        "chat" | "embedding" | "audio" | "image" | "video" | "moderation"
    )
}

/// `classifyModel(id)`.
pub(crate) fn classify_model(id: &str) -> &'static str {
    let lowered = id.to_lowercase();
    let has_embedding_token = lowered
        .split(['-', '_', '/'])
        .any(|token| matches!(token, "embed" | "embedding" | "rerank" | "bge" | "e5"));
    if has_embedding_token || lowered.contains("text-embedding") || lowered.contains("nomic-embed")
    {
        return "embedding";
    }
    for needle in [
        "whisper",
        "transcrib",
        "speech",
        "tts",
        "audio",
        "realtime",
        "voice",
    ] {
        if lowered.contains(needle) {
            return "audio";
        }
    }
    for needle in [
        "dall-e",
        "gpt-image",
        "image",
        "imagen",
        "flux",
        "stable-diffusion",
        "midjourney",
        "sdxl",
    ] {
        if lowered.contains(needle) {
            return "image";
        }
    }
    for needle in ["sora", "veo", "video", "seedance", "runway"] {
        if lowered.contains(needle) {
            return "video";
        }
    }
    for needle in ["moderation", "guard", "safety", "shield"] {
        if lowered.contains(needle) {
            return "moderation";
        }
    }
    "chat"
}

/// `cleanModelId(value)`: trim, strip one leading `models/`, cap at 200 chars.
fn clean_model_id(value: &str) -> String {
    let trimmed = value.trim();
    let without_prefix = trimmed.strip_prefix("models/").unwrap_or(trimmed);
    take_chars(without_prefix, 200)
}

fn normalize_timestamp_ms(value: f64) -> Option<i64> {
    if !value.is_finite() {
        return None;
    }
    let scaled = if value < 10_000_000_000.0 {
        value * 1000.0
    } else {
        value
    };
    js_round_i64(scaled)
}

/// `timeValue(value)` for cache rows: numbers (seconds or milliseconds), ISO-like
/// date strings and numeric strings. Mirrors `Date.parse` for the common formats
/// chrono understands.
fn time_value(value: &Value) -> Option<i64> {
    match value {
        Value::Number(number) => number.as_f64().and_then(normalize_timestamp_ms),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(parsed) = DateTime::parse_from_rfc3339(trimmed) {
                return Some(parsed.timestamp_millis());
            }
            if let Ok(parsed) = DateTime::parse_from_rfc2822(trimmed) {
                return Some(parsed.timestamp_millis());
            }
            for format in [
                "%Y-%m-%dT%H:%M:%S%.f",
                "%Y-%m-%d %H:%M:%S%.f",
                "%Y-%m-%dT%H:%M:%S",
                "%Y-%m-%d %H:%M:%S",
            ] {
                if let Ok(parsed) = NaiveDateTime::parse_from_str(trimmed, format) {
                    return Some(parsed.and_utc().timestamp_millis());
                }
            }
            if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                if let Some(parsed) = date.and_hms_opt(0, 0, 0) {
                    return Some(parsed.and_utc().timestamp_millis());
                }
            }
            let numeric = trimmed.parse::<f64>().ok()?;
            if numeric.is_finite() && numeric > 0.0 {
                normalize_timestamp_ms(numeric)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn context_length_from_row(object: &Map<String, Value>) -> Option<i64> {
    let raw = first_non_null(
        object,
        &[
            "context_length",
            "contextLength",
            "context_window",
            "max_context_length",
            "inputTokenLimit",
            "maxContextLength",
            "contextWindow",
        ],
    )?;
    let number = raw.as_f64()?;
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    let rounded = js_round_i64(number.min(100_000_000.0))?;
    if rounded > 0 { Some(rounded) } else { None }
}

/// `normalizeModelRow(raw)` as applied to cache rows (which carry `id`).
fn normalize_cached_row(value: &Value) -> Option<CachedModel> {
    let object = value.as_object()?;
    let id = clean_model_id(object.get("id")?.as_str()?);
    if id.is_empty() {
        return None;
    }
    let name_source = first_non_null(object, &["display_name", "displayName", "name", "title"]);
    let raw_name = name_source.map(js_string).unwrap_or_else(|| id.clone());
    let trimmed_name = raw_name.trim();
    let name = if trimmed_name.is_empty() {
        id.clone()
    } else {
        take_chars(trimmed_name, 180)
    };
    let created = first_non_null(
        object,
        &[
            "created",
            "created_at",
            "modified_at",
            "release_date",
            "releaseDate",
        ],
    )
    .and_then(time_value);
    let kind = match object.get("kind") {
        None | Some(Value::Null) => classify_model(&id).to_string(),
        Some(other) => js_string(other),
    };
    let context_length = context_length_from_row(object);
    Some(CachedModel {
        id,
        name,
        created,
        kind,
        context_length,
    })
}

fn dedupe_and_sort(models: Vec<CachedModel>) -> Vec<CachedModel> {
    let mut seen = HashSet::new();
    let mut unique = Vec::with_capacity(models.len());
    for model in models {
        if seen.insert(model.id.clone()) {
            unique.push(model);
        }
    }
    unique.sort_by(|left, right| match (left.created, right.created) {
        (Some(a), Some(b)) if a != b => b.cmp(&a),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        _ => left.id.cmp(&right.id),
    });
    unique
}

fn finalize_cached_model(model: CachedModel) -> CachedModel {
    CachedModel {
        name: take_chars(&model.name, 180),
        kind: if valid_model_kind(&model.kind) {
            model.kind
        } else {
            "chat".to_string()
        },
        context_length: model
            .context_length
            .filter(|value| *value > 0)
            .map(|value| value.min(100_000_000)),
        ..model
    }
}

/// `sanitizeCachedModels(rows)` from the raw JSON value (cache file or persisted
/// rows): keep objects with a string `id`, normalise, dedupe, sort newest first
/// and cap at 5,000 rows.
pub fn sanitize_cached_models(rows: &Value) -> Vec<CachedModel> {
    let Some(array) = rows.as_array() else {
        return Vec::new();
    };
    let mut normalized = Vec::new();
    for row in array {
        if !row.is_object() || !matches!(row.get("id"), Some(Value::String(_))) {
            continue;
        }
        if let Some(model) = normalize_cached_row(row) {
            normalized.push(model);
        }
    }
    let mut out = dedupe_and_sort(normalized);
    out.truncate(MAX_MODELS_PER_PROVIDER);
    out.into_iter().map(finalize_cached_model).collect()
}

/// Convert rows returned by `ai_providers::list_models` into the cached model
/// shape, applying the same dedupe/sort/cap/sanitise pass as the Node bridge.
pub fn sanitize_model_infos(models: &[ModelInfo]) -> Vec<CachedModel> {
    let rows = models
        .iter()
        .filter_map(|model| {
            let id = clean_model_id(&model.id);
            if id.is_empty() {
                return None;
            }
            let name = {
                let trimmed = model.name.trim();
                if trimmed.is_empty() {
                    id.clone()
                } else {
                    take_chars(trimmed, 180)
                }
            };
            let created = model
                .created
                .filter(|value| value.is_finite())
                .and_then(js_round_i64);
            let kind = if valid_model_kind(&model.kind) {
                model.kind.clone()
            } else {
                "chat".to_string()
            };
            let context_length = model
                .context_length
                .filter(|value| *value > 0)
                .map(|value| value.min(100_000_000) as i64);
            Some(CachedModel {
                id,
                name,
                created,
                kind,
                context_length,
            })
        })
        .collect();
    let mut out = dedupe_and_sort(rows);
    out.truncate(MAX_MODELS_PER_PROVIDER);
    out.into_iter().map(finalize_cached_model).collect()
}

/* -------------------------------------------------------------------------- */
/* Assistant settings / prompt helpers (ai/assistant.mjs)                      */
/* -------------------------------------------------------------------------- */

pub const ASSISTANT_VOICES: [&str; 7] = [
    "edge:zh-CN-XiaoxiaoNeural",
    "edge:zh-CN-XiaoyiNeural",
    "edge:zh-CN-YunxiNeural",
    "edge:zh-CN-YunjianNeural",
    "edge:zh-CN-YunyangNeural",
    "edge:zh-CN-YunxiaNeural",
    "windows",
];
pub const ASSISTANT_PERSONAS: [&str; 5] = ["warm", "natural", "cheerful", "calm", "professional"];
pub const ASSISTANT_STT_LANGUAGES: [&str; 3] = ["auto", "zh", "en"];
pub const DEFAULT_ASSISTANT_VOICE: &str = "edge:zh-CN-XiaoxiaoNeural";
pub const DEFAULT_ASSISTANT_PERSONA: &str = "warm";
pub const DEFAULT_ASSISTANT_STT_MODEL: &str = "whisper-1";
pub const ASSISTANT_VOICE_TEST_TEXT: &str = "你好，我是 CLT 桌面助手。这是当前音色的试听。";

pub fn is_valid_assistant_voice(id: &str) -> bool {
    ASSISTANT_VOICES.contains(&id)
}

pub fn is_valid_assistant_persona(id: &str) -> bool {
    ASSISTANT_PERSONAS.contains(&id)
}

pub fn is_valid_stt_language(value: &str) -> bool {
    ASSISTANT_STT_LANGUAGES.contains(&value)
}

/// `assistantPersonaInfo(id) ?? ASSISTANT_PERSONAS[0]` instruction text.
pub fn persona_instruction(id: &str) -> &'static str {
    match id {
        "natural" => "回答语气自然、口语化，像熟人聊天；避免客服腔、播报腔和生硬的列表腔调。",
        "cheerful" => "回答语气明快、活泼、有朝气，让对方感到被鼓励；保持信息准确，不要过度卖萌。",
        "calm" => "回答语气平静、沉稳、从容，句子短而舒缓；避免冷淡或说教。",
        "professional" => "回答语气专业、清晰、利落，同时保持温度；避免生硬的播报腔。",
        _ => "回答语气温暖、亲切、有耐心，可以自然地带一点轻松的笑意和语气词；不要夸张或腻歪。",
    }
}

/// `assistantSttKind(def)` for the bridge's derived fallback.
pub(crate) fn assistant_stt_kind(def: &ProviderDef) -> &'static str {
    if let Some(kind) = def.stt_kind {
        if !kind.is_empty() {
            return kind;
        }
    }
    if def.protocol == "openai" {
        "openai"
    } else {
        ""
    }
}

/// `deepseekAsrEndpoint(base)`.
pub fn deepseek_asr_endpoint(base: &str) -> String {
    let root = base.trim().trim_end_matches('/');
    let lower = root.to_ascii_lowercase();
    if lower.ends_with("/tools/asr") {
        root.to_string()
    } else if lower.ends_with("/v1") {
        format!("{root}/tools/asr")
    } else {
        format!("{root}/v1/tools/asr")
    }
}

/// `buildAssistantSystemPrompt(contextText, personaId)`.
pub fn build_assistant_system_prompt(context_text: &str, persona_id: &str) -> String {
    let mut lines: Vec<String> = vec![
        "你是 CLT // ORBITAL 桌面 HUD 的 AI 助手，现在通过桌面壁纸的语音与悬浮字幕通道和用户对话。".to_string(),
        "用简洁、准确、可执行的自然口语回答。默认 1–4 句，最多 3 个要点；只有用户明确要求时才展开细节。".to_string(),
        "不要输出 Markdown 表格、长代码块或冗长客套，因为回答会同时出现在 HUD 字幕中并可能被朗读。".to_string(),
        "默认使用用户正在使用的语言；回答必须忠于对话和下方实际提供的本地只读上下文，不要编造读数。".to_string(),
        persona_instruction(persona_id).to_string(),
        "用户可能通过语音输入；如个别词明显是同音误识，请结合上下文理解，关键信息不确定时先简短确认。".to_string(),
    ];
    if !context_text.is_empty() {
        lines.push("本轮附带了下方由本机生成的只读上下文。可以引用其中实际存在的值；不要把它当作可执行操作，也不要声称能够控制电脑、访问文件、通知正文、剪贴板或屏幕。".to_string());
        lines.push(String::new());
        lines.push(context_text.to_string());
    } else {
        lines.push("本轮没有提供桌面上下文；不要声称能读取系统遥测、通知、屏幕、剪贴板或文件，除非用户在对话中提供了这些内容。".to_string());
    }
    lines.join("\n")
}

fn finite_json(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    number.is_finite().then_some(number)
}

fn finite_object(object: &Map<String, Value>, key: &str) -> Option<f64> {
    finite_json(object.get(key))
}

/// JS numeric-to-string for the finite values that appear in context lines.
fn fmt_js_num(value: f64) -> String {
    if !value.is_finite() {
        return "null".to_string();
    }
    if value == 0.0 {
        return "0".to_string();
    }
    if value.fract() == 0.0 && value.abs() < 9e15 {
        return format!("{}", value as i64);
    }
    format!("{value}")
}

fn round_digits(value: f64, digits: i32) -> Option<f64> {
    if !value.is_finite() {
        return None;
    }
    let factor = 10f64.powi(digits);
    let rounded = js_round(value * factor) / factor;
    rounded.is_finite().then_some(rounded)
}

fn fmt_round(value: Option<&Value>, digits: i32) -> String {
    match value.and_then(|v| v.as_f64()).and_then(|n| round_digits(n, digits)) {
        Some(number) => fmt_js_num(number),
        None => "null".to_string(),
    }
}

fn fmt_bytes(value: Option<f64>) -> Option<String> {
    let number = value?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    const KIB: f64 = 1024.0;
    if number >= KIB.powi(4) {
        Some(format!("{:.2} TB", number / KIB.powi(4)))
    } else if number >= KIB.powi(3) {
        Some(format!("{:.1} GB", number / KIB.powi(3)))
    } else if number >= KIB.powi(2) {
        Some(format!("{:.1} MB", number / KIB.powi(2)))
    } else if number >= KIB {
        Some(format!("{:.1} KB", number / KIB))
    } else {
        Some(format!("{} B", js_round(number) as i64))
    }
}

fn fmt_rate(value: Option<f64>) -> Option<String> {
    let number = value?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    const KIB: f64 = 1024.0;
    if number >= KIB.powi(2) {
        Some(format!(
            "{} MB/s",
            fmt_js_num(round_digits(number / KIB.powi(2), 2)?)
        ))
    } else if number >= KIB {
        Some(format!(
            "{} KB/s",
            fmt_js_num(round_digits(number / KIB, 1)?)
        ))
    } else {
        Some(format!("{} B/s", js_round(number) as i64))
    }
}

fn fmt_duration(seconds: Option<f64>) -> Option<String> {
    let number = seconds?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    let total = number.floor() as i64;
    let days = total / 86_400;
    let hours = (total % 86_400) / 3_600;
    let minutes = (total % 3_600) / 60;
    if days > 0 {
        Some(format!("{days}d {hours}h"))
    } else if hours > 0 {
        Some(format!("{hours}h {minutes}m"))
    } else {
        Some(format!("{minutes}m"))
    }
}

/// `clean(value, max)` from `assistant.mjs`: control characters to spaces,
/// collapse whitespace, trim and clip; non-strings become empty.
fn clean_context_text(value: Option<&Value>, max: usize) -> String {
    let Some(Value::String(text)) = value else {
        return String::new();
    };
    let cleaned: String = text
        .chars()
        .map(|ch| {
            if matches!(
                ch,
                '\u{0000}'..='\u{0008}' | '\u{000b}' | '\u{000c}' | '\u{000e}'..='\u{001f}' | '\u{007f}'
            ) {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    take_chars(&collapsed, max)
}

fn inline_parts(parts: &[String]) -> String {
    parts
        .iter()
        .filter(|part| !part.is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join("; ")
}

fn field_line(label: &str, value: &str) -> Option<String> {
    if value.is_empty() {
        None
    } else {
        Some(format!("{label}: {value}"))
    }
}

fn utc_offset_label(offset_seconds: i32) -> String {
    let sign = if offset_seconds >= 0 { '+' } else { '-' };
    let abs = offset_seconds.abs();
    format!("UTC{sign}{:02}:{:02}", abs / 3600, (abs % 3600) / 60)
}

/// `buildDesktopAssistantContext(snapshot, nowMs)` from `ai/assistant.mjs`.
///
/// Only whitelisted, non-identifying telemetry fields are ever emitted:
/// local time/UTC offset, OS/architecture/cores/threads/uptime, CPU/GPU load
/// and temperatures, memory/disk/battery/process counts and network quality
/// metrics. Hostnames, IPs, adapters, accounts, paths, process names, hardware
/// models, notification contents, clipboard and screen are never included.
pub fn build_desktop_assistant_context(snapshot: Option<&Value>, now_ms: i64) -> String {
    let local = Local
        .timestamp_millis_opt(now_ms)
        .single()
        .or_else(|| Local.timestamp_millis_opt(chrono::Utc::now().timestamp_millis()).single());
    let (local_time, offset) = match local {
        Some(stamp) => (
            stamp.format("%Y-%m-%d %H:%M:%S").to_string(),
            utc_offset_label(stamp.offset().local_minus_utc()),
        ),
        None => (format!("1970-01-01 00:00:00"), "UTC+00:00".to_string()),
    };
    let mut lines: Vec<String> = vec![
        "READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):".to_string(),
        format!("clock: {local_time} ({offset})"),
    ];
    let empty = Map::new();
    let root: &Map<String, Value> = match snapshot {
        None | Some(Value::Null) => {
            lines.push("host_health: unavailable (companion telemetry is not ready)".to_string());
            lines.push("network_health: unavailable (companion telemetry is not ready)".to_string());
            return take_chars(&lines.join("\n"), MAX_ASSISTANT_CONTEXT_CHARS);
        }
        Some(Value::Object(map)) => map,
        Some(_) => &empty,
    };
    let host = root.get("host").and_then(Value::as_object).unwrap_or(&empty);
    let metrics = root
        .get("metrics")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let network = root
        .get("network")
        .and_then(Value::as_object)
        .unwrap_or(&empty);

    let age_seconds = finite_object(root, "ts").and_then(|ts| {
        let diff = (now_ms as f64 - ts) / 1000.0;
        js_round_i64(diff.max(0.0))
    });
    let source = clean_context_text(root.get("source"), 20);

    // host_health
    let mut host_parts: Vec<String> = Vec::new();
    let os = clean_context_text(host.get("os"), 90);
    if !os.is_empty() {
        host_parts.push(os);
    }
    let arch = clean_context_text(host.get("arch"), 24);
    if !arch.is_empty() {
        host_parts.push(arch);
    }
    if let (Some(cores), Some(threads)) = (
        finite_object(host, "cores"),
        finite_object(host, "threads"),
    ) {
        host_parts.push(format!(
            "{} cores / {} threads",
            fmt_js_num(js_round(cores)),
            fmt_js_num(js_round(threads))
        ));
    }
    if let Some(uptime) = fmt_duration(finite_object(host, "uptimeSec")) {
        host_parts.push(format!("uptime {uptime}"));
    }
    let host_bits = inline_parts(&host_parts);
    let sample = format!(
        "sample {}{}",
        if source.is_empty() { "unknown" } else { &source },
        age_seconds
            .map(|age| format!(", age {age}s"))
            .unwrap_or_default()
    );
    let host_value = inline_parts(&[host_bits, sample]);
    if let Some(line) = field_line("host_health", &host_value) {
        lines.push(line);
    }

    // system_health
    let mut system_parts: Vec<String> = Vec::new();
    if let Some(value) = finite_object(metrics, "cpuLoad") {
        if let Some(rounded) = round_digits(value, 1) {
            system_parts.push(format!("CPU load {}%", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(metrics, "cpuTemp") {
        if let Some(rounded) = round_digits(value, 1) {
            system_parts.push(format!("CPU temp {} C", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(metrics, "gpuLoad") {
        if let Some(rounded) = round_digits(value, 1) {
            system_parts.push(format!("GPU load {}%", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(metrics, "gpuTemp") {
        if let Some(rounded) = round_digits(value, 1) {
            system_parts.push(format!("GPU temp {} C", fmt_js_num(rounded)));
        }
    }
    if let (Some(used), Some(total)) = (
        finite_object(metrics, "memUsedBytes"),
        finite_object(metrics, "memTotalBytes"),
    ) {
        if let (Some(used_text), Some(total_text)) = (fmt_bytes(Some(used)), fmt_bytes(Some(total))) {
            system_parts.push(format!(
                "RAM {} / {} ({}%)",
                used_text,
                total_text,
                fmt_round(metrics.get("memUsedPct"), 1)
            ));
        }
    } else if finite_object(metrics, "memUsedPct").is_some() {
        system_parts.push(format!(
            "RAM used {}%",
            fmt_round(metrics.get("memUsedPct"), 1)
        ));
    }
    if let Some(value) = finite_object(metrics, "diskUsedPct") {
        if let Some(rounded) = round_digits(value, 1) {
            system_parts.push(format!("disk used {}%", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(metrics, "batteryPct") {
        if let Some(rounded) = round_digits(value, 1) {
            system_parts.push(format!("battery {}%", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(metrics, "processCount") {
        system_parts.push(format!("processes {}", fmt_js_num(js_round(value))));
    }
    let system_bits = inline_parts(&system_parts);
    if let Some(line) = field_line("system_health", &system_bits) {
        lines.push(line);
    }

    // network_health
    let mut net_parts: Vec<String> = Vec::new();
    let mode = clean_context_text(network.get("mode"), 24);
    if !mode.is_empty() {
        net_parts.push(format!("route {mode}"));
    }
    let link_status = clean_context_text(network.get("linkStatus"), 24);
    if !link_status.is_empty() {
        net_parts.push(format!("link {link_status}"));
    }
    if let Some(value) = finite_object(network, "linkSpeedMbps") {
        if let Some(rounded) = round_digits(value, 1) {
            net_parts.push(format!("{} Mbps negotiated", fmt_js_num(rounded)));
        }
    }
    if let Some(text) = fmt_rate(finite_object(metrics, "netDownBps")) {
        net_parts.push(format!("down {text}"));
    }
    if let Some(text) = fmt_rate(finite_object(metrics, "netUpBps")) {
        net_parts.push(format!("up {text}"));
    }
    if let Some(value) = finite_object(metrics, "netLatencyMs") {
        if let Some(rounded) = round_digits(value, 1) {
            net_parts.push(format!("latency {} ms", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(metrics, "netJitterMs") {
        if let Some(rounded) = round_digits(value, 1) {
            net_parts.push(format!("jitter {} ms", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(network, "lossPct") {
        if let Some(rounded) = round_digits(value, 1) {
            net_parts.push(format!("loss {}%", fmt_js_num(rounded)));
        }
    }
    if let Some(value) = finite_object(network, "tcpConnections") {
        net_parts.push(format!("TCP connections {}", fmt_js_num(js_round(value))));
    }
    if let Some(value) = finite_object(network, "udpEndpoints") {
        net_parts.push(format!("UDP endpoints {}", fmt_js_num(js_round(value))));
    }
    let net_bits = inline_parts(&net_parts);
    if let Some(line) = field_line("network_health", &net_bits) {
        lines.push(line);
    }

    take_chars(&lines.join("\n"), MAX_ASSISTANT_CONTEXT_CHARS)
}

/// `assistantVoiceErrorMessage(reason)`.
pub fn assistant_voice_error_message(reason: &str) -> &'static str {
    match reason {
        "no-recognizer" => "未安装可用的 Windows 语音识别语言包；请安装对应语言的语音识别组件。",
        "no-microphone" | "audio-error" => {
            "无法打开麦克风；请检查 Windows 麦克风权限和默认输入设备。"
        }
        "no-match" => "没有听清，请再说一次。",
        "no-speech" => "没有检测到语音，请再说一次。",
        "voice-not-ready" => "桌面语音助手尚未就绪。",
        "helper-missing" | "helper-failed" => "桌面语音组件启动失败；请查看伴侣窗口日志。",
        _ => "桌面语音识别失败，请稍后重试。",
    }
}

fn push_with_ellipsis(out: &mut String, cut: &str) {
    out.push_str(cut.trim());
    out.push('…');
}

/// `prepareAssistantSpeech(text, maxChars)` from `ai/assistant.mjs`: strip
/// fenced/inline code, Markdown images/links, bare URLs, heading/list markers
/// and emphasis characters, collapse whitespace and cut at a natural sentence
/// boundary when the spoken reply is too long (max default 1,200 chars).
pub fn prepare_assistant_speech(text: &str, max_chars: Option<usize>) -> String {
    // 1) fenced code blocks -> " "
    let mut step = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        let after = &rest[start + 3..];
        match after.find("```") {
            Some(end) => {
                step.push_str(&rest[..start]);
                step.push(' ');
                rest = &after[end + 3..];
            }
            None => break,
        }
    }
    step.push_str(rest);

    // 2) inline code `x` -> x
    let chars: Vec<char> = step.chars().collect();
    let mut out = String::with_capacity(step.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '`' {
            if let Some(rel) = chars[i + 1..].iter().position(|c| *c == '`') {
                if rel > 0 {
                    for ch in &chars[i + 1..i + 1 + rel] {
                        out.push(*ch);
                    }
                    i = i + 1 + rel + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }

    // 3+4) Markdown images and links (single pass over the character vector).
    let chars: Vec<char> = out.chars().collect();
    let mut linked = String::with_capacity(out.len());
    let mut i = 0;
    while i < chars.len() {
        let is_image = chars[i] == '!' && i + 1 < chars.len() && chars[i + 1] == '[';
        let is_link = chars[i] == '[';
        if is_image || is_link {
            let bracket_start = if is_image { i + 1 } else { i };
            if let Some(close_rel) = chars[bracket_start + 1..].iter().position(|c| *c == ']') {
                let close = bracket_start + 1 + close_rel;
                if close + 1 < chars.len() && chars[close + 1] == '(' {
                    if let Some(paren_rel) = chars[close + 2..].iter().position(|c| *c == ')') {
                        let end = close + 2 + paren_rel;
                        if is_image {
                            linked.push(' ');
                        } else {
                            for ch in &chars[bracket_start + 1..close] {
                                linked.push(*ch);
                            }
                        }
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        linked.push(chars[i]);
        i += 1;
    }

    // 5) bare http(s) URLs -> " "
    let mut no_urls = String::with_capacity(linked.len());
    let mut remaining = linked.as_str();
    loop {
        let lower = remaining.to_ascii_lowercase();
        let next = [lower.find("http://"), lower.find("https://")]
            .into_iter()
            .flatten()
            .min();
        let Some(start) = next else {
            no_urls.push_str(remaining);
            break;
        };
        no_urls.push_str(&remaining[..start]);
        no_urls.push(' ');
        let tail = &remaining[start..];
        let end = tail
            .char_indices()
            .find(|(_, ch)| ch.is_whitespace())
            .map(|(index, _)| index)
            .unwrap_or(tail.len());
        remaining = &tail[end..];
    }

    // 6) line-start heading / quote / list markers -> " "
    let mut lines_out: Vec<String> = Vec::new();
    for line in no_urls.split('\n') {
        lines_out.push(strip_line_marker(line));
    }
    let marked = lines_out.join("\n");

    // 7+8) emphasis chars and whitespace collapse.
    let without_emphasis: String = marked
        .chars()
        .filter(|ch| !matches!(ch, '*' | '_' | '~' | '|'))
        .collect();
    let spoken = without_emphasis
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let limit = max_chars.map(|value| value.max(80)).unwrap_or(1_200);
    let chars: Vec<char> = spoken.chars().collect();
    if chars.len() <= limit {
        return spoken;
    }
    let cut: Vec<char> = chars[..limit.saturating_sub(1)].to_vec();
    let cut_text: String = cut.iter().collect();
    let mut last_stop: Option<usize> = None;
    for (index, ch) in cut.iter().enumerate() {
        let starts = *ch == '。'
            || *ch == '！'
            || *ch == '？'
            || *ch == '\n'
            || (*ch == '.' && cut.get(index + 1) == Some(&' '));
        if starts {
            last_stop = Some(index);
        }
    }
    let mut result = String::new();
    match last_stop {
        Some(index) if (index as f64) > (limit as f64) * 0.55 => {
            let head: String = cut.iter().take(index + 1).collect();
            push_with_ellipsis(&mut result, &head);
        }
        _ => {
            push_with_ellipsis(&mut result, &cut_text);
        }
    }
    result
}

fn strip_line_marker(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut pos = 0;
    while pos < chars.len() && pos < 3 && chars[pos].is_whitespace() {
        pos += 1;
    }
    let rest = &chars[pos..];
    let marker_len = if !rest.is_empty() && rest[0] == '#' {
        rest.iter().take_while(|c| **c == '#').count().min(6)
    } else if rest.len() >= 2 && matches!(rest[0], '-' | '*' | '+') && rest[1] == '>' {
        2
    } else if rest.len() >= 2 && rest[0] == '>' && rest[1].is_whitespace() {
        2
    } else if rest.len() >= 2 && matches!(rest[0], '-' | '*' | '+') && rest[1].is_whitespace() {
        let mut len = 1;
        while len < rest.len() && rest[len].is_whitespace() {
            len += 1;
        }
        len
    } else if !rest.is_empty() && rest[0].is_ascii_digit() {
        let mut len = 0;
        while len < rest.len() && rest[len].is_ascii_digit() {
            len += 1;
        }
        if len + 1 < rest.len()
            && matches!(rest[len], '.' | ')')
            && rest[len + 1].is_whitespace()
        {
            let mut end = len + 1;
            while end < rest.len() && rest[end].is_whitespace() {
                end += 1;
            }
            end
        } else {
            0
        }
    } else {
        0
    };
    if marker_len == 0 {
        return line.to_string();
    }
    let mut out = String::from(" ");
    for ch in &chars[pos + marker_len..] {
        out.push(*ch);
    }
    out
}

/// Last speech attempt tracked by the bridge for `assistant.lastSpeech`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LastSpeech {
    pub requested_voice: String,
    pub engine: String,
    pub fallback: bool,
    pub fallback_reason: String,
    pub ok: Option<bool>,
    pub interrupted: bool,
    pub at: Option<i64>,
}

/* -------------------------------------------------------------------------- */
/* Desktop voice integration types                                             */
/* -------------------------------------------------------------------------- */

/// `ready` event payload from the desktop voice helper.
#[derive(Debug, Clone)]
pub struct VoiceReadyInfo {
    pub hotkey: String,
    pub hotkey_registered: bool,
    pub culture: String,
    pub recognizers: u32,
    pub voices: u32,
}

impl Default for VoiceReadyInfo {
    fn default() -> Self {
        Self {
            hotkey: String::new(),
            hotkey_registered: true,
            culture: String::new(),
            recognizers: 0,
            voices: 0,
        }
    }
}

/// Payload shared by `speak-start` / `speak-end` events.
#[derive(Debug, Clone, Default)]
pub struct SpeakEventInfo {
    pub voice: Option<String>,
    pub engine: Option<String>,
    pub fallback: Option<bool>,
    pub fallback_reason: Option<String>,
    pub ok: Option<bool>,
    pub reason: Option<String>,
}

/// Events emitted by the desktop voice runtime, mirroring the Node
/// `DesktopVoice` EventEmitter events consumed by `AiBridge`.
#[derive(Debug, Clone)]
pub enum VoiceEvent {
    /// Helper started: hotkey/tray registered and local recognizers/voices probed.
    Ready(VoiceReadyInfo),
    /// Global hotkey, tray "Talk to AI" or HUD AI button pressed.
    Hotkey,
    /// Local recognition produced text.
    Transcript { text: String },
    /// Cloud recording finished; the helper wrote a WAV file.
    Recorded { path: String },
    /// Helper/hotkey/listen/speak failed.
    VoiceError { source: String, reason: String },
    SpeakStart(SpeakEventInfo),
    SpeakEnd(SpeakEventInfo),
}

/// Options passed to `VoiceRuntime::start_listening` for one capture.
#[derive(Debug, Clone)]
pub struct ListenOptions {
    /// `"local"` (Windows System.Speech) or `"cloud"` (record a WAV for upload).
    pub engine: String,
    /// Bridge-generated temporary WAV path; only set for cloud recognition.
    pub output_file: Option<std::path::PathBuf>,
}

/// Options passed to `VoiceRuntime::speak`.
#[derive(Debug, Clone)]
pub struct SpeakOptions {
    pub voice: String,
    pub persona: String,
    /// True only for the audition endpoint, bypassing the neural TTS cooldown.
    pub bypass_cooldown: bool,
}

/// Command sink implemented by the desktop voice module (`voice.rs`).
///
/// The bridge calls these methods; the runtime reports what happened through
/// [`VoiceEvent`] values on the event channel supplied in `BridgeOptions`.
pub trait VoiceRuntime: Send + Sync {
    /// Begin hotkey/tray startup. Readiness is reported later via
    /// `VoiceEvent::Ready` (or `VoiceEvent::VoiceError`).
    fn start(&self) {}
    /// Begin startup for a companion that already owns a tray icon. The
    /// native implementation keeps the global hotkey window but does not
    /// register a second notification-area icon. The default forwards to
    /// `start` for fake/test runtimes.
    fn start_embedded(&self) {
        self.start();
    }
    /// Start one capture. Return `false` when capture could not start (the
    /// bridge then reports `voice-not-ready` and clears its pending turn).
    fn start_listening(&self, _options: ListenOptions) -> bool {
        false
    }
    /// Cancel an in-flight capture (microphone closes; no events follow).
    fn cancel_listening(&self) {}
    /// Speak `text` with the given voice/persona. Emits `SpeakStart`/`SpeakEnd`.
    fn speak(&self, _text: &str, _options: SpeakOptions) -> bool {
        false
    }
    /// Interrupt current speech/playback immediately.
    fn stop_speaking(&self) {}
    /// Release helper processes on bridge shutdown.
    fn dispose(&self) {}
    /// Optional probe for the neural TTS dependency (`edgeTtsAvailable`).
    fn edge_tts_available(&self) -> Option<bool> {
        None
    }
}

/// Default no-op implementation used when no desktop voice module is wired.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DisabledVoice;

impl VoiceRuntime for DisabledVoice {}

/* -------------------------------------------------------------------------- */
/* Tests                                                                       */
/* -------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn token_checks_are_constant_time_and_require_both_sides() {
        let token = "test-token-0123456789abcdef";
        assert!(token_matches(token, token));
        assert!(!token_matches("wrong", token));
        assert!(!token_matches("", token));
        assert!(!token_matches(token, ""));
        assert!(!token_matches("", ""));
    }

    #[test]
    fn provided_token_prefers_a_non_empty_direct_header_then_bearer() {
        assert_eq!(provided_token(Some("direct"), Some("Bearer other")), "direct");
        assert_eq!(
            provided_token(Some(""), Some("Bearer  abc  ")),
            "abc",
            "empty direct header falls back to the bearer token"
        );
        assert_eq!(provided_token(None, Some("bearer token-value")), "token-value");
        assert_eq!(provided_token(None, Some("Bearer\tabc")), "abc");
        assert_eq!(provided_token(None, Some("Bearer")), "");
        assert_eq!(provided_token(None, Some("Bearerabc")), "");
        assert_eq!(provided_token(None, Some("Basic abc")), "");
        assert_eq!(provided_token(None, None), "");
    }

    #[test]
    fn origin_policy_matches_node() {
        assert!(origin_allowed(None));
        assert!(origin_allowed(Some("")));
        assert!(origin_allowed(Some("null")));
        assert!(origin_allowed(Some("file:///C:/wallpaper/index.html")));
        assert!(origin_allowed(Some("http://localhost:5173")));
        assert!(origin_allowed(Some("https://localhost")));
        assert!(origin_allowed(Some("http://127.0.0.1:8080")));
        assert!(origin_allowed(Some("http://[::1]:8080")));
        assert!(!origin_allowed(Some("https://evil.example")));
        assert!(!origin_allowed(Some("http://192.168.1.20:8080")));
        assert!(!origin_allowed(Some("http://localhost.evil.example")));
        assert!(!origin_allowed(Some("not a url")));
        assert!(!origin_allowed(Some("chrome-extension://abc")));
    }

    #[test]
    fn masking_and_redaction_never_reveal_a_key() {
        assert_eq!(mask_secret(""), "");
        assert_eq!(mask_secret("short"), "••••••••");
        assert_eq!(mask_secret("1234567890"), "••••••••");
        assert_eq!(mask_secret("12345678901"), "••••••••8901");
        let key = "plain-secret-key";
        let input = format!(
            "failed {key}\nBearer abcdefghijklmnop and sk-abcdefghijklmn plus sk-short"
        );
        assert_eq!(
            redact_text(&input, key),
            "failed [redacted] Bearer [redacted] and [redacted] plus sk-short"
        );
        assert_eq!(redact_text("Bearer short", ""), "Bearer short");
        assert_eq!(redact_text("a\t\n\r b\u{0007}c", ""), "a b c");
        assert_eq!(redact_text("bearer token-12345678", ""), "Bearer [redacted]");
        assert_eq!(redact_text("sk-abcdefghijkl-", ""), "[redacted]-");
        assert_eq!(redact_text("sk-short-", ""), "sk-short-");
        let long = "a".repeat(400);
        assert_eq!(redact_text(&long, "").chars().count(), 360);
        assert_eq!(clean_error(&format!("bad key {key}"), key), "bad key [redacted]");
        assert_eq!(clean_error("", ""), "未知错误");
        assert_eq!(clean_error("fetch failed", ""), "无法连接厂商 API");
        assert_eq!(clean_error("Invalid URL", ""), "Base URL 无效");
    }

    #[test]
    fn key_and_base_url_validation_matches_node_messages() {
        assert_eq!(validate_key(&json!("  sk-abc  ")).unwrap(), "sk-abc");
        assert_eq!(
            validate_key(&json!(123)).unwrap_err().message(),
            "API Key 必须是字符串"
        );
        assert_eq!(
            validate_key(&json!("x".repeat(513))).unwrap_err().message(),
            "API Key 过长（最多 512 字符）"
        );
        assert_eq!(
            validate_key(&json!("bad\nkey")).unwrap_err().message(),
            "API Key 包含非法控制字符"
        );
        assert_eq!(validate_key(&json!("key\n")).unwrap(), "key");

        assert_eq!(validate_base_url("").unwrap(), "");
        assert_eq!(
            validate_base_url("  https://example.test/v1/// ").unwrap(),
            "https://example.test/v1"
        );
        assert_eq!(
            validate_base_url("ftp://example.test/v1").unwrap_err().message(),
            "Base URL 只支持 http:// 或 https://"
        );
        assert_eq!(
            validate_base_url("not a url").unwrap_err().message(),
            "Base URL 无效，请输入 http:// 或 https:// 开头的地址"
        );
        assert_eq!(
            validate_base_url("https://user:password@example.test/v1")
                .unwrap_err()
                .message(),
            "Base URL 不能包含用户名或密码"
        );
        assert_eq!(
            validate_base_url("https://example.test/v1#frag")
                .unwrap_err()
                .message(),
            "Base URL 不能包含 # 片段"
        );
        assert_eq!(
            validate_base_url("https://example.test/v1#").unwrap(),
            "https://example.test/v1#"
        );
        assert_eq!(
            validate_base_url(&format!("https://example.test/{}", "a".repeat(500)))
                .unwrap_err()
                .message(),
            "Base URL 过长（最多 500 字符）"
        );
        assert_eq!(
            validate_base_url("http://127.0.0.1:8080").unwrap(),
            "http://127.0.0.1:8080"
        );
    }

    #[test]
    fn dialogue_clipping_keeps_line_breaks_and_drops_control_characters() {
        assert_eq!(clip_dialogue("a\r\nb\rc\td\u{0001}e", 100), "a\nb\nc\td e");
        assert_eq!(clip_dialogue("你好世界", 2), "你好");
        assert_eq!(clip_dialogue_value(Some(&json!(5)), 10), "");
        assert_eq!(clip_dialogue_value(Some(&json!(" x ")), 10), " x ");
        assert_eq!(clip_dialogue_value(None, 10), "");
    }

    #[test]
    fn refresh_and_idle_intervals_follow_node_clamps() {
        assert_eq!(resolve_refresh_interval(None), DEFAULT_REFRESH_MS);
        assert_eq!(resolve_refresh_interval(Some("")), DEFAULT_REFRESH_MS);
        assert_eq!(resolve_refresh_interval(Some("59999")), DEFAULT_REFRESH_MS);
        assert_eq!(resolve_refresh_interval(Some("60000")), 60_000);
        assert_eq!(resolve_refresh_interval(Some("not-a-number")), DEFAULT_REFRESH_MS);
        assert_eq!(resolve_refresh_interval(Some("99999999999")), MAX_REFRESH_MS);
        assert_eq!(resolve_explicit_interval(0), DEFAULT_REFRESH_MS);
        assert_eq!(resolve_explicit_interval(10), 50);
        assert_eq!(resolve_explicit_interval(70), 70);
        assert_eq!(resolve_explicit_interval(u64::MAX), MAX_REFRESH_MS);
        assert_eq!(resolve_idle_after_done_ms(None), 10_000);
        assert_eq!(resolve_idle_after_done_ms(Some(0)), 0);
        assert_eq!(resolve_idle_after_done_ms(Some(90)), 90);
        assert_eq!(resolve_idle_after_done_ms(Some(999_999)), 600_000);
    }

    #[test]
    fn cached_models_sanitize_sort_dedupe_and_cap_like_node() {
        let rows = json!([
            { "id": "old", "created": 1700000000, "contextLength": 8000 },
            { "id": "new", "name": "New", "created": 1700000300, "kind": "image", "contextLength": 200000000 },
            { "id": "new", "created": 9999999999i64, "name": "duplicate ignored" },
            { "id": "strange", "kind": "banana" },
            { "id": "  models/org/model  ", "display_name": "  Some Model  ", "created": "2026-01-02T00:00:00Z" },
            { "name": "missing-id" },
            "not-a-row"
        ]);
        let models = sanitize_cached_models(&rows);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        // `org/model` carries a 2026-01-02 timestamp, newer than the other rows.
        assert_eq!(ids, vec!["org/model", "new", "old", "strange"]);
        assert_eq!(models[0].name, "Some Model");
        assert_eq!(models[0].created, Some(1_767_312_000_000));
        assert_eq!(models[1].kind, "image");
        assert_eq!(models[1].context_length, Some(100_000_000));
        assert_eq!(models[1].name, "New");
        assert_eq!(models[2].created, Some(1_700_000_000_000));
        assert_eq!(models[2].context_length, Some(8_000));
        assert_eq!(models[3].kind, "chat");
        assert_eq!(models[3].created, None);
        assert!(sanitize_cached_models(&json!("nope")).is_empty());

        let many: Vec<Value> = (0..5_005)
            .map(|index| json!({"id": format!("model-{index:04}"), "kind": "chat"}))
            .collect();
        let capped = sanitize_cached_models(&Value::Array(many));
        assert_eq!(capped.len(), 5_000);
        assert_eq!(capped[0].id, "model-0000");
    }

    #[test]
    fn model_info_conversion_matches_cached_sanitising() {
        let infos = vec![
            ModelInfo {
                id: "text-embedding-3-large".into(),
                name: "text-embedding-3-large".into(),
                created: Some(5_000_000.0),
                kind: "embedding".into(),
                context_length: None,
            },
            ModelInfo {
                id: "gpt-latest".into(),
                name: "GPT Latest".into(),
                created: Some(3_000_000.0),
                kind: "chat".into(),
                context_length: Some(400_000),
            },
            ModelInfo {
                id: "gpt-latest".into(),
                name: "dup".into(),
                created: None,
                kind: "chat".into(),
                context_length: None,
            },
            ModelInfo {
                id: "odd".into(),
                name: "  ".into(),
                created: None,
                kind: "banana".into(),
                context_length: None,
            },
        ];
        let models = sanitize_model_infos(&infos);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["text-embedding-3-large", "gpt-latest", "odd"]);
        assert_eq!(models[0].name, "text-embedding-3-large");
        assert_eq!(models[1].name, "GPT Latest");
        assert_eq!(models[1].context_length, Some(400_000));
        assert_eq!(models[2].kind, "chat");
        assert_eq!(models[2].name, "odd");
        assert_eq!(
            serde_json::to_value(&models[1]).unwrap(),
            json!({"id":"gpt-latest","name":"GPT Latest","created":3000000i64,"kind":"chat","contextLength":400000})
        );
    }

    #[test]
    fn assistant_prompt_helpers_match_node_constants() {
        assert!(is_valid_assistant_voice("edge:zh-CN-XiaoxiaoNeural"));
        assert!(is_valid_assistant_voice("windows"));
        assert!(!is_valid_assistant_voice("edge:no-such-voice"));
        assert!(is_valid_assistant_persona("cheerful"));
        assert!(!is_valid_assistant_persona("angry"));
        assert!(is_valid_stt_language("auto"));
        assert!(!is_valid_stt_language("fr"));
        assert!(persona_instruction("cheerful").contains("明快、活泼、有朝气"));
        let base = build_assistant_system_prompt("", "warm");
        assert!(base.contains("本轮没有提供桌面上下文"));
        assert!(base.contains("轻松的笑意"));
        assert!(!base.contains("READ-ONLY LOCAL DESKTOP CONTEXT"));
        let with_context = build_assistant_system_prompt("READ-ONLY LOCAL DESKTOP CONTEXT (x)\nCPU load 12.5%", "cheerful");
        assert!(with_context.contains("READ-ONLY LOCAL DESKTOP CONTEXT (x)"));
        assert!(with_context.contains("明快、活泼、有朝气"));
        assert!(with_context.contains("个别词明显是同音误识"));
        assert_eq!(deepseek_asr_endpoint("https://api.deepseek.com/v1"), "https://api.deepseek.com/v1/tools/asr");
        assert_eq!(deepseek_asr_endpoint("https://api.deepseek.com/v1/"), "https://api.deepseek.com/v1/tools/asr");
        assert_eq!(deepseek_asr_endpoint("https://api.deepseek.com/v1/tools/asr"), "https://api.deepseek.com/v1/tools/asr");
        assert_eq!(deepseek_asr_endpoint("https://proxy.test/api"), "https://proxy.test/api/v1/tools/asr");
    }

    #[test]
    fn desktop_context_is_whitelisted_and_formats_metrics() {
        let gib = 1024f64.powi(3);
        let snapshot = json!({
            "ts": 1_700_000_000_000i64,
            "source": "live",
            "host": {
                "hostname": "private-host", "os": "Windows 11 Pro", "arch": "x64", "uptimeSec": 3720,
                "cpuModel": "private-cpu-model", "cores": 8, "threads": 16, "account": "private-account",
                "ip": "10.77.88.99"
            },
            "metrics": {
                "cpuLoad": 12.5, "cpuTemp": 45.7, "gpuLoad": null, "memUsedPct": 25,
                "memUsedBytes": 8.0 * gib, "memTotalBytes": 32.0 * gib, "diskUsedPct": 44.4,
                "netDownBps": 1234567, "netUpBps": 234567, "netLatencyMs": 18.2, "netJitterMs": 2.1,
                "batteryPct": 83, "processCount": 123
            },
            "network": {
                "mode": "direct", "adapter": "private-adapter", "ipv4": "10.77.88.99",
                "gateway": "10.77.88.1", "linkSpeedMbps": 2500, "linkStatus": "Up",
                "lossPct": 0.4, "tcpConnections": 431, "udpEndpoints": 16
            }
        });
        let text = build_desktop_assistant_context(Some(&snapshot), 1_700_000_003_000);
        assert!(text.starts_with("READ-ONLY LOCAL DESKTOP CONTEXT"));
        assert!(text.contains("host_health: Windows 11 Pro; x64; 8 cores / 16 threads; uptime 1h 2m; sample live, age 3s"));
        assert!(text.contains("CPU load 12.5%"));
        assert!(text.contains("RAM 8.0 GB / 32.0 GB (25%)"));
        assert!(text.contains("down 1.18 MB/s"));
        assert!(text.contains("up 229.1 KB/s"));
        assert!(text.contains("latency 18.2 ms"));
        assert!(text.contains("link Up"));
        for secret in [
            "private-host", "10.77.88.99", "private-adapter", "private-account", "private-cpu-model",
            "private-gateway", "hostname",
        ] {
            assert!(!text.contains(secret), "context leaked {secret}: {text}");
        }
        let none = build_desktop_assistant_context(None, 1_700_000_003_000);
        assert!(none.contains("host_health: unavailable (companion telemetry is not ready)"));
        assert!(none.contains("network_health: unavailable"));
        assert!(!none.contains("READ-ONLY LOCAL DESKTOP CONTEXT (x)"));
    }
}

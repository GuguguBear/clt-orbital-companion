//! Allowlisted native desktop actions, confirmation, audit and automation rules.
//!
//! Security model:
//! * Action kinds and parameters are validated against a fixed catalog.
//! * `openApp` and `runScript` targets can only come from the user-edited
//!   `actions.json` allowlist. They can never be added through the HTTP API or
//!   by the language model.
//! * Interactive actions (console button, chat, voice) always pass through a
//!   native Windows confirmation dialog. The AI/HTTP token alone cannot bypass
//!   that dialog. Automation rules execute without a per-run prompt only when
//!   both `automationEnabled` and the individual rule are enabled in the local
//!   configuration file.
//! * `--dry-run-controls` makes every action a side-effect-free simulation for
//!   tests and demos.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

const AUDIT_CAPACITY: usize = 200;
const MAX_RULE_FOR_MS: u64 = 3_600_000;
const MAX_RULE_COOLDOWN_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const MAX_URL_LEN: usize = 2048;

const METRICS: [&str; 12] = [
    "cpuLoad",
    "cpuTemp",
    "gpuLoad",
    "gpuTemp",
    "memUsedPct",
    "diskUsedPct",
    "batteryPct",
    "netLatencyMs",
    "netJitterMs",
    "processCount",
    "portCount",
    "diskReadBps",
];

const MEDIA_KEYS: [&str; 5] = ["prev", "next", "playpause", "volup", "voldown"];

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionRequest {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

impl ActionRequest {
    fn has_extra_fields(&self, allowed: &[&str]) -> Option<&'static str> {
        let fields = [
            ("volume", self.volume.is_some()),
            ("muted", self.muted.is_some()),
            ("plan", self.plan.is_some()),
            ("url", self.url.is_some()),
            ("app", self.app.is_some()),
            ("script", self.script.is_some()),
            ("page", self.page.is_some()),
            ("key", self.key.is_some()),
        ];
        for (name, present) in fields {
            if present && !allowed.contains(&name) {
                return Some(name);
            }
        }
        None
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AllowEntry {
    pub id: String,
    #[serde(default)]
    pub label: String,
    pub path: String,
    #[serde(default)]
    pub args: Vec<String>,
}

impl AllowEntry {
    fn display_label(&self) -> &str {
        if self.label.trim().is_empty() {
            &self.id
        } else {
            &self.label
        }
    }
}

fn default_condition_type() -> String {
    "metric".to_owned()
}

fn default_true() -> bool {
    true
}

fn default_cooldown() -> u64 {
    600_000
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleCondition {
    #[serde(rename = "type", default = "default_condition_type")]
    pub kind: String,
    #[serde(default)]
    pub metric: Option<String>,
    #[serde(default)]
    pub op: Option<String>,
    #[serde(default)]
    pub value: Option<f64>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub for_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutomationRule {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub when: RuleCondition,
    #[serde(default = "default_cooldown")]
    pub cooldown_ms: u64,
    pub then: ActionRequest,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionConfig {
    #[serde(default = "default_config_version")]
    pub version: u32,
    #[serde(default)]
    pub automation_enabled: bool,
    #[serde(default)]
    pub apps: Vec<AllowEntry>,
    #[serde(default)]
    pub scripts: Vec<AllowEntry>,
    #[serde(default)]
    pub rules: Vec<AutomationRule>,
}

fn default_config_version() -> u32 {
    1
}

impl Default for ActionConfig {
    fn default() -> Self {
        Self {
            version: 1,
            automation_enabled: false,
            apps: Vec::new(),
            scripts: Vec::new(),
            rules: Vec::new(),
        }
    }
}

#[derive(Clone, Debug)]
enum ResolvedAction {
    SetVolume(u32),
    SetMute(bool),
    ToggleMute,
    SetPowerPlan(&'static str, &'static str),
    OpenUrl(String),
    OpenApp {
        label: String,
        path: PathBuf,
        args: Vec<String>,
    },
    RunScript {
        label: String,
        path: PathBuf,
        args: Vec<String>,
    },
    LockWorkstation,
    OpenSettings {
        page: &'static str,
        uri: &'static str,
    },
    MediaKey(String),
}

impl ResolvedAction {
    fn kind(&self) -> &'static str {
        match self {
            Self::SetVolume(_) => "setVolume",
            Self::SetMute(_) => "setMute",
            Self::ToggleMute => "toggleMute",
            Self::SetPowerPlan(_, _) => "setPowerPlan",
            Self::OpenUrl(_) => "openUrl",
            Self::OpenApp { .. } => "openApp",
            Self::RunScript { .. } => "runScript",
            Self::LockWorkstation => "lockWorkstation",
            Self::OpenSettings { .. } => "openSettings",
            Self::MediaKey(_) => "mediaKey",
        }
    }

    fn summary(&self) -> String {
        match self {
            Self::SetVolume(percent) => format!("将系统音量设置为 {percent}%"),
            Self::SetMute(true) => "将系统音量静音".to_owned(),
            Self::SetMute(false) => "取消系统静音".to_owned(),
            Self::ToggleMute => "切换系统静音状态".to_owned(),
            Self::SetPowerPlan(_, label) => format!("将电源计划切换为「{label}」"),
            Self::OpenUrl(url) => format!("用默认浏览器打开：{url}"),
            Self::OpenApp { label, path, .. } => format!("启动已批准应用「{label}」（{}）", path.display()),
            Self::RunScript { label, path, .. } => {
                format!("运行已批准脚本「{label}」（{}）", path.display())
            }
            Self::LockWorkstation => "锁定当前 Windows 工作站".to_owned(),
            Self::OpenSettings { page, .. } => format!("打开 Windows 设置页面「{page}」"),
            Self::MediaKey(key) => format!("发送媒体键「{key}」"),
        }
    }

    /// Summary written to disk/audit. URL query strings and fragments are
    /// removed so an action cannot persist a token that happened to be in a
    /// pasted link.
    fn audit_summary(&self) -> String {
        match self {
            Self::OpenUrl(url) => {
                let sanitized = url::Url::parse(url)
                    .map(|mut parsed| {
                        parsed.set_query(None);
                        parsed.set_fragment(None);
                        parsed.to_string()
                    })
                    .unwrap_or_else(|_| "<invalid-url>".to_owned());
                format!("用默认浏览器打开：{sanitized}")
            }
            _ => self.summary(),
        }
    }

    fn dangerous(&self) -> bool {
        matches!(self, Self::RunScript { .. } | Self::OpenApp { .. })
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: String,
    pub ts: i64,
    pub source: String,
    pub kind: String,
    pub summary: String,
    pub ok: bool,
    pub cancelled: bool,
    pub dry_run: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionOutcome {
    pub ok: bool,
    pub cancelled: bool,
    pub dry_run: bool,
    pub message: String,
    pub kind: String,
    pub summary: String,
    pub audit_id: String,
}

#[derive(Clone, Debug)]
pub struct ConfirmationPrompt {
    pub source: String,
    pub summary: String,
    pub dangerous: bool,
}

impl ConfirmationPrompt {
    pub fn message(&self) -> String {
        let mut text = format!(
            "来源：{}\n\n将执行：{}\n\n",
            self.source, self.summary
        );
        if self.dangerous {
            text.push_str("注意：此操作会启动本机程序或脚本，并继承伴侣当前的管理员权限。\n");
            text.push_str("只有在完全信任配置中的目标路径时才选择“是”。\n\n");
        }
        text.push_str("本次操作会写入本地动作审计日志。\n\n确定现在执行吗？");
        text
    }
}

#[derive(Clone, Debug)]
struct RuleState {
    since: Option<Instant>,
    last_fired: Option<Instant>,
}

impl Default for RuleState {
    fn default() -> Self {
        Self {
            since: None,
            last_fired: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
}

pub struct ActionEngine {
    dry_run: bool,
    config_path: PathBuf,
    audit_path: PathBuf,
    config: RwLock<ActionConfig>,
    config_error: Mutex<Option<String>>,
    config_stamp: Mutex<Option<FileStamp>>,
    audit: Mutex<VecDeque<AuditEntry>>,
    rule_state: Mutex<HashMap<String, RuleState>>,
    confirm_gate: Mutex<()>,
}

impl ActionEngine {
    pub fn new(config_path: Option<PathBuf>, dry_run: bool) -> Arc<Self> {
        let path = config_path.unwrap_or_else(default_config_path);
        let audit_path = path
            .parent()
            .map(|parent| parent.join("actions-audit.log"))
            .unwrap_or_else(|| PathBuf::from("actions-audit.log"));
        let engine = Arc::new(Self {
            dry_run,
            config_path: path,
            audit_path,
            config: RwLock::new(ActionConfig::default()),
            config_error: Mutex::new(None),
            config_stamp: Mutex::new(None),
            audit: Mutex::new(VecDeque::new()),
            rule_state: Mutex::new(HashMap::new()),
            confirm_gate: Mutex::new(()),
        });
        engine.ensure_config();
        engine
    }

    fn set_config_error(&self, message: Option<String>) {
        if let Ok(mut error) = self.config_error.lock() {
            *error = message;
        }
    }

    fn config_error(&self) -> Option<String> {
        self.config_error.lock().ok().and_then(|error| error.clone())
    }

    fn ensure_config(&self) {
        if !self.config_path.exists() {
            let default = default_config();
            if let Some(parent) = self.config_path.parent() {
                if let Err(error) = std::fs::create_dir_all(parent) {
                    self.set_config_error(Some(format!("无法创建动作配置目录：{error}")));
                    return;
                }
            }
            let text = serde_json::to_string_pretty(&default).unwrap_or_else(|_| "{}".to_owned());
            match std::fs::write(&self.config_path, format!("{text}\n")) {
                Ok(()) => {
                    if let Ok(mut config) = self.config.write() {
                        *config = default;
                    }
                    self.set_config_error(None);
                }
                Err(error) => {
                    self.set_config_error(Some(format!("无法写入动作配置：{error}")));
                }
            }
        }
        self.reload(false);
    }

    fn stamp(&self) -> Option<FileStamp> {
        let meta = std::fs::metadata(&self.config_path).ok()?;
        Some(FileStamp {
            modified: meta.modified().ok(),
            len: meta.len(),
        })
    }

    /// Re-read the user-edited config when its size or mtime changed. Invalid
    /// edits never replace the last known-good configuration.
    pub fn reload(&self, force: bool) -> bool {
        let stamp = self.stamp();
        if !force {
            let unchanged = {
                let current = self.config_stamp.lock().ok().and_then(|slot| slot.clone());
                current.is_some() && current == stamp
            };
            if unchanged {
                return false;
            }
        }
        if let Ok(mut current) = self.config_stamp.lock() {
            *current = stamp.clone();
        }
        let Some(_) = stamp else {
            self.set_config_error(Some(format!(
                "动作配置文件不存在：{}；删除后重新启动可恢复默认示例",
                self.config_path.display()
            )));
            return false;
        };
        let parsed = std::fs::read_to_string(&self.config_path)
            .map_err(|error| format!("读取动作配置失败：{error}"))
            .and_then(|text| {
                serde_json::from_str::<ActionConfig>(&text)
                    .map_err(|error| format!("解析动作配置失败：{error}"))
            })
            .and_then(|config| {
                validate_config(&config)?;
                Ok(config)
            });
        match parsed {
            Ok(config) => {
                if let Ok(mut current) = self.config.write() {
                    *current = config;
                }
                self.set_config_error(None);
                true
            }
            Err(error) => {
                self.set_config_error(Some(error));
                false
            }
        }
    }

    pub fn config(&self) -> ActionConfig {
        self.config
            .read()
            .map(|config| config.clone())
            .unwrap_or_default()
    }

    fn resolve(&self, request: &ActionRequest) -> Result<ResolvedAction, String> {
        resolve_request(request, &self.config())
    }

    pub fn interpret_command(&self, text: &str) -> Option<ActionRequest> {
        self.reload(false);
        interpret_with_config(text, &self.config())
    }

    pub fn api_payload(&self) -> Value {
        self.reload(false);
        let config = self.config();
        let error = self.config_error();
        let rules: Vec<Value> = config
            .rules
            .iter()
            .map(|rule| {
                let action_summary = resolve_request(&rule.then, &config)
                    .map(|action| action.summary())
                    .unwrap_or_else(|error| format!("无效动作：{error}"));
                json!({
                    "id": rule.id,
                    "name": if rule.name.trim().is_empty() { rule.id.as_str() } else { rule.name.as_str() },
                    "enabled": rule.enabled,
                    "condition": describe_condition(&rule.when),
                    "actionSummary": action_summary,
                    "cooldownMs": rule.cooldown_ms,
                    "forMs": rule.when.for_ms,
                })
            })
            .collect();
        let apps: Vec<Value> = config
            .apps
            .iter()
            .map(|entry| {
                json!({
                    "id": entry.id,
                    "label": entry.display_label(),
                    "path": entry.path,
                    "args": entry.args,
                })
            })
            .collect();
        let scripts: Vec<Value> = config
            .scripts
            .iter()
            .map(|entry| {
                json!({
                    "id": entry.id,
                    "label": entry.display_label(),
                    "path": entry.path,
                    "args": entry.args,
                })
            })
            .collect();
        let audit: Vec<AuditEntry> = self
            .audit
            .lock()
            .map(|audit| audit.iter().rev().cloned().collect())
            .unwrap_or_default();
        json!({
            "ok": true,
            "enabled": true,
            "dryRun": self.dry_run,
            "nativeConfirmation": !self.dry_run,
            "automationEnabled": config.automation_enabled,
            "configPath": self.config_path.to_string_lossy(),
            "auditPath": self.audit_path.to_string_lossy(),
            "configError": error,
            "catalog": catalog_json(),
            "apps": apps,
            "scripts": scripts,
            "rules": rules,
            "audit": audit,
            "commands": [
                "把音量调到 35",
                "静音 / 取消静音",
                "下一首 / 上一首 / 播放暂停",
                "切换到节能模式",
                "锁定电脑",
                "打开 https://example.com",
                "打开应用 notepad",
                "运行脚本 cleanup"
            ],
        })
    }

    fn record(
        &self,
        kind: &str,
        summary: &str,
        source: &str,
        rule: Option<&str>,
        ok: bool,
        cancelled: bool,
        message: String,
    ) -> ExecutionOutcome {
        let id = uuid::Uuid::new_v4().to_string();
        let entry = AuditEntry {
            id: id.clone(),
            ts: chrono::Utc::now().timestamp_millis(),
            source: source.to_owned(),
            kind: kind.to_owned(),
            summary: summary.chars().take(300).collect(),
            ok,
            cancelled,
            dry_run: self.dry_run,
            message: message.chars().take(500).collect(),
            rule: rule.map(str::to_owned),
        };
        if let Ok(mut audit) = self.audit.lock() {
            if audit.len() >= AUDIT_CAPACITY {
                audit.pop_front();
            }
            audit.push_back(entry.clone());
        }
        self.append_audit_line(&entry);
        ExecutionOutcome {
            ok,
            cancelled,
            dry_run: self.dry_run,
            message,
            kind: entry.kind,
            summary: entry.summary,
            audit_id: id,
        }
    }

    fn append_audit_line(&self, entry: &AuditEntry) {
        if let Some(parent) = self.audit_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(metadata) = std::fs::metadata(&self.audit_path) {
            if metadata.len() > 2_000_000 {
                let old = self.audit_path.with_extension("log.1");
                let _ = std::fs::remove_file(&old);
                let _ = std::fs::rename(&self.audit_path, &old);
            }
        }
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.audit_path)
        {
            use std::io::Write;
            if let Ok(line) = serde_json::to_string(entry) {
                let _ = writeln!(file, "{line}");
            }
        }
    }

    fn execute_resolved(
        &self,
        action: &ResolvedAction,
        source: &str,
        rule: Option<&str>,
    ) -> ExecutionOutcome {
        let summary = action.audit_summary();
        if self.dry_run {
            let message = format!("演练模式：未实际执行「{}」", action.summary());
            return self.record(action.kind(), &summary, source, rule, true, false, message);
        }
        match platform::execute(action) {
            Ok(message) => self.record(action.kind(), &summary, source, rule, true, false, message),
            Err(error) => self.record(
                action.kind(),
                &summary,
                source,
                rule,
                false,
                false,
                format!("{}失败：{error}", action.summary()),
            ),
        }
    }

    /// Interactive execution from the HTTP console, chat or voice. Always
    /// requires a native confirmation unless dry-run is enabled.
    pub fn run_confirmed(&self, request: ActionRequest, source: &str) -> ExecutionOutcome {
        let _guard = match self.confirm_gate.try_lock() {
            Ok(guard) => guard,
            Err(_) => {
                return self.record(
                    &request.kind,
                    &request.kind,
                    source,
                    None,
                    false,
                    false,
                    "另一个动作正在等待确认或执行，请稍后再试。".to_owned(),
                )
            }
        };
        let action = match self.resolve(&request) {
            Ok(action) => action,
            Err(error) => {
                return self.record(
                    &request.kind,
                    &request.kind,
                    source,
                    None,
                    false,
                    false,
                    format!("非法动作请求：{error}"),
                )
            }
        };
        let summary = action.summary();
        let audit_summary = action.audit_summary();
        let confirmed = if self.dry_run {
            true
        } else {
            let prompt = ConfirmationPrompt {
                source: source_label(source),
                summary: summary.clone(),
                dangerous: action.dangerous(),
            };
            native_confirm(&prompt.message())
        };
        if !confirmed {
            return self.record(
                action.kind(),
                &audit_summary,
                source,
                None,
                false,
                true,
                "用户取消了动作，未做任何更改。".to_owned(),
            );
        }
        self.execute_resolved(&action, source, None)
    }

    /// Same as [`Self::run_confirmed`] but with an injected confirmer. Used by
    /// tests; production always uses the native Windows dialog.
    #[cfg(test)]
    fn run_with_confirmer(
        &self,
        request: ActionRequest,
        source: &str,
        confirmer: &(dyn Fn(&ConfirmationPrompt) -> bool + Send + Sync),
    ) -> ExecutionOutcome {
        let _guard = match self.confirm_gate.try_lock() {
            Ok(guard) => guard,
            Err(_) => {
                return self.record(
                    &request.kind,
                    &request.kind,
                    source,
                    None,
                    false,
                    false,
                    "另一个动作正在等待确认或执行。".to_owned(),
                )
            }
        };
        let action = match self.resolve(&request) {
            Ok(action) => action,
            Err(error) => {
                return self.record(
                    &request.kind,
                    &request.kind,
                    source,
                    None,
                    false,
                    false,
                    format!("非法动作请求：{error}"),
                )
            }
        };
        let prompt = ConfirmationPrompt {
            source: source_label(source),
            summary: action.summary(),
            dangerous: action.dangerous(),
        };
        if !confirmer(&prompt) {
            return self.record(
                action.kind(),
                &action.audit_summary(),
                source,
                None,
                false,
                true,
                "用户取消了动作，未做任何更改。".to_owned(),
            );
        }
        self.execute_resolved(&action, source, None)
    }

    fn execute_automation(&self, rule_id: &str, request: &ActionRequest) -> Option<ExecutionOutcome> {
        let config = self.config();
        if !config.automation_enabled {
            return None;
        }
        let Some(rule) = config.rules.iter().find(|rule| rule.id == rule_id && rule.enabled) else {
            return None;
        };
        let action = match resolve_request(&rule.then, &config) {
            Ok(action) => action,
            Err(error) => {
                return Some(self.record(
                    &request.kind,
                    &request.kind,
                    &format!("rule:{}", rule.id),
                    Some(&rule.id),
                    false,
                    false,
                    format!("规则动作无效：{error}"),
                ))
            }
        };
        let source = format!("rule:{}", rule.id);
        Some(self.execute_resolved(&action, &source, Some(&rule.id)))
    }

    /// Evaluate telemetry against the user-authored rules. Rules fire only
    /// after their `forMs` sustained window and respect `cooldownMs`.
    pub fn evaluate_snapshot(&self, snapshot: &Value) -> Vec<ExecutionOutcome> {
        self.evaluate_at(snapshot, Instant::now())
    }

    fn evaluate_at(&self, snapshot: &Value, now: Instant) -> Vec<ExecutionOutcome> {
        self.reload(false);
        let config = self.config();
        if !config.automation_enabled {
            return Vec::new();
        }
        let data = snapshot.get("data").unwrap_or(snapshot);
        let mut to_fire: Vec<(String, ActionRequest)> = Vec::new();
        {
            let mut states = match self.rule_state.lock() {
                Ok(states) => states,
                Err(_) => return Vec::new(),
            };
            for rule in &config.rules {
                if !rule.enabled {
                    continue;
                }
                let state = states.entry(rule.id.clone()).or_default();
                let condition = condition_matches(&rule.when, data);
                if !condition {
                    state.since = None;
                    continue;
                }
                let since = *state.since.get_or_insert(now);
                let sustained = now.saturating_duration_since(since)
                    >= Duration::from_millis(rule.when.for_ms);
                let cooled = state
                    .last_fired
                    .map(|last| now.saturating_duration_since(last) >= Duration::from_millis(rule.cooldown_ms))
                    .unwrap_or(true);
                if sustained && cooled {
                    state.last_fired = Some(now);
                    state.since = Some(now);
                    to_fire.push((rule.id.clone(), rule.then.clone()));
                }
            }
        }
        let mut outcomes = Vec::new();
        for (rule_id, request) in to_fire {
            if let Some(outcome) = self.execute_automation(&rule_id, &request) {
                outcomes.push(outcome);
            }
        }
        outcomes
    }

    pub fn rule_monitor(
        self: &Arc<Self>,
        mut latest: tokio::sync::watch::Receiver<Option<String>>,
        stop: CancellationToken,
    ) -> std::thread::JoinHandle<()> {
        let engine = Arc::clone(self);
        std::thread::Builder::new()
            .name("clt-actions-rules".to_owned())
            .spawn(move || {
                while !stop.is_cancelled() {
                    if latest.has_changed().unwrap_or(false) {
                        let envelope = latest.borrow_and_update().clone();
                        if let Some(text) = envelope {
                            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                                let fired = engine.evaluate_snapshot(&value);
                                for outcome in fired {
                                    tracing::info!(
                                        rule = outcome.kind.as_str(),
                                        ok = outcome.ok,
                                        dry_run = outcome.dry_run,
                                        "automation rule fired"
                                    );
                                }
                            }
                        }
                    }
                    if crate::service::wait_for_stop(&stop, Duration::from_millis(150)) {
                        break;
                    }
                }
            })
            .expect("spawn action rule monitor")
    }
}

pub fn default_config_path() -> PathBuf {
    if let Some(path) = std::env::var_os("CLT_ACTIONS_CONFIG") {
        if !path.is_empty() {
            return PathBuf::from(path);
        }
    }
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join("AppData").join("Roaming")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("CLT-ORBITAL").join("actions.json")
}

fn source_label(source: &str) -> String {
    if let Some(rule) = source.strip_prefix("rule:") {
        return format!("自动化规则 {rule}");
    }
    match source {
        "console" => "AI 控制台 / 动作中心".to_owned(),
        "assistant" => "桌面 AI 助手语音".to_owned(),
        "chat" => "AI 对话命令".to_owned(),
        other => other.to_owned(),
    }
}

fn default_config() -> ActionConfig {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_owned());
    let system32 = format!("{system_root}\\System32");
    let apps = if cfg!(windows) {
        vec![
            AllowEntry {
                id: "notepad".to_owned(),
                label: "记事本".to_owned(),
                path: format!("{system32}\\notepad.exe"),
                args: Vec::new(),
            },
            AllowEntry {
                id: "calculator".to_owned(),
                label: "计算器".to_owned(),
                path: format!("{system32}\\calc.exe"),
                args: Vec::new(),
            },
        ]
    } else {
        Vec::new()
    };
    ActionConfig {
        version: 1,
        automation_enabled: false,
        apps,
        scripts: Vec::new(),
        rules: vec![
            AutomationRule {
                id: "cpu-sustained-high".to_owned(),
                name: "CPU 持续高于 85% 时切换到节能模式".to_owned(),
                enabled: false,
                when: RuleCondition {
                    kind: "metric".to_owned(),
                    metric: Some("cpuLoad".to_owned()),
                    op: Some("gte".to_owned()),
                    value: Some(85.0),
                    name: None,
                    for_ms: 30_000,
                },
                cooldown_ms: 600_000,
                then: ActionRequest {
                    kind: "setPowerPlan".to_owned(),
                    plan: Some("powerSaver".to_owned()),
                    ..ActionRequest::default()
                },
            },
            AutomationRule {
                id: "disk-space-low".to_owned(),
                name: "磁盘已用高于 92% 时打开存储设置".to_owned(),
                enabled: false,
                when: RuleCondition {
                    kind: "metric".to_owned(),
                    metric: Some("diskUsedPct".to_owned()),
                    op: Some("gte".to_owned()),
                    value: Some(92.0),
                    name: None,
                    for_ms: 30_000,
                },
                cooldown_ms: 1_800_000,
                then: ActionRequest {
                    kind: "openSettings".to_owned(),
                    page: Some("storage".to_owned()),
                    ..ActionRequest::default()
                },
            },
        ],
    }
}

fn validate_config(config: &ActionConfig) -> Result<(), String> {
    if config.version != 1 {
        return Err("动作配置 version 必须为 1".to_owned());
    }
    validate_entries("apps", &config.apps)?;
    validate_entries("scripts", &config.scripts)?;
    let mut rule_ids = HashMap::new();
    for rule in &config.rules {
        if !valid_alias(&rule.id) {
            return Err(format!("规则 id 无效：{}（仅允许 1–32 位字母数字/下划线/连字符）", rule.id));
        }
        if rule_ids.insert(rule.id.clone(), true).is_some() {
            return Err(format!("规则 id 重复：{}", rule.id));
        }
        if rule.name.chars().count() > 80 {
            return Err(format!("规则名称过长：{}", rule.id));
        }
        if rule.cooldown_ms > MAX_RULE_COOLDOWN_MS {
            return Err(format!("规则 {} 的 cooldownMs 过大", rule.id));
        }
        validate_condition(&rule.when).map_err(|error| format!("规则 {}：{error}", rule.id))?;
        resolve_request(&rule.then, config).map_err(|error| format!("规则 {}：{error}", rule.id))?;
    }
    Ok(())
}

fn validate_entries(label: &str, entries: &[AllowEntry]) -> Result<(), String> {
    let mut seen = HashMap::new();
    for entry in entries {
        if !valid_alias(&entry.id) {
            return Err(format!("{label} 中的 id 无效：{}", entry.id));
        }
        if seen.insert(entry.id.clone(), true).is_some() {
            return Err(format!("{label} 中的 id 重复：{}", entry.id));
        }
        if entry.label.chars().count() > 60 {
            return Err(format!("{label} 中的 label 过长：{}", entry.id));
        }
        if entry.path.trim().is_empty()
            || entry.path.len() > 1024
            || entry.path.contains('\0')
            || !PathBuf::from(&entry.path).is_absolute()
        {
            return Err(format!("{label} 中的 path 必须是绝对路径：{}", entry.id));
        }
        if entry.args.len() > 16 || entry.args.iter().any(|arg| arg.len() > 500 || arg.contains('\0')) {
            return Err(format!("{label} 中的 args 过多或过长：{}", entry.id));
        }
    }
    Ok(())
}

fn valid_alias(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if value.len() > 32 || !(first.is_ascii_alphanumeric()) {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn validate_condition(condition: &RuleCondition) -> Result<(), String> {
    if condition.for_ms > MAX_RULE_FOR_MS {
        return Err("when.forMs 必须在 0–3600000 之间".to_owned());
    }
    match condition.kind.as_str() {
        "metric" => {
            let Some(metric) = condition.metric.as_deref() else {
                return Err("metric 条件缺少 metric".to_owned());
            };
            if !METRICS.contains(&metric) {
                return Err(format!("不支持的 metric：{metric}"));
            }
            let op = condition.op.as_deref().unwrap_or("");
            if !matches!(op, "gt" | "gte" | "lt" | "lte") {
                return Err("when.op 必须是 gt/gte/lt/lte".to_owned());
            }
            match condition.value {
                Some(value) if value.is_finite() => {}
                _ => return Err("when.value 必须是有限数字".to_owned()),
            }
            if condition.name.is_some() {
                return Err("metric 条件不能同时包含 name".to_owned());
            }
        }
        "processRunning" => {
            let Some(name) = condition.name.as_deref() else {
                return Err("processRunning 条件缺少 name".to_owned());
            };
            if name.trim().is_empty() || name.chars().count() > 120 || name.contains('\0') {
                return Err("processRunning 的 name 无效".to_owned());
            }
            if condition.metric.is_some() || condition.op.is_some() || condition.value.is_some() {
                return Err("processRunning 条件不能包含 metric/op/value".to_owned());
            }
        }
        other => return Err(format!("不支持的 when.type：{other}")),
    }
    Ok(())
}

fn describe_condition(condition: &RuleCondition) -> String {
    match condition.kind.as_str() {
        "processRunning" => format!(
            "进程 {} 正在运行",
            condition.name.as_deref().unwrap_or("?")
        ),
        _ => {
            let metric = condition.metric.as_deref().unwrap_or("?");
            let op = match condition.op.as_deref() {
                Some("gt") => ">",
                Some("gte") => "≥",
                Some("lt") => "<",
                Some("lte") => "≤",
                _ => "?",
            };
            let value = condition.value.unwrap_or(0.0);
            let sustained = if condition.for_ms > 0 {
                format!("，持续 {} 秒", condition.for_ms / 1000)
            } else {
                String::new()
            };
            format!("{metric} {op} {value}{sustained}")
        }
    }
}

fn catalog_json() -> Value {
    json!([
        {"kind":"setVolume","label":"设置系统音量","params":"volume (0–100)"},
        {"kind":"setMute","label":"静音 / 取消静音","params":"muted (boolean)"},
        {"kind":"toggleMute","label":"切换静音","params":""},
        {"kind":"setPowerPlan","label":"切换电源计划","params":"plan: balanced | highPerformance | powerSaver"},
        {"kind":"openUrl","label":"打开网址","params":"url (http/https)"},
        {"kind":"openApp","label":"启动已批准应用","params":"app (allowlisted id)"},
        {"kind":"runScript","label":"运行已批准脚本","params":"script (allowlisted id)"},
        {"kind":"lockWorkstation","label":"锁定 Windows","params":""},
        {"kind":"openSettings","label":"打开 Windows 设置","params":"page: notifications | focus | sound | power | bluetooth | startup | storage | network | display"},
        {"kind":"mediaKey","label":"媒体键","params":"key: prev | next | playpause | volup | voldown"}
    ])
}

fn settings_uri(page: &str) -> Option<&'static str> {
    match page {
        "notifications" => Some("ms-settings:notifications"),
        "focus" => Some("ms-settings:quiethours"),
        "sound" => Some("ms-settings:sound"),
        "power" => Some("ms-settings:powersleep"),
        "bluetooth" => Some("ms-settings:bluetooth"),
        "startup" => Some("ms-settings:startupapps"),
        "storage" => Some("ms-settings:storagesense"),
        "network" => Some("ms-settings:network"),
        "display" => Some("ms-settings:display"),
        _ => None,
    }
}

fn resolve_request(request: &ActionRequest, config: &ActionConfig) -> Result<ResolvedAction, String> {
    match request.kind.as_str() {
        "setVolume" => {
            if let Some(extra) = request.has_extra_fields(&["volume"]) {
                return Err(format!("setVolume 不接受字段 {extra}"));
            }
            let Some(volume) = request.volume else {
                return Err("setVolume 需要 volume（0–100）".to_owned());
            };
            if volume > 100 {
                return Err("volume 必须在 0–100 之间".to_owned());
            }
            Ok(ResolvedAction::SetVolume(volume))
        }
        "setMute" => {
            if let Some(extra) = request.has_extra_fields(&["muted"]) {
                return Err(format!("setMute 不接受字段 {extra}"));
            }
            let Some(muted) = request.muted else {
                return Err("setMute 需要 muted（true/false）".to_owned());
            };
            Ok(ResolvedAction::SetMute(muted))
        }
        "toggleMute" => {
            if let Some(extra) = request.has_extra_fields(&[]) {
                return Err(format!("toggleMute 不接受字段 {extra}"));
            }
            Ok(ResolvedAction::ToggleMute)
        }
        "setPowerPlan" => {
            if let Some(extra) = request.has_extra_fields(&["plan"]) {
                return Err(format!("setPowerPlan 不接受字段 {extra}"));
            }
            let Some(plan) = request.plan.as_deref() else {
                return Err("setPowerPlan 需要 plan".to_owned());
            };
            let (id, label) = match plan {
                "balanced" => ("balanced", "平衡"),
                "highPerformance" => ("highPerformance", "高性能"),
                "powerSaver" => ("powerSaver", "节能"),
                _ => return Err("plan 必须是 balanced / highPerformance / powerSaver".to_owned()),
            };
            Ok(ResolvedAction::SetPowerPlan(id, label))
        }
        "openUrl" => {
            if let Some(extra) = request.has_extra_fields(&["url"]) {
                return Err(format!("openUrl 不接受字段 {extra}"));
            }
            let Some(url) = request.url.as_deref() else {
                return Err("openUrl 需要 url".to_owned());
            };
            if url.len() > MAX_URL_LEN || url.chars().any(char::is_whitespace) {
                return Err("url 过长或包含空白字符".to_owned());
            }
            let parsed = url::Url::parse(url).map_err(|_| "url 无效".to_owned())?;
            if !matches!(parsed.scheme(), "http" | "https") {
                return Err("url 仅支持 http/https".to_owned());
            }
            if !parsed.username().is_empty() || parsed.password().is_some() {
                return Err("url 不能包含用户名或密码".to_owned());
            }
            Ok(ResolvedAction::OpenUrl(url.to_owned()))
        }
        "openApp" | "runScript" => {
            let field = if request.kind == "openApp" { "app" } else { "script" };
            if let Some(extra) = request.has_extra_fields(&[field]) {
                return Err(format!("{} 不接受字段 {extra}", request.kind));
            }
            let Some(alias) = (if request.kind == "openApp" { request.app.as_deref() } else { request.script.as_deref() }) else {
                return Err(format!("{} 需要 {field}", request.kind));
            };
            let list = if request.kind == "openApp" { &config.apps } else { &config.scripts };
            let Some(entry) = list.iter().find(|entry| entry.id == alias) else {
                return Err(format!("{alias} 不在本地白名单中，请先由本人在 actions.json 中添加"));
            };
            let path = PathBuf::from(&entry.path);
            if request.kind == "runScript" {
                let extension = path.extension().and_then(|ext| ext.to_str()).map(|ext| ext.to_ascii_lowercase());
                if !matches!(extension.as_deref(), Some("ps1") | Some("exe")) {
                    return Err("runScript 仅支持白名单中的 .ps1 或 .exe 文件".to_owned());
                }
            }
            if request.kind == "openApp" {
                Ok(ResolvedAction::OpenApp {
                    label: entry.display_label().to_owned(),
                    path,
                    args: entry.args.clone(),
                })
            } else {
                Ok(ResolvedAction::RunScript {
                    label: entry.display_label().to_owned(),
                    path,
                    args: entry.args.clone(),
                })
            }
        }
        "lockWorkstation" => {
            if let Some(extra) = request.has_extra_fields(&[]) {
                return Err(format!("lockWorkstation 不接受字段 {extra}"));
            }
            Ok(ResolvedAction::LockWorkstation)
        }
        "openSettings" => {
            if let Some(extra) = request.has_extra_fields(&["page"]) {
                return Err(format!("openSettings 不接受字段 {extra}"));
            }
            let Some(page) = request.page.as_deref() else {
                return Err("openSettings 需要 page".to_owned());
            };
            let Some(uri) = settings_uri(page) else {
                return Err("不支持的设置页面".to_owned());
            };
            let static_page = match page {
                "notifications" => "notifications",
                "focus" => "focus",
                "sound" => "sound",
                "power" => "power",
                "bluetooth" => "bluetooth",
                "startup" => "startup",
                "storage" => "storage",
                "network" => "network",
                "display" => "display",
                _ => unreachable!(),
            };
            Ok(ResolvedAction::OpenSettings { page: static_page, uri })
        }
        "mediaKey" => {
            if let Some(extra) = request.has_extra_fields(&["key"]) {
                return Err(format!("mediaKey 不接受字段 {extra}"));
            }
            let Some(key) = request.key.as_deref() else {
                return Err("mediaKey 需要 key".to_owned());
            };
            if !MEDIA_KEYS.contains(&key) {
                return Err("mediaKey key 无效".to_owned());
            }
            Ok(ResolvedAction::MediaKey(key.to_owned()))
        }
        other => Err(format!("未知动作类型：{other}")),
    }
}

fn condition_matches(condition: &RuleCondition, data: &Value) -> bool {
    match condition.kind.as_str() {
        "processRunning" => {
            let Some(name) = condition.name.as_deref() else {
                return false;
            };
            return data
                .get("processes")
                .and_then(Value::as_array)
                .map(|processes| {
                    processes.iter().any(|process| {
                        process
                            .get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|candidate| candidate.eq_ignore_ascii_case(name))
                    })
                })
                .unwrap_or(false);
        }
        _ => {}
    }
    let Some(metric) = condition.metric.as_deref() else {
        return false;
    };
    let Some(value) = data
        .get("metrics")
        .and_then(|metrics| metrics.get(metric))
        .and_then(Value::as_f64)
    else {
        return false;
    };
    if !value.is_finite() {
        return false;
    }
    let Some(target) = condition.value else {
        return false;
    };
    match condition.op.as_deref() {
        Some("gt") => value > target,
        Some("gte") => value >= target,
        Some("lt") => value < target,
        Some("lte") => value <= target,
        _ => false,
    }
}

fn normalize_command(text: &str) -> String {
    let spaced = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = spaced.trim();
    trimmed
        .trim_end_matches(|c: char| matches!(c, '。' | '.' | '!' | '！' | '?' | '？' | '，' | ',' | ';' | '；'))
        .trim()
        .to_owned()
}

fn strip_politeness(mut text: String) -> String {
    loop {
        let lower = text.to_ascii_lowercase();
        let mut stripped = false;
        let prefixes = [
            "请帮我", "请帮忙", "帮我", "麻烦你", "麻烦", "帮忙", "请你", "请",
            "please ", "please", "could you ", "can you ", "would you ",
        ];
        for prefix in prefixes {
            if lower.starts_with(prefix) {
                text = text[prefix.len()..].trim_start().to_owned();
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }
    text
}

fn interpret_with_config(text: &str, config: &ActionConfig) -> Option<ActionRequest> {
    let normalized = normalize_command(text);
    if normalized.is_empty() || normalized.chars().count() > 600 {
        return None;
    }
    let stripped = strip_politeness(normalized);
    let lower = stripped.to_lowercase();
    let compact = lower.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    let compact_original = stripped.chars().filter(|c| !c.is_whitespace()).collect::<String>();

    // Volume with an explicit percentage. Anchored so normal questions go to
    // the language model untouched.
    let volume_cn = Regex::new(r"^(?:把|将)?(?:电脑|系统)?音量(?:调到|调至|调成|设置为|设为|到|为)?(\d{1,3})%?$").unwrap();
    let volume_en = Regex::new(r"^(?:set\s+)?(?:the\s+)?(?:system\s+)?volume(?:\s+to)?\s+(\d{1,3})\s*%?$").unwrap();
    let volume_capture = volume_cn
        .captures(&compact)
        .or_else(|| volume_en.captures(&lower))
        .and_then(|captures| captures.get(1))
        .and_then(|value| value.as_str().parse::<u32>().ok());
    if let Some(volume) = volume_capture {
        return Some(ActionRequest {
            kind: "setVolume".to_owned(),
            volume: Some(volume.min(100)),
            ..ActionRequest::default()
        });
    }

    if matches!(compact.as_str(), "静音" | "关闭声音" | "关闭所有声音" | "系统静音")
        || matches!(lower.as_str(), "mute" | "mute audio" | "silence")
    {
        return Some(ActionRequest {
            kind: "setMute".to_owned(),
            muted: Some(true),
            ..ActionRequest::default()
        });
    }
    if matches!(compact.as_str(), "取消静音" | "解除静音" | "恢复声音" | "取消系统静音")
        || matches!(lower.as_str(), "unmute" | "unmute audio")
    {
        return Some(ActionRequest {
            kind: "setMute".to_owned(),
            muted: Some(false),
            ..ActionRequest::default()
        });
    }
    if matches!(compact.as_str(), "切换静音" | "切换系统静音")
        || matches!(lower.as_str(), "toggle mute")
    {
        return Some(ActionRequest {
            kind: "toggleMute".to_owned(),
            ..ActionRequest::default()
        });
    }

    let media = match compact.as_str() {
        "下一首" | "下一曲" | "下一首歌" | "切歌" => Some("next"),
        "上一首" | "上一曲" | "上一首歌" => Some("prev"),
        "播放暂停" | "暂停播放" | "播放或暂停" => Some("playpause"),
        "音量增大" | "调高音量" | "音量调高" | "增大音量" | "大声点" => Some("volup"),
        "音量降低" | "调低音量" | "音量调低" | "减小音量" | "小声点" => Some("voldown"),
        _ => match lower.as_str() {
            "next track" | "next" => Some("next"),
            "previous track" | "previous" => Some("prev"),
            "play pause" | "playpause" | "play/pause" => Some("playpause"),
            "volume up" => Some("volup"),
            "volume down" => Some("voldown"),
            _ => None,
        },
    };
    if let Some(key) = media {
        return Some(ActionRequest {
            kind: "mediaKey".to_owned(),
            key: Some(key.to_owned()),
            ..ActionRequest::default()
        });
    }

    let plan = match compact.as_str() {
        "高性能" | "高性能模式" | "切换到高性能" | "切换到高性能模式" | "性能模式" => Some("highPerformance"),
        "节能" | "节能模式" | "切换到节能" | "切换到节能模式" | "省电模式" => Some("powerSaver"),
        "平衡" | "平衡模式" | "切换到平衡" | "切换到平衡模式" => Some("balanced"),
        _ => match lower.as_str() {
            "high performance" | "high performance mode" => Some("highPerformance"),
            "power saver" | "power saver mode" | "battery saver" => Some("powerSaver"),
            "balanced" | "balanced mode" => Some("balanced"),
            _ => None,
        },
    };
    if let Some(plan) = plan {
        return Some(ActionRequest {
            kind: "setPowerPlan".to_owned(),
            plan: Some(plan.to_owned()),
            ..ActionRequest::default()
        });
    }

    if matches!(compact.as_str(), "锁定电脑" | "锁定工作站" | "锁屏" | "锁定")
        || matches!(lower.as_str(), "lock" | "lock screen" | "lock computer" | "lock workstation")
    {
        return Some(ActionRequest {
            kind: "lockWorkstation".to_owned(),
            ..ActionRequest::default()
        });
    }

    let settings = match compact.as_str() {
        "打开通知设置" | "通知设置" | "打开专注助手" | "专注助手" | "打开勿扰设置" | "勿扰设置" => Some("notifications"),
        "打开声音设置" | "声音设置" => Some("sound"),
        "打开电源设置" | "电源设置" => Some("power"),
        "打开蓝牙设置" | "蓝牙设置" => Some("bluetooth"),
        "打开启动项设置" | "启动项设置" | "开机自启设置" => Some("startup"),
        "打开存储设置" | "存储设置" => Some("storage"),
        "打开网络设置" | "网络设置" => Some("network"),
        "打开显示设置" | "显示设置" => Some("display"),
        _ => match lower.as_str() {
            "open notification settings" | "notification settings" => Some("notifications"),
            "open sound settings" | "sound settings" => Some("sound"),
            "open power settings" | "power settings" => Some("power"),
            "open bluetooth settings" | "bluetooth settings" => Some("bluetooth"),
            "open startup settings" | "startup settings" => Some("startup"),
            "open storage settings" | "storage settings" => Some("storage"),
            "open network settings" | "network settings" => Some("network"),
            "open display settings" | "display settings" => Some("display"),
            _ => None,
        },
    };
    if let Some(page) = settings {
        return Some(ActionRequest {
            kind: "openSettings".to_owned(),
            page: Some(page.to_owned()),
            ..ActionRequest::default()
        });
    }

    let url_cn = Regex::new(r"^打开(?:网页|网址|链接)?(https?://\S+)$").unwrap();
    let url_en = Regex::new(r"(?i)^open\s+(?:url\s+)?(https?://\S+)$").unwrap();
    let url = url_cn
        .captures(&compact_original)
        .or_else(|| url_en.captures(&stripped))
        .and_then(|captures| captures.get(1))
        .map(|value| value.as_str().to_owned());
    if let Some(url) = url {
        let request = ActionRequest {
            kind: "openUrl".to_owned(),
            url: Some(url),
            ..ActionRequest::default()
        };
        if resolve_request(&request, config).is_ok() {
            return Some(request);
        }
        return None;
    }

    for entry in &config.apps {
        let id = entry.id.to_lowercase();
        let label = entry.display_label().to_lowercase();
        let compact_label = label.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        let candidates_cn = [
            format!("打开应用{id}"),
            format!("打开应用{compact_label}"),
            format!("打开{compact_label}"),
            format!("启动{compact_label}"),
            format!("运行{compact_label}"),
        ];
        if candidates_cn.iter().any(|candidate| candidate == &compact) {
            return Some(ActionRequest {
                kind: "openApp".to_owned(),
                app: Some(entry.id.clone()),
                ..ActionRequest::default()
            });
        }
        let candidates_en = [
            format!("open app {id}"),
            format!("launch {id}"),
            format!("launch {label}"),
            format!("open {label}"),
            format!("start {label}"),
        ];
        if candidates_en.iter().any(|candidate| candidate == &lower) {
            return Some(ActionRequest {
                kind: "openApp".to_owned(),
                app: Some(entry.id.clone()),
                ..ActionRequest::default()
            });
        }
    }

    for entry in &config.scripts {
        let id = entry.id.to_lowercase();
        let label = entry.display_label().to_lowercase();
        let compact_label = label.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        let candidates_cn = [
            format!("运行脚本{id}"),
            format!("运行脚本{compact_label}"),
            format!("执行脚本{id}"),
            format!("执行脚本{compact_label}"),
        ];
        if candidates_cn.iter().any(|candidate| candidate == &compact) {
            return Some(ActionRequest {
                kind: "runScript".to_owned(),
                script: Some(entry.id.clone()),
                ..ActionRequest::default()
            });
        }
        let candidates_en = [
            format!("run script {id}"),
            format!("run script {label}"),
            format!("execute script {id}"),
            format!("execute script {label}"),
        ];
        if candidates_en.iter().any(|candidate| candidate == &lower) {
            return Some(ActionRequest {
                kind: "runScript".to_owned(),
                script: Some(entry.id.clone()),
                ..ActionRequest::default()
            });
        }
    }
    None
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn native_confirm(message: &str) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO,
    };
    use windows::core::PCWSTR;
    let text = wide(message);
    let title = wide("CLT // ORBITAL — 确认本地动作");
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            PCWSTR(title.as_ptr()),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND | MB_TOPMOST,
        )
        .0
            == IDYES.0
    }
}

#[cfg(not(windows))]
fn native_confirm(_message: &str) -> bool {
    false
}

#[cfg(windows)]
mod platform {
    use super::ResolvedAction;

    pub fn execute(action: &ResolvedAction) -> Result<String, String> {
        match action {
            ResolvedAction::SetVolume(percent) => set_volume(*percent),
            ResolvedAction::SetMute(muted) => set_mute(*muted),
            ResolvedAction::ToggleMute => toggle_mute(),
            ResolvedAction::SetPowerPlan(id, label) => set_power_plan(id, label),
            ResolvedAction::OpenUrl(url) => open_target(url),
            ResolvedAction::OpenApp { label, path, args, .. } => launch_app(label, path, args),
            ResolvedAction::RunScript { label, path, args, .. } => launch_script(label, path, args),
            ResolvedAction::LockWorkstation => lock_workstation(),
            ResolvedAction::OpenSettings { uri, .. } => open_target(uri),
            ResolvedAction::MediaKey(key) => {
                crate::media::inject(key);
                Ok(format!("已发送媒体键：{key}"))
            }
        }
    }

    fn audio_with_endpoint<F>(operation: F) -> Result<(), String>
    where
        F: FnOnce(&windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume) -> windows::core::Result<()>
            + Send
            + 'static,
    {
        use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
        use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
        std::thread::Builder::new()
            .name("clt-action-audio".to_owned())
            .spawn(move || unsafe {
                let initialized = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
                let result = (|| -> windows::core::Result<()> {
                    let enumerator: IMMDeviceEnumerator =
                        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                    let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
                    let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
                    operation(&endpoint)
                })();
                if initialized {
                    CoUninitialize();
                }
                result.map_err(|error| format!("系统音频接口错误：{error}"))
            })
            .map_err(|error| format!("无法启动音频操作线程：{error}"))?
            .join()
            .map_err(|_| "音频操作线程异常结束".to_owned())?
    }

    fn set_volume(percent: u32) -> Result<String, String> {
        let level = percent.min(100) as f32 / 100.0;
        audio_with_endpoint(move |endpoint| unsafe {
            endpoint.SetMasterVolumeLevelScalar(level, std::ptr::null())
        })?;
        Ok(format!("系统音量已设置为 {percent}%"))
    }

    fn set_mute(muted: bool) -> Result<String, String> {
        audio_with_endpoint(move |endpoint| unsafe {
            endpoint.SetMute(muted, std::ptr::null())
        })?;
        Ok(if muted { "系统静音已开启".to_owned() } else { "系统静音已取消".to_owned() })
    }

    fn toggle_mute() -> Result<String, String> {
        let muted = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = std::sync::Arc::clone(&muted);
        audio_with_endpoint(move |endpoint| unsafe {
            let current = endpoint.GetMute()?.as_bool();
            flag.store(current, std::sync::atomic::Ordering::SeqCst);
            endpoint.SetMute(!current, std::ptr::null())
        })?;
        let new_state = !muted.load(std::sync::atomic::Ordering::SeqCst);
        Ok(if new_state { "系统静音已开启".to_owned() } else { "系统静音已取消".to_owned() })
    }

    fn set_power_plan(id: &str, label: &str) -> Result<String, String> {
        use windows::Win32::System::Power::PowerSetActiveScheme;
        use windows::core::GUID;
        let guid = match id {
            "balanced" => GUID::from_u128(0x381b4222_f694_41f0_9685_ff5bb260df2e),
            "highPerformance" => GUID::from_u128(0x8c5e7fda_e8bf_4a96_9a85_a6e23a8c635c),
            "powerSaver" => GUID::from_u128(0xa1841308_3541_4fab_bc81_f71556f20b4a),
            _ => return Err("未知电源计划".to_owned()),
        };
        let result = unsafe { PowerSetActiveScheme(None, Some(&guid)) };
        if result.0 == 0 {
            Ok(format!("电源计划已切换为「{label}」"))
        } else {
            Err(format!("PowerSetActiveScheme 返回错误 {}", result.0))
        }
    }

    fn open_target(target: &str) -> Result<String, String> {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        use windows::core::PCWSTR;
        let operation = super::wide("open");
        let file = super::wide(target);
        let result = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(operation.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize > 32 {
            Ok(format!("已交给 Windows 打开：{target}"))
        } else {
            Err(format!("ShellExecuteW 返回 {}", result.0 as isize))
        }
    }

    fn launch_app(label: &str, path: &std::path::Path, args: &[String]) -> Result<String, String> {
        if !path.is_file() {
            return Err(format!("应用文件不存在：{}", path.display()));
        }
        let child = std::process::Command::new(path)
            .args(args)
            .spawn()
            .map_err(|error| format!("启动应用失败：{error}"))?;
        Ok(format!("已启动应用「{label}」（PID {}）", child.id()))
    }

    fn launch_script(label: &str, path: &std::path::Path, args: &[String]) -> Result<String, String> {
        use std::process::Stdio;
        if !path.is_file() {
            return Err(format!("脚本文件不存在：{}", path.display()));
        }
        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.to_ascii_lowercase());
        let mut command = match extension.as_deref() {
            Some("ps1") => {
                let mut command = std::process::Command::new("powershell.exe");
                command.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
                command.arg(path);
                command
            }
            Some("exe") => {
                let mut command = std::process::Command::new(path);
                command.args(args);
                command
            }
            _ => return Err("仅支持白名单中的 .ps1 或 .exe 脚本".to_owned()),
        };
        if extension.as_deref() == Some("ps1") {
            command.args(args);
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let child = command
            .spawn()
            .map_err(|error| format!("运行脚本失败：{error}"))?;
        Ok(format!("已启动批准的脚本「{label}」（PID {}）", child.id()))
    }

    fn lock_workstation() -> Result<String, String> {
        use windows::Win32::System::Shutdown::LockWorkStation;
        unsafe { LockWorkStation() }.map_err(|error| format!("锁定工作站失败：{error}"))?;
        Ok("已锁定 Windows 工作站".to_owned())
    }
}

#[cfg(not(windows))]
mod platform {
    use super::ResolvedAction;

    pub fn execute(_action: &ResolvedAction) -> Result<String, String> {
        Err("本地系统动作仅支持 Windows".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_config(json: Value) -> (PathBuf, Arc<ActionEngine>) {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("clt-actions-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("actions.json");
        std::fs::write(&path, serde_json::to_string_pretty(&json).unwrap()).unwrap();
        let engine = ActionEngine::new(Some(path.clone()), true);
        (root, engine)
    }

    fn cleanup(root: &PathBuf) {
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn creates_default_config_with_disabled_examples() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("clt-actions-test-{}", uuid::Uuid::new_v4()));
        let path = root.join("actions.json");
        let engine = ActionEngine::new(Some(path.clone()), true);
        assert!(path.is_file(), "default config should be written");
        let config = engine.config();
        assert_eq!(config.version, 1);
        assert!(!config.automation_enabled);
        assert!(config.rules.iter().all(|rule| !rule.enabled));
        assert!(engine.config_error().is_none());
        cleanup(&root);
    }

    #[test]
    fn parses_strict_commands_and_leaves_questions_alone() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("clt-actions-test-{}", uuid::Uuid::new_v4()));
        let path = root.join("actions.json");
        let engine = ActionEngine::new(Some(path), true);
        let volume = engine.interpret_command("请帮我把系统音量调到 35%").unwrap();
        assert_eq!(volume.kind, "setVolume");
        assert_eq!(volume.volume, Some(35));
        assert_eq!(engine.interpret_command("静音").unwrap().kind, "setMute");
        assert_eq!(engine.interpret_command("取消静音").unwrap().muted, Some(false));
        assert_eq!(engine.interpret_command("音量调低").unwrap().key.as_deref(), Some("voldown"));
        assert_eq!(engine.interpret_command("切换到节能模式").unwrap().plan.as_deref(), Some("powerSaver"));
        assert_eq!(engine.interpret_command("锁定电脑").unwrap().kind, "lockWorkstation");
        assert_eq!(engine.interpret_command("打开通知设置").unwrap().page.as_deref(), Some("notifications"));
        assert_eq!(
            engine.interpret_command("open https://example.com/docs?q=1").unwrap().url.as_deref(),
            Some("https://example.com/docs?q=1")
        );
        assert_eq!(engine.interpret_command("把音量调到 35").unwrap().volume, Some(35));
        assert!(engine.interpret_command("为什么我的音量总是自动变小？").is_none());
        assert!(engine.interpret_command("帮我写一段关于音量的代码").is_none());
        assert!(engine.interpret_command("open https://user:pass@example.com/").is_none());
        cleanup(&root);
    }

    #[test]
    fn allowlisted_apps_and_scripts_are_the_only_targets() {
        let config = json!({
            "version": 1,
            "automationEnabled": false,
            "apps": [
                {"id": "notepad", "label": "记事本", "path": "C:\\Windows\\System32\\notepad.exe"}
            ],
            "scripts": [
                {"id": "cleanup", "label": "清理临时文件", "path": "C:\\Tools\\cleanup.ps1", "args": []}
            ],
            "rules": []
        });
        let (root, engine) = temp_config(config);
        let app = engine.interpret_command("打开记事本").unwrap();
        assert_eq!(app.kind, "openApp");
        assert_eq!(app.app.as_deref(), Some("notepad"));
        let script = engine.interpret_command("运行脚本 cleanup").unwrap();
        assert_eq!(script.kind, "runScript");
        assert_eq!(script.script.as_deref(), Some("cleanup"));
        assert!(engine.interpret_command("打开未知程序").is_none());

        let bypass = ActionRequest {
            kind: "runScript".to_owned(),
            script: Some("unknown".to_owned()),
            ..ActionRequest::default()
        };
        assert!(engine.resolve(&bypass).is_err());
        let unknown_field = serde_json::from_value::<ActionRequest>(json!({
            "kind": "setVolume", "volume": 20, "command": "calc.exe"
        }));
        assert!(unknown_field.is_err(), "unknown request fields must be rejected");
        let url_credentials = ActionRequest {
            kind: "openUrl".to_owned(),
            url: Some("https://user:pass@example.com".to_owned()),
            ..ActionRequest::default()
        };
        assert!(engine.resolve(&url_credentials).is_err());
        cleanup(&root);
    }

    #[test]
    fn confirmation_decline_is_audited_and_accept_is_dry_run_safe() {
        let (root, engine) = temp_config(json!({
            "version": 1,
            "automationEnabled": false,
            "apps": [], "scripts": [], "rules": []
        }));
        let request = ActionRequest {
            kind: "setVolume".to_owned(),
            volume: Some(20),
            ..ActionRequest::default()
        };
        let prompts = std::sync::atomic::AtomicUsize::new(0);
        let declined = engine.run_with_confirmer(request.clone(), "assistant", &|prompt| {
            prompts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            assert!(prompt.summary.contains("20%"));
            false
        });
        assert_eq!(prompts.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(declined.cancelled && !declined.ok && declined.dry_run);
        assert_eq!(declined.message, "用户取消了动作，未做任何更改。");
        let audit = engine.api_payload()["audit"].clone();
        assert_eq!(audit.as_array().unwrap().len(), 1);
        assert_eq!(audit[0]["cancelled"], true);

        let accepted = engine.run_with_confirmer(request, "assistant", &|_| true);
        assert!(accepted.ok && !accepted.cancelled && accepted.dry_run);
        assert!(accepted.message.contains("演练模式"));
        assert_eq!(engine.api_payload()["audit"].as_array().unwrap().len(), 2);
        let audit_id = accepted.audit_id.clone();
        let audit_text = std::fs::read_to_string(root.join("actions-audit.log")).unwrap();
        assert!(audit_text.contains(&audit_id));
        cleanup(&root);
    }

    #[test]
    fn invalid_config_keeps_previous_good_configuration_and_reports_error() {
        let (root, engine) = temp_config(json!({
            "version": 1,
            "automationEnabled": false,
            "apps": [],
            "scripts": [],
            "rules": []
        }));
        std::fs::write(root.join("actions.json"), "{ definitely not json").unwrap();
        assert!(!engine.reload(true));
        let payload = engine.api_payload();
        assert!(payload["configError"].as_str().unwrap().contains("解析动作配置失败"));
        assert_eq!(engine.config().version, 1);
        cleanup(&root);
    }

    #[test]
    fn sustained_rule_fires_once_then_respects_cooldown_and_reset() {
        let (root, engine) = temp_config(json!({
            "version": 1,
            "automationEnabled": true,
            "apps": [],
            "scripts": [],
            "rules": [{
                "id": "cpu-high",
                "name": "CPU sustained high",
                "enabled": true,
                "when": {"type": "metric", "metric": "cpuLoad", "op": "gte", "value": 85, "forMs": 30000},
                "cooldownMs": 60000,
                "then": {"kind": "setMute", "muted": true}
            }]
        }));
        let high = json!({"data": {"metrics": {"cpuLoad": 95.0}, "processes": []}});
        let low = json!({"data": {"metrics": {"cpuLoad": 10.0}, "processes": []}});
        let t0 = Instant::now();
        assert!(engine.evaluate_at(&high, t0).is_empty(), "needs to stay above threshold");
        assert!(engine.evaluate_at(&high, t0 + Duration::from_millis(10_000)).is_empty());
        let fired = engine.evaluate_at(&high, t0 + Duration::from_millis(31_000));
        assert_eq!(fired.len(), 1);
        assert!(fired[0].ok && fired[0].dry_run);
        assert_eq!(fired[0].kind, "setMute");
        assert!(engine.evaluate_at(&high, t0 + Duration::from_millis(32_000)).is_empty(), "cooldown");
        assert!(engine.evaluate_at(&low, t0 + Duration::from_millis(33_000)).is_empty());
        assert!(engine.evaluate_at(&high, t0 + Duration::from_millis(34_000)).is_empty(), "sustained window restarts");
        assert!(engine.evaluate_at(&high, t0 + Duration::from_millis(64_000)).is_empty());
        let again = engine.evaluate_at(&high, t0 + Duration::from_millis(95_000));
        assert_eq!(again.len(), 1);
        assert_eq!(engine.api_payload()["audit"].as_array().unwrap().len(), 2);
        cleanup(&root);
    }

    #[test]
    fn process_running_rule_and_null_metric_are_handled() {
        let (root, engine) = temp_config(json!({
            "version": 1,
            "automationEnabled": true,
            "apps": [],
            "scripts": [],
            "rules": [{
                "id": "game-running",
                "enabled": true,
                "when": {"type": "processRunning", "name": "game.exe", "forMs": 0},
                "cooldownMs": 1000,
                "then": {"kind": "setMute", "muted": true}
            }]
        }));
        let running = json!({"data": {"metrics": {}, "processes": [{"name": "GAME.EXE"}]}});
        let fired = engine.evaluate_at(&running, Instant::now());
        assert_eq!(fired.len(), 1);
        let missing = json!({"data": {"metrics": {}, "processes": []}});
        assert!(engine.evaluate_at(&missing, Instant::now()).is_empty());
        cleanup(&root);
    }
}

//! AI provider registry, model listing and streaming chat adapters.
//!
//! This module is ported from `ai/providers.mjs`. It intentionally owns no
//! configuration files, credential storage or HTTP server routes; `ai_bridge.rs`
//! calls it.
//!
//! The Rust [`start_chat`] signature has no separate `systemPrompt` argument,
//! so `role == "system"` entries in `messages` are hoisted into the protocol's
//! system prompt (trimmed, joined with a blank line and clipped to 4,000
//! characters). Other non-`user`/`assistant` roles are ignored, leading
//! non-user turns are dropped and each content is trimmed and clipped to
//! 12,000 characters, mirroring the JavaScript message cleaner.
//!
//! Limits mirror the JavaScript module/bridge where they shape this data:
//! 200-character model IDs, 180-character display names, 5,000 models per
//! provider, context lengths capped at 100,000,000 and error text capped at
//! 320 characters. Only text deltas from streaming responses are emitted.
#![allow(dead_code)] // Consumed by ai_bridge.rs; kept clean while the bridge port is in progress.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::fmt;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, NaiveDateTime};
use futures_util::StreamExt;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Client, RequestBuilder, Response};
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use url::Url;

const MAX_MESSAGE_CHARS: usize = 12_000;
const MAX_SYSTEM_CHARS: usize = 4_000;
const MAX_MODEL_ID_CHARS: usize = 200;
const MAX_MODEL_NAME_CHARS: usize = 180;
const MAX_MODELS_PER_PROVIDER: usize = 5_000;
const MAX_LIST_PAGES: usize = 5;
const MAX_CONTEXT_LENGTH: f64 = 100_000_000.0;
const MAX_ERROR_BODY_BYTES: usize = 64 * 1024;
const MAX_ERROR_BODY_CHARS: usize = 2_400;
const MAX_ERROR_CHARS: usize = 320;
const CHAT_MAX_TOKENS: u32 = 2_048;
const GEMINI_TEMPERATURE: f64 = 0.7;
const STREAM_CHANNEL_CAPACITY: usize = 32;
const ANTHROPIC_VERSION: &str = "2023-06-01";

/* -------------------------------------------------------------------------- */
/* Registry                                                                    */
/* -------------------------------------------------------------------------- */

/// A provider registry entry, mirroring one object from `PROVIDER_DEFS` in
/// `ai/providers.mjs`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProviderDef {
    pub id: &'static str,
    pub name: &'static str,
    pub region: &'static str,
    pub protocol: &'static str,
    pub model_list_kind: &'static str,
    pub base_url: &'static str,
    pub env_keys: &'static [&'static str],
    pub env_base: &'static [&'static str],
    pub chat_path: &'static str,
    pub models_path: &'static str,
    pub editable_base_url: bool,
    pub docs_url: &'static str,
    pub note: &'static str,
    pub allow_no_key: bool,
    /// The raw `sttKind` registry value. Only DeepSeek currently sets it;
    /// callers that need the bridge's derived "openai" fallback compute that
    /// themselves (see `assistantSttKind` in `ai/bridge.mjs`).
    pub stt_kind: Option<&'static str>,
}

/// All 24 providers, in the same order as `PROVIDER_DEFS` in the JavaScript
/// module.
pub const PROVIDER_DEFS: &[ProviderDef] = &[
    ProviderDef {
        id: "openai",
        name: "OpenAI",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.openai.com/v1",
        env_keys: &["OPENAI_API_KEY"],
        env_base: &["OPENAI_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://platform.openai.com/docs/api-reference/models/list",
        note: "官方 OpenAI API；GPT / o 系列。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "anthropic",
        name: "Anthropic Claude",
        region: "Global",
        protocol: "anthropic",
        model_list_kind: "anthropic",
        base_url: "https://api.anthropic.com/v1",
        env_keys: &["ANTHROPIC_API_KEY"],
        env_base: &["ANTHROPIC_BASE_URL"],
        chat_path: "/messages",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://platform.claude.com/docs/en/api/models/list",
        note: "官方 Messages API；Claude 系列。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "google",
        name: "Google Gemini",
        region: "Global",
        protocol: "gemini",
        model_list_kind: "gemini",
        base_url: "https://generativelanguage.googleapis.com/v1beta",
        env_keys: &["GEMINI_API_KEY", "GOOGLE_API_KEY"],
        env_base: &["GEMINI_BASE_URL"],
        chat_path: "",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://ai.google.dev/api/models",
        note: "Google AI Studio / Gemini Developer API（generateContent）。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "xai",
        name: "xAI Grok",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.x.ai/v1",
        env_keys: &["XAI_API_KEY"],
        env_base: &["XAI_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.x.ai/docs/api-reference",
        note: "官方 xAI API；Grok 系列。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "cohere",
        name: "Cohere",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.cohere.ai/compatibility/v1",
        env_keys: &["COHERE_API_KEY"],
        env_base: &["COHERE_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.cohere.com/docs/compatibility-api",
        note: "Cohere Compatibility API（OpenAI 兼容）；Command / North 系列。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "cerebras",
        name: "Cerebras",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.cerebras.ai/v1",
        env_keys: &["CEREBRAS_API_KEY"],
        env_base: &["CEREBRAS_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://inference-docs.cerebras.ai/api-reference/models/list-models",
        note: "Cerebras Inference 高速推理；OpenAI 兼容。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "nvidia",
        name: "NVIDIA NIM",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://integrate.api.nvidia.com/v1",
        env_keys: &["NVIDIA_API_KEY", "NVIDIA_NIM_API_KEY"],
        env_base: &["NVIDIA_BASE_URL", "NVIDIA_NIM_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.nvidia.com/nim/large-language-models/latest/api-reference.html",
        note: "NVIDIA 托管 NIM API；OpenAI 兼容的 /v1/models 与对话接口。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "deepseek",
        name: "DeepSeek",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.deepseek.com/v1",
        env_keys: &["DEEPSEEK_API_KEY"],
        env_base: &["DEEPSEEK_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://api-docs.deepseek.com/",
        note: "官方 DeepSeek API；OpenAI 兼容对话，语音识别使用 /v1/tools/asr。",
        allow_no_key: false,
        stt_kind: Some("deepseek"),
    },
    ProviderDef {
        id: "mistral",
        name: "Mistral AI",
        region: "Europe",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.mistral.ai/v1",
        env_keys: &["MISTRAL_API_KEY"],
        env_base: &["MISTRAL_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.mistral.ai/api/",
        note: "官方 Mistral API；OpenAI 兼容端点。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "groq",
        name: "Groq",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.groq.com/openai/v1",
        env_keys: &["GROQ_API_KEY"],
        env_base: &["GROQ_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://console.groq.com/docs/models",
        note: "GroqCloud 高速推理；OpenAI 兼容。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "openrouter",
        name: "OpenRouter",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://openrouter.ai/api/v1",
        env_keys: &["OPENROUTER_API_KEY"],
        env_base: &["OPENROUTER_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://openrouter.ai/docs/api-reference/overview",
        note: "一个密钥路由多家模型（模型 ID 通常带厂商前缀）。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "together",
        name: "Together AI",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.together.xyz/v1",
        env_keys: &["TOGETHER_API_KEY"],
        env_base: &["TOGETHER_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.together.ai/docs/introduction",
        note: "Together 推理云；OpenAI 兼容。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "siliconflow",
        name: "SiliconFlow (Global)",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.siliconflow.com/v1",
        env_keys: &["SILICONFLOW_API_KEY"],
        env_base: &["SILICONFLOW_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.siliconflow.com/en/api-reference/models/get-model-list",
        note: "SiliconFlow 全球站；OpenAI 兼容，聚合开源模型。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "siliconflow-cn",
        name: "SiliconFlow (中国站)",
        region: "China",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.siliconflow.cn/v1",
        env_keys: &["SILICONFLOW_CN_API_KEY"],
        env_base: &["SILICONFLOW_CN_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.siliconflow.cn/cn/api-reference/models/get-model-list",
        note: "SiliconFlow 中国站；与全球站账号/密钥和端点不同。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "zhipu",
        name: "Zhipu BigModel / 智谱 (中国站)",
        region: "China",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        env_keys: &["ZHIPU_API_KEY", "ZHIPUAI_API_KEY"],
        env_base: &["ZHIPU_BASE_URL", "ZHIPUAI_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.bigmodel.cn/cn/guide/develop/http/introduction",
        note: "智谱 BigModel v4（GLM 系列）；OpenAI 兼容接口。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "zhipu-global",
        name: "Z.ai / Zhipu (Global)",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.z.ai/api/paas/v4",
        env_keys: &["ZAI_API_KEY"],
        env_base: &["ZAI_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://docs.z.ai/guides/develop/http/introduction",
        note: "智谱 Z.ai 全球站；OpenAI 兼容，端点与密钥区别于中国站。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "minimax",
        name: "MiniMax (Global)",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.minimax.io/v1",
        env_keys: &["MINIMAX_API_KEY"],
        env_base: &["MINIMAX_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://platform.minimax.io/docs/api-reference/models/openai/list-models",
        note: "MiniMax 全球站；OpenAI 兼容模型列表与对话接口。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "minimax-cn",
        name: "MiniMax (中国站)",
        region: "China",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.minimaxi.com/v1",
        env_keys: &["MINIMAX_CN_API_KEY"],
        env_base: &["MINIMAX_CN_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://platform.minimaxi.com/docs/api-reference/models/openai/list-models",
        note: "MiniMax 中国站；与全球站账号/密钥和端点不同。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "moonshot",
        name: "Moonshot Kimi (Global)",
        region: "Global",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.moonshot.ai/v1",
        env_keys: &["MOONSHOT_API_KEY"],
        env_base: &["MOONSHOT_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://platform.kimi.ai/docs/api/list-models",
        note: "Kimi 全球站 API；与中国站密钥不通用。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "moonshot-cn",
        name: "Moonshot Kimi (中国站)",
        region: "China",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "https://api.moonshot.cn/v1",
        env_keys: &["MOONSHOT_CN_API_KEY"],
        env_base: &["MOONSHOT_CN_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://platform.kimi.com/docs/api/list-models",
        note: "Kimi 中国站 API；与全球站密钥不通用。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "dashscope-cn",
        name: "Alibaba Qwen / Model Studio (中国)",
        region: "China",
        protocol: "openai",
        model_list_kind: "dashscope",
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        env_keys: &["DASHSCOPE_API_KEY"],
        env_base: &["DASHSCOPE_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://help.aliyun.com/en/model-studio/list-models",
        note: "阿里云百炼中国站；OpenAI 兼容。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "dashscope-intl",
        name: "Alibaba Qwen / Model Studio (Intl)",
        region: "Singapore",
        protocol: "openai",
        model_list_kind: "dashscope",
        base_url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        env_keys: &["DASHSCOPE_INTL_API_KEY", "DASHSCOPE_API_KEY"],
        env_base: &["DASHSCOPE_INTL_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "https://www.alibabacloud.com/help/en/model-studio/list-models",
        note: "阿里云百炼国际站（新加坡）；与北京站密钥不通用。",
        allow_no_key: false,
        stt_kind: None,
    },
    ProviderDef {
        id: "ollama",
        name: "Ollama (Local)",
        region: "Local",
        protocol: "ollama",
        model_list_kind: "ollama",
        base_url: "http://127.0.0.1:11434",
        env_keys: &[],
        env_base: &["OLLAMA_BASE_URL"],
        chat_path: "/api/chat",
        models_path: "/api/tags",
        editable_base_url: true,
        docs_url: "https://docs.ollama.com/api",
        note: "本机 Ollama 服务；不需要 API Key；列表自动读取 /api/tags。",
        allow_no_key: true,
        stt_kind: None,
    },
    ProviderDef {
        id: "custom",
        name: "Custom OpenAI-compatible",
        region: "Custom",
        protocol: "openai",
        model_list_kind: "openai",
        base_url: "",
        env_keys: &["CUSTOM_OPENAI_API_KEY"],
        env_base: &["CUSTOM_OPENAI_BASE_URL"],
        chat_path: "/chat/completions",
        models_path: "/models",
        editable_base_url: true,
        docs_url: "",
        note: "任何提供 OpenAI 兼容 /models 与 /chat/completions 的服务（网关、自托管等）。",
        allow_no_key: true,
        stt_kind: None,
    },
];

/// Look up a provider definition by its exact registry ID.
pub fn get_provider_def(id: &str) -> Option<&'static ProviderDef> {
    PROVIDER_DEFS.iter().find(|definition| definition.id == id)
}

/* -------------------------------------------------------------------------- */
/* Public data types                                                           */
/* -------------------------------------------------------------------------- */

/// One normalized model row returned by [`list_models`].
#[derive(Debug, Clone, PartialEq)]
pub struct ModelInfo {
    /// Cleaned model ID (trimmed, one leading `models/` removed, max 200 chars).
    pub id: String,
    /// Display name (max 180 chars); falls back to `id` when blank.
    pub name: String,
    /// Creation time in Unix milliseconds, matching the JavaScript `timeValue`.
    pub created: Option<f64>,
    /// One of `chat`, `embedding`, `audio`, `image`, `video`, `moderation`.
    pub kind: String,
    /// Context window in tokens, clamped to `1..=100_000_000` when known.
    pub context_length: Option<u64>,
}

/// One chat turn supplied to [`start_chat`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// Errors produced by the provider adapters.
///
/// `Http { status: 0, message }` represents an error reported by the provider
/// inside an already-started stream (the JavaScript `ProviderError` defaults
/// `status` to `0` in that case). Its [`fmt::Display`] output is just the
/// sanitized message; HTTP errors include the numeric status prefix.
#[derive(Debug, Clone)]
pub enum ProviderError {
    Http { status: u16, message: String },
    Network(String),
    Config(String),
    Parse(String),
}

impl fmt::Display for ProviderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Http { status, message } => {
                if *status == 0 {
                    if message.is_empty() {
                        formatter.write_str("未知错误")
                    } else {
                        formatter.write_str(message)
                    }
                } else if message.is_empty() {
                    write!(formatter, "HTTP {status}")
                } else {
                    write!(formatter, "{status} {message}")
                }
            }
            Self::Network(message) | Self::Config(message) | Self::Parse(message) => {
                formatter.write_str(message)
            }
        }
    }
}

impl std::error::Error for ProviderError {}

fn config_error(message: &str) -> ProviderError {
    ProviderError::Config(message.to_string())
}

/* -------------------------------------------------------------------------- */
/* URL and request helpers                                                     */
/* -------------------------------------------------------------------------- */

/// `normalizeBase` from the JavaScript module: trim, then strip trailing `/`.
fn normalize_base(value: &str) -> &str {
    value.trim().trim_end_matches('/')
}

/// `joinUrl`: base (trimmed, no trailing slash) plus a path without leading `/`.
fn join_url(base: &str, path: &str) -> String {
    format!("{}/{}", normalize_base(base), path.trim_start_matches('/'))
}

fn resolve_base(def: &ProviderDef, base_url: &str) -> Result<String, ProviderError> {
    let candidate = if base_url.is_empty() {
        def.base_url
    } else {
        base_url
    };
    let base = normalize_base(candidate);
    if base.is_empty() {
        return Err(config_error("尚未配置 Base URL"));
    }
    Ok(base.to_string())
}

/// Parse an HTTP(S) URL before reqwest sees it. Invalid config URLs surface as
/// [`ProviderError::Config`] (`Base URL 无效`), matching the bridge's cleanError.
fn parse_http_url(value: &str) -> Result<Url, ProviderError> {
    let parsed = Url::parse(value).map_err(|_| config_error("Base URL 无效"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(config_error("Base URL 无效"));
    }
    Ok(parsed)
}

/// Mirror `URLSearchParams.set` for a small fixed parameter list while keeping
/// unrelated query parameters that were already part of the base URL.
fn set_query_params(url: &mut Url, params: &[(&str, String)]) {
    let existing: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| !params.iter().any(|(name, _)| *name == key.as_ref()))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    url.set_query(None);
    let mut query = url.query_pairs_mut();
    for (key, value) in existing {
        query.append_pair(&key, &value);
    }
    for (key, value) in params {
        query.append_pair(key, value);
    }
}

/// `authHeaders` from JavaScript, applied to a `RequestBuilder`. `json_body`
/// adds the JSON content type used for chat requests; list requests only send
/// `accept: application/json`.
fn with_auth_headers(
    request: RequestBuilder,
    def: &ProviderDef,
    key: &str,
    json_body: bool,
) -> RequestBuilder {
    let mut request = request.header(ACCEPT, "application/json");
    if json_body {
        request = request.header(CONTENT_TYPE, "application/json");
    }
    if !key.is_empty() {
        match def.protocol {
            "anthropic" => {
                request = request
                    .header("x-api-key", key)
                    .header("anthropic-version", ANTHROPIC_VERSION);
            }
            "gemini" => {
                request = request.header("x-goog-api-key", key);
            }
            _ => {
                request = request.header(AUTHORIZATION, format!("Bearer {key}"));
            }
        }
    }
    request
}

fn map_transport_error(error: reqwest::Error, key: &str) -> ProviderError {
    if error.is_timeout() {
        return ProviderError::Network("请求超时".to_string());
    }
    let is_builder = error.is_builder();
    let detail = error.without_url().to_string();
    if is_builder {
        let message = mask_secret_text(&format!("请求无效: {detail}"), key);
        return ProviderError::Config(if message.is_empty() {
            "请求无效".to_string()
        } else {
            message
        });
    }
    let message = mask_secret_text(&format!("无法连接厂商 API: {detail}"), key);
    ProviderError::Network(if message.is_empty() {
        "无法连接厂商 API".to_string()
    } else {
        message
    })
}

/* -------------------------------------------------------------------------- */
/* Secret masking and HTTP error decoding                                      */
/* -------------------------------------------------------------------------- */

fn is_bearer_token_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '~' | '+' | '/' | '=' | '-')
}

/// Replace `Bearer <token>` (case-insensitive keyword, token of 8+ chars) with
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

/// Redact `\bsk-[A-Za-z0-9_-]{12,}\b` tokens. The trailing-boundary backtracking
/// of the JavaScript regex is reproduced so trailing hyphens stay untouched.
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

/// `maskSecretText`: remove the caller's key, bearer/sk tokens and control
/// characters, collapse whitespace, trim and cap at 320 characters.
fn mask_secret_text(text: &str, key: &str) -> String {
    let mut masked = if key.is_empty() {
        text.to_string()
    } else {
        text.replace(key, "[redacted]")
    };
    masked = redact_bearer_tokens(&masked);
    masked = redact_sk_tokens(&masked);
    let mut flattened = String::with_capacity(masked.len());
    for ch in masked.chars() {
        if matches!(ch, '\u{0000}'..='\u{001f}' | '\u{007f}') {
            flattened.push(' ');
        } else {
            flattened.push(ch);
        }
    }
    let collapsed = flattened.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .chars()
        .take(MAX_ERROR_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

fn pick_error_candidate(parsed: &Value) -> Option<&Value> {
    let object = parsed.as_object()?;
    if let Some(error) = object.get("error") {
        if let Some(error_object) = error.as_object() {
            if let Some(message) = error_object.get("message") {
                if !message.is_null() {
                    return Some(message);
                }
            }
        }
    }
    for key in ["message", "error", "detail"] {
        if let Some(candidate) = object.get(key) {
            if !candidate.is_null() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Build a sanitized HTTP error from a response body, mirroring
/// `errorFromResponse` (body clipped before JSON parsing, field precedence,
/// fallback to raw body, then secret masking and the `HTTP <status>` fallback).
fn http_error_from_body(status: u16, body: &str, key: &str) -> ProviderError {
    let clipped: String = body.chars().take(MAX_ERROR_BODY_CHARS).collect();
    let mut message = String::new();
    if let Ok(parsed) = serde_json::from_str::<Value>(&clipped) {
        if let Some(candidate) = pick_error_candidate(&parsed) {
            match candidate {
                Value::String(text) => message = text.clone(),
                Value::Object(_) | Value::Array(_) => {
                    if let Ok(serialized) = serde_json::to_string(candidate) {
                        message = serialized;
                    }
                }
                _ => {}
            }
        }
    }
    if message.is_empty() {
        message = clipped;
    }
    let clean = mask_secret_text(&message, key);
    let clean = if clean.is_empty() {
        format!("HTTP {status}")
    } else {
        clean
    };
    ProviderError::Http {
        status,
        message: clean,
    }
}

async fn read_error_body(response: Response) -> String {
    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while body.len() < MAX_ERROR_BODY_BYTES {
        match stream.next().await {
            Some(Ok(chunk)) => {
                let remaining = MAX_ERROR_BODY_BYTES - body.len();
                if chunk.len() > remaining {
                    body.extend_from_slice(&chunk[..remaining]);
                    break;
                }
                body.extend_from_slice(&chunk);
            }
            _ => break,
        }
    }
    let text = String::from_utf8_lossy(&body);
    text.chars().take(MAX_ERROR_BODY_CHARS).collect()
}

async fn error_from_response(response: Response, key: &str) -> ProviderError {
    let status = response.status().as_u16();
    let body = read_error_body(response).await;
    http_error_from_body(status, &body, key)
}

async fn read_json_response(response: Response, key: &str) -> Result<Value, ProviderError> {
    if !response.status().is_success() {
        return Err(error_from_response(response, key).await);
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| map_transport_error(error, key))?;
    let text = String::from_utf8_lossy(&bytes);
    if text.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    serde_json::from_str(&text)
        .map_err(|_| ProviderError::Parse("Provider returned invalid JSON".to_string()))
}

/* -------------------------------------------------------------------------- */
/* Model normalization                                                         */
/* -------------------------------------------------------------------------- */

fn js_round(value: f64) -> f64 {
    (value + 0.5).floor()
}

fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number
            .as_f64()
            .map(|number| number != 0.0 && !number.is_nan())
            .unwrap_or(false),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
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

fn take_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

/// `cleanModelId`: trim, strip one leading `models/`, cap at 200 characters.
fn clean_model_id(value: &str) -> String {
    let trimmed = value.trim();
    let without_prefix = trimmed.strip_prefix("models/").unwrap_or(trimmed);
    take_chars(without_prefix, MAX_MODEL_ID_CHARS)
}

fn clean_id_value(value: &Value) -> String {
    match value {
        Value::String(text) => clean_model_id(text),
        _ => String::new(),
    }
}

/// `classifyModel`: embedding, audio, image, video, moderation, then chat.
fn classify_model(id: &str) -> &'static str {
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

fn is_known_model_kind(kind: &str) -> bool {
    matches!(
        kind,
        "chat" | "embedding" | "audio" | "image" | "video" | "moderation"
    )
}

/// Provider-supplied kinds are kept only when they are one of the six kinds the
/// bridge cache accepts; anything else becomes `chat`, matching the effective
/// result of `normalizeModelRow` followed by `sanitizeCachedModels`.
fn model_kind(object: &Map<String, Value>, id: &str) -> String {
    match object.get("kind") {
        None | Some(Value::Null) => classify_model(id).to_string(),
        Some(Value::String(kind)) if is_known_model_kind(kind) => kind.clone(),
        Some(_) => "chat".to_string(),
    }
}

fn parse_date_ms(value: &str) -> Option<f64> {
    if let Ok(parsed) = DateTime::parse_from_rfc3339(value) {
        return Some(parsed.timestamp_millis() as f64);
    }
    if let Ok(parsed) = DateTime::parse_from_rfc2822(value) {
        return Some(parsed.timestamp_millis() as f64);
    }
    for format in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
    ] {
        if let Ok(parsed) = NaiveDateTime::parse_from_str(value, format) {
            return Some(parsed.and_utc().timestamp_millis() as f64);
        }
    }
    if let Ok(date) = NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        if let Some(parsed) = date.and_hms_opt(0, 0, 0) {
            return Some(parsed.and_utc().timestamp_millis() as f64);
        }
    }
    None
}

/// `timeValue`: numbers below 1e10 are treated as seconds and scaled to
/// milliseconds; ISO-like date strings and numeric strings are also accepted.
fn time_value(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => {
            let raw = number.as_f64()?;
            normalize_timestamp_ms(raw)
        }
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Some(parsed) = parse_date_ms(trimmed) {
                return Some(parsed);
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

fn normalize_timestamp_ms(value: f64) -> Option<f64> {
    if !value.is_finite() {
        return None;
    }
    let scaled = if value < 10_000_000_000.0 {
        value * 1000.0
    } else {
        value
    };
    let rounded = js_round(scaled);
    if rounded.is_finite() {
        Some(rounded)
    } else {
        None
    }
}

fn context_length_from_value(value: &Value) -> Option<u64> {
    let number = value.as_f64()?;
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    let rounded = js_round(number.min(MAX_CONTEXT_LENGTH));
    if rounded < 1.0 {
        return None;
    }
    Some(rounded as u64)
}

fn model_context_length(object: &Map<String, Value>) -> Option<u64> {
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
    context_length_from_value(raw)
}

fn display_name(value: Option<&Value>, id: &str) -> String {
    let raw = value.map(js_string).unwrap_or_default();
    let clipped = take_chars(raw.trim(), MAX_MODEL_NAME_CHARS);
    if clipped.is_empty() {
        id.to_string()
    } else {
        clipped
    }
}

fn normalize_standard_object(object: &Map<String, Value>) -> Option<ModelInfo> {
    let id_raw = first_non_null(object, &["id", "model", "name", "model_id"])?;
    let id = clean_id_value(id_raw);
    if id.is_empty() {
        return None;
    }
    let display = display_name(
        first_non_null(object, &["display_name", "displayName", "name", "title"]),
        &id,
    );
    let kind = model_kind(object, &id);
    Some(ModelInfo {
        id,
        name: display,
        created: first_non_null(
            object,
            &[
                "created",
                "created_at",
                "modified_at",
                "release_date",
                "releaseDate",
            ],
        )
        .and_then(time_value),
        kind,
        context_length: model_context_length(object),
    })
}

/// `normalizeModelRow(raw)` for an OpenAI-compatible / Anthropic / DashScope
/// row (a string or an object).
fn normalize_model_value(value: &Value) -> Option<ModelInfo> {
    match value {
        Value::String(text) => {
            let id = clean_model_id(text);
            if id.is_empty() {
                return None;
            }
            Some(ModelInfo {
                name: id.clone(),
                kind: classify_model(&id).to_string(),
                id,
                created: None,
                context_length: None,
            })
        }
        Value::Object(object) => normalize_standard_object(object),
        _ => None,
    }
}

/// The Gemini adapter replaces `id` with `row.name ?? row.id` before calling
/// `normalizeModelRow`. Note that when `displayName` is absent the JavaScript
/// cleaner falls back to the raw `name` (`models/...`), which is preserved here.
fn normalize_gemini_row(value: &Value) -> Option<ModelInfo> {
    let Value::Object(object) = value else {
        return None;
    };
    let id_raw = first_non_null(object, &["name", "id"])?;
    let id = clean_id_value(id_raw);
    if id.is_empty() {
        return None;
    }
    let display = display_name(
        first_non_null(object, &["display_name", "displayName", "name", "title"]),
        &id,
    );
    let kind = model_kind(object, &id);
    Some(ModelInfo {
        id,
        name: display,
        created: first_non_null(
            object,
            &[
                "created",
                "created_at",
                "modified_at",
                "release_date",
                "releaseDate",
            ],
        )
        .and_then(time_value),
        kind,
        context_length: model_context_length(object),
    })
}

/// The Ollama adapter builds `{id: model ?? name, displayName: name ?? model,
/// created_at: modified_at}`; in particular the original `created_at` is
/// overridden by `modified_at`.
fn normalize_ollama_row(value: &Value) -> Option<ModelInfo> {
    let Value::Object(object) = value else {
        return None;
    };
    let id_raw = first_non_null(object, &["model", "name"])?;
    let id = clean_id_value(id_raw);
    if id.is_empty() {
        return None;
    }
    let display = display_name(
        first_non_null(object, &["display_name", "name", "model", "title"]),
        &id,
    );
    let kind = model_kind(object, &id);
    Some(ModelInfo {
        id,
        name: display,
        created: first_non_null(
            object,
            &["created", "modified_at", "release_date", "releaseDate"],
        )
        .and_then(time_value),
        kind,
        context_length: model_context_length(object),
    })
}

/// Dedupe by cleaned ID (first row wins), sort newest-first with model IDs as
/// the tie-breaker, and cap at 5,000 rows like `sanitizeCachedModels`.
fn sort_and_normalize_models(models: Vec<ModelInfo>) -> Vec<ModelInfo> {
    let mut seen = HashSet::new();
    let mut unique = Vec::with_capacity(models.len());
    for model in models {
        if seen.insert(model.id.clone()) {
            unique.push(model);
        }
    }
    unique.sort_by(|left, right| match (left.created, right.created) {
        (Some(a), Some(b)) if a != b => b.partial_cmp(&a).unwrap_or(Ordering::Equal),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        _ => left.id.cmp(&right.id),
    });
    unique.truncate(MAX_MODELS_PER_PROVIDER);
    unique
}

/* -------------------------------------------------------------------------- */
/* Model listing                                                               */
/* -------------------------------------------------------------------------- */

async fn fetch_models_openai(
    client: &Client,
    def: &ProviderDef,
    base: &str,
    key: &str,
    timeout: Duration,
) -> Result<Vec<ModelInfo>, ProviderError> {
    let path = if def.models_path.is_empty() {
        "/models"
    } else {
        def.models_path
    };
    let url = parse_http_url(&join_url(base, path))?;
    let request = with_auth_headers(client.get(url).timeout(timeout), def, key, false);
    let response = request
        .send()
        .await
        .map_err(|error| map_transport_error(error, key))?;
    let payload = read_json_response(response, key).await?;
    let rows: &[Value] = if let Some(rows) = payload.as_array() {
        rows
    } else if let Some(rows) = payload.get("data").and_then(Value::as_array) {
        rows
    } else if let Some(rows) = payload.get("models").and_then(Value::as_array) {
        rows
    } else {
        &[]
    };
    let models = rows.iter().filter_map(normalize_model_value).collect();
    Ok(sort_and_normalize_models(models))
}

async fn fetch_models_anthropic(
    client: &Client,
    def: &ProviderDef,
    base: &str,
    key: &str,
    timeout: Duration,
) -> Result<Vec<ModelInfo>, ProviderError> {
    let base_url = join_url(
        base,
        if def.models_path.is_empty() {
            "/models"
        } else {
            def.models_path
        },
    );
    let mut models = Vec::new();
    let mut after = String::new();
    for _ in 0..MAX_LIST_PAGES {
        let mut url = parse_http_url(&base_url)?;
        let mut params = vec![("limit", "1000".to_string())];
        if !after.is_empty() {
            params.push(("after_id", after.clone()));
        }
        set_query_params(&mut url, &params);
        let request = with_auth_headers(client.get(url).timeout(timeout), def, key, false);
        let response = request
            .send()
            .await
            .map_err(|error| map_transport_error(error, key))?;
        let payload = read_json_response(response, key).await?;
        if let Some(rows) = payload.get("data").and_then(Value::as_array) {
            models.extend(rows.iter().filter_map(normalize_model_value));
        }
        let has_more = payload.get("has_more").map(js_truthy).unwrap_or(false);
        let last_id = payload.get("last_id").filter(|value| js_truthy(value));
        match (has_more, last_id) {
            (true, Some(last_id)) => after = js_string(last_id),
            _ => break,
        }
    }
    Ok(sort_and_normalize_models(models))
}

async fn fetch_models_gemini(
    client: &Client,
    def: &ProviderDef,
    base: &str,
    key: &str,
    timeout: Duration,
) -> Result<Vec<ModelInfo>, ProviderError> {
    let base_url = join_url(
        base,
        if def.models_path.is_empty() {
            "/models"
        } else {
            def.models_path
        },
    );
    let mut models = Vec::new();
    let mut page_token = String::new();
    for _ in 0..MAX_LIST_PAGES {
        let mut url = parse_http_url(&base_url)?;
        let mut params = vec![("pageSize", "1000".to_string())];
        if !page_token.is_empty() {
            params.push(("pageToken", page_token.clone()));
        }
        set_query_params(&mut url, &params);
        let request = with_auth_headers(client.get(url).timeout(timeout), def, key, false);
        let response = request
            .send()
            .await
            .map_err(|error| map_transport_error(error, key))?;
        let payload = read_json_response(response, key).await?;
        if let Some(rows) = payload.get("models").and_then(Value::as_array) {
            for row in rows {
                let supports_generate_content = row
                    .get("supportedGenerationMethods")
                    .and_then(Value::as_array)
                    .map(|methods| {
                        methods
                            .iter()
                            .any(|method| method.as_str() == Some("generateContent"))
                    })
                    .unwrap_or(true);
                if !supports_generate_content {
                    continue;
                }
                if let Some(model) = normalize_gemini_row(row) {
                    models.push(model);
                }
            }
        }
        let next_page_token = payload
            .get("nextPageToken")
            .filter(|value| js_truthy(value));
        match next_page_token {
            Some(token) => page_token = js_string(token),
            None => break,
        }
    }
    Ok(sort_and_normalize_models(models))
}

async fn fetch_models_dashscope(
    client: &Client,
    def: &ProviderDef,
    base: &str,
    key: &str,
    timeout: Duration,
) -> Result<Vec<ModelInfo>, ProviderError> {
    // `new URL('/api/v1/models', base)`: absolute path on the base origin.
    let mut url = parse_http_url(base)?;
    url.set_path("/api/v1/models");
    url.set_query(None);
    url.set_fragment(None);
    let request = with_auth_headers(client.get(url).timeout(timeout), def, key, false);
    let response = request
        .send()
        .await
        .map_err(|error| map_transport_error(error, key))?;
    let payload = read_json_response(response, key).await?;
    let rows_value = payload
        .get("output")
        .and_then(|output| output.get("models"))
        .filter(|value| !value.is_null())
        .or_else(|| payload.get("models").filter(|value| !value.is_null()))
        .or_else(|| payload.get("data").filter(|value| !value.is_null()));
    let rows: &[Value] = rows_value
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let models = rows.iter().filter_map(normalize_model_value).collect();
    Ok(sort_and_normalize_models(models))
}

async fn fetch_models_ollama(
    client: &Client,
    base: &str,
    timeout: Duration,
) -> Result<Vec<ModelInfo>, ProviderError> {
    let url = parse_http_url(&join_url(base, "/api/tags"))?;
    let request = client
        .get(url)
        .timeout(timeout)
        .header(ACCEPT, "application/json");
    let response = request
        .send()
        .await
        .map_err(|error| map_transport_error(error, ""))?;
    let payload = read_json_response(response, "").await?;
    let rows: &[Value] = payload
        .get("models")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let models = rows.iter().filter_map(normalize_ollama_row).collect();
    Ok(sort_and_normalize_models(models))
}

/// Ask a provider for its currently available models, returning normalized,
/// deduped, newest-first rows.
///
/// This performs no configuration or credential lookup: the caller supplies
/// the resolved base URL and key. A blank `base_url` falls back to the
/// provider's default; a blank key is rejected unless `def.allow_no_key`.
/// Network work is bounded by `timeout_secs` per request (including body read).
pub async fn list_models(
    client: &Client,
    def: &ProviderDef,
    base_url: &str,
    key: &str,
    timeout_secs: u64,
) -> Result<Vec<ModelInfo>, ProviderError> {
    let base = resolve_base(def, base_url)?;
    if key.is_empty() && !def.allow_no_key {
        return Err(config_error("尚未配置 API Key"));
    }
    let timeout = Duration::from_secs(timeout_secs);
    // The JavaScript dispatcher checks the Ollama protocol before list kinds.
    if def.protocol == "ollama" {
        return fetch_models_ollama(client, &base, timeout).await;
    }
    match def.model_list_kind {
        "anthropic" => fetch_models_anthropic(client, def, &base, key, timeout).await,
        "gemini" => fetch_models_gemini(client, def, &base, key, timeout).await,
        "dashscope" => fetch_models_dashscope(client, def, &base, key, timeout).await,
        _ => fetch_models_openai(client, def, &base, key, timeout).await,
    }
}

/* -------------------------------------------------------------------------- */
/* Streaming parsers                                                           */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamProtocol {
    OpenAi,
    Anthropic,
    Gemini,
    Ollama,
}

impl StreamProtocol {
    fn for_def(def: &ProviderDef) -> Self {
        match def.protocol {
            "anthropic" => Self::Anthropic,
            "gemini" => Self::Gemini,
            "ollama" => Self::Ollama,
            _ => Self::OpenAi,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum StreamEvent {
    Delta(String),
    Error(String),
}

/// Incremental line parser shared by all four wire protocols. Bytes are buffered
/// until a full `\n` line is available, so multi-byte UTF-8 characters split
/// across network chunks are decoded correctly. `finished` mirrors the early
/// returns of the JavaScript async generators (`[DONE]`, error events,
/// Ollama `done: true`).
struct StreamParser {
    protocol: StreamProtocol,
    buffer: Vec<u8>,
    finished: bool,
}

impl StreamParser {
    fn new(protocol: StreamProtocol) -> Self {
        Self {
            protocol,
            buffer: Vec::new(),
            finished: false,
        }
    }

    fn is_finished(&self) -> bool {
        self.finished
    }

    fn feed(&mut self, chunk: &[u8]) -> Vec<StreamEvent> {
        let mut events = Vec::new();
        if self.finished {
            return events;
        }
        self.buffer.extend_from_slice(chunk);
        while let Some(newline) = self.buffer.iter().position(|byte| *byte == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=newline).collect();
            line.pop();
            self.process_line(&line, &mut events);
            if self.finished {
                break;
            }
        }
        events
    }

    /// End of response. Only the OpenAI adapter flushes one final event that
    /// was not newline-terminated; the other adapters ignore trailing bytes,
    /// exactly like the JavaScript readers.
    fn finish(&mut self) -> Vec<StreamEvent> {
        let mut events = Vec::new();
        if self.finished {
            return events;
        }
        self.finished = true;
        if self.protocol != StreamProtocol::OpenAi {
            return events;
        }
        let trailing = std::mem::take(&mut self.buffer);
        let text = String::from_utf8_lossy(&trailing);
        let Some(data) = text.strip_prefix("data:") else {
            return events;
        };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            return events;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return events;
        };
        if let Some(content) = parsed
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.get("delta"))
            .and_then(|delta| delta.get("content"))
            .and_then(Value::as_str)
        {
            if !content.is_empty() {
                events.push(StreamEvent::Delta(content.to_string()));
            }
        }
        events
    }

    fn process_line(&mut self, line: &[u8], events: &mut Vec<StreamEvent>) {
        match self.protocol {
            StreamProtocol::OpenAi | StreamProtocol::Anthropic | StreamProtocol::Gemini => {
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                let text = String::from_utf8_lossy(line);
                let Some(data) = text.strip_prefix("data:") else {
                    return;
                };
                let data = data.trim();
                if data.is_empty() {
                    return;
                }
                match self.protocol {
                    StreamProtocol::OpenAi => self.process_openai_data(data, events),
                    StreamProtocol::Anthropic => self.process_anthropic_data(data, events),
                    StreamProtocol::Gemini => self.process_gemini_data(data, events),
                    StreamProtocol::Ollama => {}
                }
            }
            StreamProtocol::Ollama => {
                let text = String::from_utf8_lossy(line);
                let raw = text.trim();
                if raw.is_empty() {
                    return;
                }
                self.process_ollama_line(raw, events);
            }
        }
    }

    fn process_openai_data(&mut self, data: &str, events: &mut Vec<StreamEvent>) {
        if data == "[DONE]" {
            self.finished = true;
            return;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return;
        };
        if let Some(error) = parsed.get("error").filter(|value| js_truthy(value)) {
            let candidate = match error {
                Value::Object(object) => object
                    .get("message")
                    .filter(|value| !value.is_null())
                    .unwrap_or(error),
                _ => error,
            };
            let message = match candidate {
                Value::String(text) => text.clone(),
                other => serde_json::to_string(other).unwrap_or_default(),
            };
            events.push(StreamEvent::Error(message));
            self.finished = true;
            return;
        }
        let choice = parsed
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|choices| choices.first());
        let content = choice.and_then(|choice| {
            if let Some(content) = choice
                .get("delta")
                .and_then(|delta| delta.get("content"))
                .filter(|value| !value.is_null())
            {
                return Some(content);
            }
            if let Some(content) = choice
                .get("message")
                .and_then(|message| message.get("content"))
                .filter(|value| !value.is_null())
            {
                return Some(content);
            }
            choice.get("text").filter(|value| !value.is_null())
        });
        match content {
            Some(Value::String(text)) => {
                if !text.is_empty() {
                    events.push(StreamEvent::Delta(text.clone()));
                }
            }
            Some(Value::Array(parts)) => {
                for part in parts {
                    match part {
                        Value::String(text) => events.push(StreamEvent::Delta(text.clone())),
                        Value::Object(object) => {
                            if let Some(Value::String(text)) = object.get("text") {
                                events.push(StreamEvent::Delta(text.clone()));
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    fn process_anthropic_data(&mut self, data: &str, events: &mut Vec<StreamEvent>) {
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return;
        };
        if parsed.get("type").and_then(Value::as_str) == Some("error") {
            events.push(StreamEvent::Error(anthropic_error_text(&parsed)));
            self.finished = true;
            return;
        }
        if parsed.get("type").and_then(Value::as_str) == Some("content_block_delta")
            && parsed
                .get("delta")
                .and_then(|delta| delta.get("type"))
                .and_then(Value::as_str)
                == Some("text_delta")
        {
            if let Some(Value::String(text)) =
                parsed.get("delta").and_then(|delta| delta.get("text"))
            {
                events.push(StreamEvent::Delta(text.clone()));
            }
        }
    }

    fn process_gemini_data(&mut self, data: &str, events: &mut Vec<StreamEvent>) {
        let Ok(parsed) = serde_json::from_str::<Value>(data) else {
            return;
        };
        if let Some(error) = parsed.get("error").filter(|value| js_truthy(value)) {
            events.push(StreamEvent::Error(gemini_error_text(error)));
            self.finished = true;
            return;
        }
        if let Some(candidates) = parsed.get("candidates").and_then(Value::as_array) {
            for candidate in candidates {
                let Some(parts) = candidate
                    .get("content")
                    .and_then(|content| content.get("parts"))
                    .and_then(Value::as_array)
                else {
                    continue;
                };
                for part in parts {
                    // Gemini marks thought summaries with `"thought": true`; they
                    // are reasoning, not answer text, and must not reach the HUD.
                    if part.get("thought").map(js_truthy).unwrap_or(false) {
                        continue;
                    }
                    if let Some(Value::String(text)) = part.get("text") {
                        if !text.is_empty() {
                            events.push(StreamEvent::Delta(text.clone()));
                        }
                    }
                }
            }
        }
    }

    fn process_ollama_line(&mut self, raw: &str, events: &mut Vec<StreamEvent>) {
        let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
            return;
        };
        if let Some(error) = parsed.get("error").filter(|value| js_truthy(value)) {
            events.push(StreamEvent::Error(js_string(error)));
            self.finished = true;
            return;
        }
        if let Some(Value::String(text)) = parsed
            .get("message")
            .and_then(|message| message.get("content"))
        {
            if !text.is_empty() {
                events.push(StreamEvent::Delta(text.clone()));
            }
        }
        if parsed.get("done") == Some(&Value::Bool(true)) {
            self.finished = true;
        }
    }
}

fn anthropic_error_text(parsed: &Value) -> String {
    let Some(error) = parsed.get("error") else {
        return String::new();
    };
    let candidate = match error {
        Value::Object(object) => object
            .get("message")
            .filter(|value| !value.is_null())
            .unwrap_or(error),
        _ => error,
    };
    match candidate {
        Value::String(text) => text.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn gemini_error_text(error: &Value) -> String {
    if let Value::Object(object) = error {
        if let Some(message) = object.get("message").filter(|value| !value.is_null()) {
            return js_string(message);
        }
    }
    serde_json::to_string(error).unwrap_or_default()
}

/* -------------------------------------------------------------------------- */
/* Chat requests and streaming task                                            */
/* -------------------------------------------------------------------------- */

/// Per-turn preparation mirroring `cleanMessages(messages, systemPrompt)`.
/// System-role entries are hoisted into the system prompt because [`start_chat`]
/// has no separate system-prompt parameter; everything else follows the
/// JavaScript role filter, trim, 12,000-character clip and leading-non-user
/// removal. The system prompt is joined with a blank line and clipped to 4,000
/// characters.
fn clean_messages(messages: &[ChatMessage]) -> (Vec<ChatMessage>, String) {
    let mut cleaned = Vec::new();
    let mut system_parts: Vec<String> = Vec::new();
    for message in messages {
        let content = message.content.trim();
        if message.role == "system" {
            if !content.is_empty() {
                system_parts.push(take_chars(content, MAX_SYSTEM_CHARS));
            }
            continue;
        }
        if message.role != "user" && message.role != "assistant" {
            continue;
        }
        if content.is_empty() {
            continue;
        }
        cleaned.push(ChatMessage {
            role: message.role.clone(),
            content: take_chars(content, MAX_MESSAGE_CHARS),
        });
    }
    let first_user = cleaned
        .iter()
        .position(|message| message.role == "user")
        .unwrap_or(cleaned.len());
    let cleaned = cleaned.split_off(first_user);
    let system = take_chars(&system_parts.join("\n\n"), MAX_SYSTEM_CHARS);
    (cleaned, system)
}

fn messages_payload(messages: &[ChatMessage]) -> Vec<Value> {
    messages
        .iter()
        .map(|message| json!({ "role": message.role, "content": message.content }))
        .collect()
}

fn payload_messages(system: &str, messages: &[ChatMessage]) -> Vec<Value> {
    let mut out = Vec::with_capacity(messages.len() + usize::from(!system.is_empty()));
    if !system.is_empty() {
        out.push(json!({ "role": "system", "content": system }));
    }
    out.extend(messages_payload(messages));
    out
}

/// `encodeURIComponent` (used for the Gemini model path segment): ASCII
/// alphanumerics and `- _ . ! ~ * ' ( )` stay literal, every other UTF-8 byte
/// becomes uppercase `%XX`.
fn encode_uri_component(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric()
            || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')')
        {
            encoded.push(ch);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

async fn dispatch_events(
    tx: &mpsc::Sender<Result<String, ProviderError>>,
    events: Vec<StreamEvent>,
    key: &str,
) -> bool {
    for event in events {
        match event {
            StreamEvent::Delta(text) => {
                if tx.send(Ok(text)).await.is_err() {
                    return false;
                }
            }
            StreamEvent::Error(message) => {
                let sanitized = mask_secret_text(&message, key);
                let _ = tx
                    .send(Err(ProviderError::Http {
                        status: 0,
                        message: sanitized,
                    }))
                    .await;
                return false;
            }
        }
    }
    true
}

async fn pump_stream(
    response: Response,
    protocol: StreamProtocol,
    tx: mpsc::Sender<Result<String, ProviderError>>,
    key: String,
) {
    let mut parser = StreamParser::new(protocol);
    let mut stream = response.bytes_stream();
    loop {
        if parser.is_finished() {
            return;
        }
        tokio::select! {
            biased;
            // Dropping the receiver cancels the generator immediately, even if
            // the provider is idle between deltas.
            _ = tx.closed() => return,
            item = stream.next() => {
                match item {
                    Some(Ok(chunk)) => {
                        let events = parser.feed(&chunk);
                        if !dispatch_events(&tx, events, &key).await {
                            return;
                        }
                        if parser.is_finished() {
                            // Stop reading at [DONE]/error/done so the network
                            // body and connection are released right away.
                            return;
                        }
                    }
                    Some(Err(error)) => {
                        let error = map_transport_error(error, &key);
                        let _ = tx.send(Err(error)).await;
                        return;
                    }
                    None => {
                        let events = parser.finish();
                        let _ = dispatch_events(&tx, events, &key).await;
                        return;
                    }
                }
            }
        }
    }
}

/// A running streaming chat. `rx` yields text deltas only; a terminal error is
/// sent as one `Err` item and the task then stops. Dropping `rx` makes the task
/// cancel network work at its next wake-up, and `handle.abort()` cancels it
/// immediately.
pub struct ChatStream {
    pub rx: mpsc::Receiver<Result<String, ProviderError>>,
    pub handle: JoinHandle<()>,
}

/// Start a streaming chat completion and return a channel of text deltas.
///
/// Validation mirrors `streamChat`: base URL, model, key, then clean messages;
/// non-2xx responses are returned as [`ProviderError::Http`] before any stream
/// is created. Each protocol sends its own request shape (Anthropic top-level
/// `system`/`max_tokens: 2048`, Gemini `streamGenerateContent?alt=sse` with
/// mapped roles, Ollama NDJSON, and OpenAI-compatible SSE with the OpenRouter
/// attribution headers when applicable). `timeout_secs` is a total per-request
/// deadline covering headers and the streamed body, matching `AbortSignal.timeout`
/// in the JavaScript adapter.
pub async fn start_chat(
    client: &Client,
    def: &ProviderDef,
    base_url: &str,
    key: &str,
    model: &str,
    messages: &[ChatMessage],
    timeout_secs: u64,
) -> Result<ChatStream, ProviderError> {
    let base = resolve_base(def, base_url)?;
    if model.is_empty() {
        return Err(config_error("尚未选择模型"));
    }
    if key.is_empty() && !def.allow_no_key {
        return Err(config_error("尚未配置 API Key"));
    }
    let (clean, system) = clean_messages(messages);
    if clean.is_empty() {
        return Err(config_error("没有可发送的消息"));
    }
    let timeout = Duration::from_secs(timeout_secs);
    let protocol = StreamProtocol::for_def(def);

    let response = match protocol {
        StreamProtocol::Anthropic => {
            let path = if def.chat_path.is_empty() {
                "/messages"
            } else {
                def.chat_path
            };
            let url = parse_http_url(&join_url(&base, path))?;
            let mut body = Map::new();
            body.insert("model".to_string(), Value::String(model.to_string()));
            body.insert("max_tokens".to_string(), json!(CHAT_MAX_TOKENS));
            if !system.is_empty() {
                body.insert("system".to_string(), Value::String(system.clone()));
            }
            body.insert(
                "messages".to_string(),
                Value::Array(messages_payload(&clean)),
            );
            body.insert("stream".to_string(), Value::Bool(true));
            let request = with_auth_headers(client.post(url).timeout(timeout), def, key, true)
                .json(&Value::Object(body));
            request
                .send()
                .await
                .map_err(|error| map_transport_error(error, key))?
        }
        StreamProtocol::Gemini => {
            let model_id = encode_uri_component(&clean_model_id(model));
            let path = format!("/models/{model_id}:streamGenerateContent?alt=sse");
            let url = parse_http_url(&join_url(&base, &path))?;
            let contents: Vec<Value> = clean
                .iter()
                .map(|message| {
                    json!({
                        "role": if message.role == "assistant" { "model" } else { "user" },
                        "parts": [{ "text": message.content }]
                    })
                })
                .collect();
            let mut body = Map::new();
            body.insert("contents".to_string(), Value::Array(contents));
            if !system.is_empty() {
                body.insert(
                    "systemInstruction".to_string(),
                    json!({ "parts": [{ "text": system }] }),
                );
            }
            body.insert(
                "generationConfig".to_string(),
                json!({ "temperature": GEMINI_TEMPERATURE, "maxOutputTokens": CHAT_MAX_TOKENS }),
            );
            let request = with_auth_headers(client.post(url).timeout(timeout), def, key, true)
                .json(&Value::Object(body));
            request
                .send()
                .await
                .map_err(|error| map_transport_error(error, key))?
        }
        StreamProtocol::Ollama => {
            let path = if def.chat_path.is_empty() {
                "/api/chat"
            } else {
                def.chat_path
            };
            let url = parse_http_url(&join_url(&base, path))?;
            let body = json!({
                "model": model,
                "messages": payload_messages(&system, &clean),
                "stream": true
            });
            let request =
                with_auth_headers(client.post(url).timeout(timeout), def, key, true).json(&body);
            request
                .send()
                .await
                .map_err(|error| map_transport_error(error, key))?
        }
        StreamProtocol::OpenAi => {
            let path = if def.chat_path.is_empty() {
                "/chat/completions"
            } else {
                def.chat_path
            };
            let url = parse_http_url(&join_url(&base, path))?;
            let body = json!({
                "model": model,
                "messages": payload_messages(&system, &clean),
                "stream": true
            });
            let mut request =
                with_auth_headers(client.post(url).timeout(timeout), def, key, true).json(&body);
            if def.id == "openrouter" {
                request = request
                    .header("HTTP-Referer", "http://127.0.0.1")
                    .header("X-Title", "CLT ORBITAL AI Bridge");
            }
            request
                .send()
                .await
                .map_err(|error| map_transport_error(error, key))?
        }
    };

    if !response.status().is_success() {
        return Err(error_from_response(response, key).await);
    }
    // 204/205 have no body in fetch (res.body === null), which the JavaScript
    // adapter reports as an empty-stream error once iteration starts.
    let empty_body = matches!(response.status().as_u16(), 204 | 205);
    let (tx, rx) = mpsc::channel(STREAM_CHANNEL_CAPACITY);
    let key = key.to_string();
    let handle = tokio::spawn(async move {
        if empty_body {
            let _ = tx
                .send(Err(ProviderError::Http {
                    status: 0,
                    message: "Provider returned an empty stream".to_string(),
                }))
                .await;
            return;
        }
        pump_stream(response, protocol, tx, key).await;
    });
    Ok(ChatStream { rx, handle })
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                       */
/* -------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::mpsc as tokio_mpsc;
    use tokio::time::{sleep, timeout};

    const TEST_TIMEOUT_SECS: u64 = 5;

    /* ------------------------------ mock server ------------------------------ */

    #[derive(Debug, Clone)]
    struct MockRequest {
        method: String,
        target: String,
        headers: HashMap<String, String>,
        body: Vec<u8>,
    }

    impl MockRequest {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .get(&name.to_ascii_lowercase())
                .map(String::as_str)
        }

        fn path(&self) -> &str {
            self.target.split('?').next().unwrap_or("")
        }

        fn url(&self) -> Url {
            Url::parse(&format!("http://mock.local{}", self.target)).expect("valid request target")
        }

        fn json(&self) -> Value {
            serde_json::from_slice(&self.body).expect("request body should be JSON")
        }
    }

    type MockFuture = Pin<Box<dyn Future<Output = ()> + Send>>;
    type MockHandler = Arc<dyn Fn(MockRequest, TcpStream) -> MockFuture + Send + Sync>;

    /// A tiny HTTP/1.1 loopback server. The handler receives one parsed request
    /// and the raw socket, so tests can write split SSE/NDJSON chunks, stall on
    /// purpose, or wait for the client to disconnect.
    struct MockServer {
        base: String,
        accept_task: JoinHandle<()>,
        connections: Arc<Mutex<Vec<JoinHandle<()>>>>,
    }

    impl MockServer {
        async fn start<F>(handler: F) -> Self
        where
            F: Fn(MockRequest, TcpStream) -> MockFuture + Send + Sync + 'static,
        {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind loopback listener");
            let address = listener.local_addr().expect("listener address");
            let handler: MockHandler = Arc::new(handler);
            let connections: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));
            let loop_connections = Arc::clone(&connections);
            let accept_task = tokio::spawn(async move {
                loop {
                    let Ok((mut stream, _)) = listener.accept().await else {
                        break;
                    };
                    let handler = Arc::clone(&handler);
                    let connections = Arc::clone(&loop_connections);
                    let task = tokio::spawn(async move {
                        if let Some(request) = read_request(&mut stream).await {
                            handler(request, stream).await;
                        }
                    });
                    connections.lock().expect("connection list").push(task);
                }
            });
            Self {
                base: format!("http://{address}"),
                accept_task,
                connections,
            }
        }
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            self.accept_task.abort();
            if let Ok(mut tasks) = self.connections.lock() {
                for task in tasks.drain(..) {
                    task.abort();
                }
            }
        }
    }

    async fn read_request(stream: &mut TcpStream) -> Option<MockRequest> {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end;
        loop {
            let read = stream.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                header_end = position;
                break;
            }
            if buffer.len() > 64 * 1024 {
                return None;
            }
        }
        let head = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
        let mut lines = head.split("\r\n");
        let mut request_line = lines.next()?.split_whitespace();
        let method = request_line.next()?.to_string();
        let target = request_line.next()?.to_string();
        let mut headers = HashMap::new();
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
            }
        }
        let content_length = headers
            .get("content-length")
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(0);
        let mut body = buffer[header_end + 4..].to_vec();
        while body.len() < content_length {
            let read = stream.read(&mut chunk).await.ok()?;
            if read == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..read]);
        }
        body.truncate(content_length);
        Some(MockRequest {
            method,
            target,
            headers,
            body,
        })
    }

    fn test_client() -> Client {
        Client::builder()
            .no_proxy()
            .build()
            .expect("build test client")
    }

    fn stream_head(content_type: &str) -> String {
        format!("HTTP/1.1 200 OK\r\ncontent-type: {content_type}\r\nconnection: close\r\n\r\n")
    }

    async fn write_json(stream: &mut TcpStream, status: u16, body: &Value) {
        let payload = serde_json::to_vec(body).expect("serialize JSON response");
        let head = format!(
            "HTTP/1.1 {status} ERR\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
            payload.len()
        );
        stream.write_all(head.as_bytes()).await.expect("write head");
        stream.write_all(&payload).await.expect("write body");
        stream.flush().await.expect("flush");
    }

    async fn write_raw(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) {
        let head = format!(
            "HTTP/1.1 {status} ERR\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(head.as_bytes()).await.expect("write head");
        stream.write_all(body).await.expect("write body");
        stream.flush().await.expect("flush");
    }

    async fn write_stream_chunk(stream: &mut TcpStream, chunk: &[u8]) {
        stream.write_all(chunk).await.expect("write stream chunk");
        stream.flush().await.expect("flush stream chunk");
    }

    async fn collect(mut stream: ChatStream) -> Vec<Result<String, ProviderError>> {
        let mut items = Vec::new();
        while let Some(item) = stream.rx.recv().await {
            items.push(item);
        }
        stream.handle.await.expect("stream task should finish");
        items
    }

    fn joined(items: &[Result<String, ProviderError>]) -> String {
        let mut text = String::new();
        for item in items {
            match item {
                Ok(delta) => text.push_str(delta),
                Err(error) => panic!("unexpected stream error: {error}"),
            }
        }
        text
    }

    fn ok_deltas(items: Vec<Result<String, ProviderError>>) -> Vec<String> {
        items
            .into_iter()
            .map(|item| item.expect("expected a text delta"))
            .collect()
    }

    fn expect_http(error: ProviderError) -> (u16, String) {
        match error {
            ProviderError::Http { status, message } => (status, message),
            other => panic!("expected ProviderError::Http, got {other:?}"),
        }
    }

    fn expect_config(error: ProviderError) -> String {
        match error {
            ProviderError::Config(message) => message,
            other => panic!("expected ProviderError::Config, got {other:?}"),
        }
    }

    /* ------------------------------- registry -------------------------------- */

    #[test]
    fn registry_preserves_all_24_providers() {
        assert_eq!(PROVIDER_DEFS.len(), 24);
        let ids: Vec<&str> = PROVIDER_DEFS
            .iter()
            .map(|definition| definition.id)
            .collect();
        let unique: HashSet<&str> = ids.iter().copied().collect();
        assert_eq!(unique.len(), 24);
        assert_eq!(
            ids,
            vec![
                "openai",
                "anthropic",
                "google",
                "xai",
                "cohere",
                "cerebras",
                "nvidia",
                "deepseek",
                "mistral",
                "groq",
                "openrouter",
                "together",
                "siliconflow",
                "siliconflow-cn",
                "zhipu",
                "zhipu-global",
                "minimax",
                "minimax-cn",
                "moonshot",
                "moonshot-cn",
                "dashscope-cn",
                "dashscope-intl",
                "ollama",
                "custom",
            ]
        );
        let protocols = ["openai", "anthropic", "gemini", "ollama"];
        let list_kinds = ["openai", "anthropic", "gemini", "dashscope", "ollama"];
        for definition in PROVIDER_DEFS {
            assert!(!definition.id.is_empty());
            assert!(!definition.name.is_empty());
            assert!(!definition.region.is_empty());
            assert!(
                protocols.contains(&definition.protocol),
                "{} protocol",
                definition.id
            );
            assert!(
                list_kinds.contains(&definition.model_list_kind),
                "{} model_list_kind",
                definition.id
            );
            assert!(definition.editable_base_url);
            assert!(!definition.models_path.is_empty());
            assert!(!definition.env_keys.iter().any(|name| name.is_empty()));
            assert!(!definition.env_base.iter().any(|name| name.is_empty()));
            if definition.protocol == "gemini" {
                assert!(definition.chat_path.is_empty());
            } else {
                assert!(!definition.chat_path.is_empty());
            }
            if !matches!(definition.id, "ollama" | "custom") {
                assert!(definition.base_url.starts_with("https://"));
            }
            if definition.id != "custom" {
                assert!(definition.docs_url.starts_with("https://"));
            }
            if matches!(definition.id, "ollama" | "custom") {
                assert!(definition.allow_no_key);
            } else {
                assert!(!definition.allow_no_key);
            }
            assert!(!definition.note.is_empty());
        }
        assert_eq!(
            get_provider_def("openai").map(|def| def.protocol),
            Some("openai")
        );
        assert_eq!(
            get_provider_def("anthropic").map(|def| def.protocol),
            Some("anthropic")
        );
        assert_eq!(
            get_provider_def("google").map(|def| def.protocol),
            Some("gemini")
        );
        assert!(get_provider_def("nope").is_none());
    }

    #[test]
    fn registry_preserves_ids_urls_env_names_and_capabilities() {
        #[allow(clippy::type_complexity)]
        let expected: [(&str, &str, &str, &str, &str, &[&str], &[&str], Option<&str>); 24] = [
            (
                "openai",
                "OpenAI",
                "https://api.openai.com/v1",
                "openai",
                "openai",
                &["OPENAI_API_KEY"],
                &["OPENAI_BASE_URL"],
                None,
            ),
            (
                "anthropic",
                "Anthropic Claude",
                "https://api.anthropic.com/v1",
                "anthropic",
                "anthropic",
                &["ANTHROPIC_API_KEY"],
                &["ANTHROPIC_BASE_URL"],
                None,
            ),
            (
                "google",
                "Google Gemini",
                "https://generativelanguage.googleapis.com/v1beta",
                "gemini",
                "gemini",
                &["GEMINI_API_KEY", "GOOGLE_API_KEY"],
                &["GEMINI_BASE_URL"],
                None,
            ),
            (
                "xai",
                "xAI Grok",
                "https://api.x.ai/v1",
                "openai",
                "openai",
                &["XAI_API_KEY"],
                &["XAI_BASE_URL"],
                None,
            ),
            (
                "cohere",
                "Cohere",
                "https://api.cohere.ai/compatibility/v1",
                "openai",
                "openai",
                &["COHERE_API_KEY"],
                &["COHERE_BASE_URL"],
                None,
            ),
            (
                "cerebras",
                "Cerebras",
                "https://api.cerebras.ai/v1",
                "openai",
                "openai",
                &["CEREBRAS_API_KEY"],
                &["CEREBRAS_BASE_URL"],
                None,
            ),
            (
                "nvidia",
                "NVIDIA NIM",
                "https://integrate.api.nvidia.com/v1",
                "openai",
                "openai",
                &["NVIDIA_API_KEY", "NVIDIA_NIM_API_KEY"],
                &["NVIDIA_BASE_URL", "NVIDIA_NIM_BASE_URL"],
                None,
            ),
            (
                "deepseek",
                "DeepSeek",
                "https://api.deepseek.com/v1",
                "openai",
                "openai",
                &["DEEPSEEK_API_KEY"],
                &["DEEPSEEK_BASE_URL"],
                Some("deepseek"),
            ),
            (
                "mistral",
                "Mistral AI",
                "https://api.mistral.ai/v1",
                "openai",
                "openai",
                &["MISTRAL_API_KEY"],
                &["MISTRAL_BASE_URL"],
                None,
            ),
            (
                "groq",
                "Groq",
                "https://api.groq.com/openai/v1",
                "openai",
                "openai",
                &["GROQ_API_KEY"],
                &["GROQ_BASE_URL"],
                None,
            ),
            (
                "openrouter",
                "OpenRouter",
                "https://openrouter.ai/api/v1",
                "openai",
                "openai",
                &["OPENROUTER_API_KEY"],
                &["OPENROUTER_BASE_URL"],
                None,
            ),
            (
                "together",
                "Together AI",
                "https://api.together.xyz/v1",
                "openai",
                "openai",
                &["TOGETHER_API_KEY"],
                &["TOGETHER_BASE_URL"],
                None,
            ),
            (
                "siliconflow",
                "SiliconFlow (Global)",
                "https://api.siliconflow.com/v1",
                "openai",
                "openai",
                &["SILICONFLOW_API_KEY"],
                &["SILICONFLOW_BASE_URL"],
                None,
            ),
            (
                "siliconflow-cn",
                "SiliconFlow (中国站)",
                "https://api.siliconflow.cn/v1",
                "openai",
                "openai",
                &["SILICONFLOW_CN_API_KEY"],
                &["SILICONFLOW_CN_BASE_URL"],
                None,
            ),
            (
                "zhipu",
                "Zhipu BigModel / 智谱 (中国站)",
                "https://open.bigmodel.cn/api/paas/v4",
                "openai",
                "openai",
                &["ZHIPU_API_KEY", "ZHIPUAI_API_KEY"],
                &["ZHIPU_BASE_URL", "ZHIPUAI_BASE_URL"],
                None,
            ),
            (
                "zhipu-global",
                "Z.ai / Zhipu (Global)",
                "https://api.z.ai/api/paas/v4",
                "openai",
                "openai",
                &["ZAI_API_KEY"],
                &["ZAI_BASE_URL"],
                None,
            ),
            (
                "minimax",
                "MiniMax (Global)",
                "https://api.minimax.io/v1",
                "openai",
                "openai",
                &["MINIMAX_API_KEY"],
                &["MINIMAX_BASE_URL"],
                None,
            ),
            (
                "minimax-cn",
                "MiniMax (中国站)",
                "https://api.minimaxi.com/v1",
                "openai",
                "openai",
                &["MINIMAX_CN_API_KEY"],
                &["MINIMAX_CN_BASE_URL"],
                None,
            ),
            (
                "moonshot",
                "Moonshot Kimi (Global)",
                "https://api.moonshot.ai/v1",
                "openai",
                "openai",
                &["MOONSHOT_API_KEY"],
                &["MOONSHOT_BASE_URL"],
                None,
            ),
            (
                "moonshot-cn",
                "Moonshot Kimi (中国站)",
                "https://api.moonshot.cn/v1",
                "openai",
                "openai",
                &["MOONSHOT_CN_API_KEY"],
                &["MOONSHOT_CN_BASE_URL"],
                None,
            ),
            (
                "dashscope-cn",
                "Alibaba Qwen / Model Studio (中国)",
                "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "openai",
                "dashscope",
                &["DASHSCOPE_API_KEY"],
                &["DASHSCOPE_BASE_URL"],
                None,
            ),
            (
                "dashscope-intl",
                "Alibaba Qwen / Model Studio (Intl)",
                "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
                "openai",
                "dashscope",
                &["DASHSCOPE_INTL_API_KEY", "DASHSCOPE_API_KEY"],
                &["DASHSCOPE_INTL_BASE_URL"],
                None,
            ),
            (
                "ollama",
                "Ollama (Local)",
                "http://127.0.0.1:11434",
                "ollama",
                "ollama",
                &[],
                &["OLLAMA_BASE_URL"],
                None,
            ),
            (
                "custom",
                "Custom OpenAI-compatible",
                "",
                "openai",
                "openai",
                &["CUSTOM_OPENAI_API_KEY"],
                &["CUSTOM_OPENAI_BASE_URL"],
                None,
            ),
        ];

        for (index, (id, name, base_url, protocol, list_kind, keys, bases, stt_kind)) in
            expected.iter().enumerate()
        {
            let definition = &PROVIDER_DEFS[index];
            assert_eq!(definition.id, *id);
            assert_eq!(definition.name, *name);
            assert_eq!(definition.base_url, *base_url);
            assert_eq!(definition.protocol, *protocol);
            assert_eq!(definition.model_list_kind, *list_kind);
            assert_eq!(definition.env_keys, *keys);
            assert_eq!(definition.env_base, *bases);
            assert_eq!(definition.stt_kind, *stt_kind);
            assert!(get_provider_def(id).is_some());
        }
        assert_eq!(
            get_provider_def("deepseek").unwrap().stt_kind,
            Some("deepseek")
        );
        assert_eq!(
            PROVIDER_DEFS
                .iter()
                .filter(|definition| definition.stt_kind.is_some())
                .count(),
            1
        );
        assert_eq!(
            get_provider_def("openai").unwrap().docs_url,
            "https://platform.openai.com/docs/api-reference/models/list"
        );
        assert_eq!(
            get_provider_def("deepseek").unwrap().chat_path,
            "/chat/completions"
        );
        assert_eq!(get_provider_def("ollama").unwrap().models_path, "/api/tags");
        assert_eq!(get_provider_def("custom").unwrap().docs_url, "");
        assert_eq!(get_provider_def("google").unwrap().chat_path, "");
    }

    /* -------------------------- normalization helpers ------------------------ */

    #[test]
    fn classifies_models_like_javascript() {
        let cases = [
            ("text-embedding-3-large", "embedding"),
            ("nomic-embed-text", "embedding"),
            ("bge-m3", "embedding"),
            ("BAAI/bge-reranker-v2-m3", "embedding"),
            ("e5-mistral", "embedding"),
            ("my_embed_model", "embedding"),
            ("embedding", "embedding"),
            ("embeddings", "chat"),
            ("myembed", "chat"),
            ("whisper-1", "audio"),
            ("gpt-4o-transcribe", "audio"),
            ("tts-1", "audio"),
            ("gpt-realtime", "audio"),
            ("gpt-image-1", "image"),
            ("dall-e-3", "image"),
            ("black-forest-labs/flux-1", "image"),
            ("imagen-4", "image"),
            ("sora-2", "video"),
            ("veo-3", "video"),
            ("seedance-1", "video"),
            ("text-moderation-latest", "moderation"),
            ("llama-guard-4", "moderation"),
            ("gpt-4o-mini", "chat"),
            ("llama3.2:latest", "chat"),
            ("MODEL-TTS", "audio"),
        ];
        for (id, expected) in cases {
            assert_eq!(classify_model(id), expected, "classification of {id}");
        }
    }

    #[test]
    fn normalizes_dedupes_and_sorts_models_like_javascript() {
        let rows = vec![
            json!({"id": "old", "created": 1700000000, "context_length": 8000}),
            json!({"id": "new", "created": 1700000300, "context_length": 128000}),
            json!("no-date"),
            json!({"id": "new", "created": 1799999999, "name": "duplicate ignored"}),
            json!({"id": "", "model": "empty-id-does-not-fall-through"}),
        ];
        let models: Vec<ModelInfo> = rows.iter().filter_map(normalize_model_value).collect();
        let sorted = sort_and_normalize_models(models);
        assert_eq!(
            sorted
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["new", "old", "no-date"]
        );
        assert_eq!(sorted[0].context_length, Some(128_000));
        assert_eq!(sorted[0].name, "new");
        assert_eq!(sorted[1].created, Some(1_700_000_000_000.0));
        assert_eq!(sorted[2].created, None);
    }

    #[test]
    fn timestamps_accept_seconds_milliseconds_iso_and_numeric_strings() {
        let seconds = normalize_model_value(&json!({"id": "a", "created": 1700000000})).unwrap();
        assert_eq!(seconds.created, Some(1_700_000_000_000.0));
        let millis =
            normalize_model_value(&json!({"id": "b", "created": 1_700_000_000_123_i64})).unwrap();
        assert_eq!(millis.created, Some(1_700_000_000_123.0));
        let iso = normalize_model_value(&json!({"id": "c", "created_at": "2026-01-02T00:00:00Z"}))
            .unwrap();
        assert_eq!(iso.created, Some(1_767_312_000_000.0));
        let numeric_string =
            normalize_model_value(&json!({"id": "d", "created": "1700000000"})).unwrap();
        assert_eq!(numeric_string.created, Some(1_700_000_000_000.0));
        let missing = normalize_model_value(&json!({"id": "e", "created": "not a date"})).unwrap();
        assert_eq!(missing.created, None);
        let zero = normalize_model_value(&json!({"id": "f", "created": 0})).unwrap();
        assert_eq!(zero.created, Some(0.0));
    }

    #[test]
    fn display_names_context_lengths_kinds_and_caps_follow_javascript() {
        let row = normalize_model_value(&json!({
            "id": "models/org/model-x",
            "display_name": "  Some Model  ",
            "contextWindow": 200_000_000,
            "kind": "image"
        }))
        .unwrap();
        assert_eq!(row.id, "org/model-x");
        assert_eq!(row.name, "Some Model");
        assert_eq!(row.kind, "image");
        assert_eq!(row.context_length, Some(100_000_000));

        let fallbacks = normalize_model_value(&json!({
            "id": "gpt-fallback",
            "display_name": "   ",
            "created": 1_700_000_000_000_i64,
            "inputTokenLimit": 1048576
        }))
        .unwrap();
        assert_eq!(fallbacks.name, "gpt-fallback");
        assert_eq!(fallbacks.kind, "chat");
        assert_eq!(fallbacks.context_length, Some(1_048_576));

        let invalid_kind = normalize_model_value(&json!({
            "id": "text-embedding-3-large",
            "kind": "banana"
        }))
        .unwrap();
        assert_eq!(invalid_kind.kind, "chat");
        let valid_override =
            normalize_model_value(&json!({"id": "plain", "kind": "video"})).unwrap();
        assert_eq!(valid_override.kind, "video");

        let long_id = "x".repeat(260);
        let clipped = normalize_model_value(&json!({"id": long_id})).unwrap();
        assert_eq!(clipped.id.chars().count(), 200);
        let long_name = "名".repeat(220);
        let clipped_name =
            normalize_model_value(&json!({"id": "named", "display_name": long_name})).unwrap();
        assert_eq!(clipped_name.name.chars().count(), 180);

        assert_eq!(clean_model_id("  models/org/model  "), "org/model");
        assert_eq!(clean_model_id("models/models/twice"), "models/twice");
        assert_eq!(clean_model_id("   "), "");
        let models: Vec<ModelInfo> = (0..5_005)
            .map(|index| ModelInfo {
                id: format!("model-{index:04}"),
                name: format!("model-{index:04}"),
                created: None,
                kind: "chat".to_string(),
                context_length: None,
            })
            .collect();
        let capped = sort_and_normalize_models(models);
        assert_eq!(capped.len(), 5_000);
        assert_eq!(capped[0].id, "model-0000");
    }

    #[test]
    fn encodes_gemini_model_ids_like_encode_uri_component() {
        assert_eq!(
            encode_uri_component("org/gemini test-_.!~*'()"),
            "org%2Fgemini%20test-_.!~*'()"
        );
        assert_eq!(encode_uri_component("模型"), "%E6%A8%A1%E5%9E%8B");
        assert_eq!(clean_model_id(" models/gemini-test "), "gemini-test");
    }

    #[test]
    fn masks_secret_material_like_javascript() {
        let key = "plain-secret-key";
        let input =
            format!("failed {key}\nBearer abcdefghijklmnop and sk-abcdefghijklmn plus sk-short");
        assert_eq!(
            mask_secret_text(&input, key),
            "failed [redacted] Bearer [redacted] and [redacted] plus sk-short"
        );
        assert_eq!(mask_secret_text("Bearer short", ""), "Bearer short");
        assert_eq!(mask_secret_text("a\t\n\r b\u{0007}c", ""), "a b c");
        assert_eq!(
            mask_secret_text("bearer token-12345678", ""),
            "Bearer [redacted]"
        );
        assert_eq!(mask_secret_text("sk-abcdefghijkl-", ""), "[redacted]-");
        assert_eq!(mask_secret_text("sk-short-", ""), "sk-short-");
        let long = "a".repeat(400);
        assert_eq!(mask_secret_text(&long, "").chars().count(), 320);
        assert_eq!(mask_secret_text("monkey123", "key123"), "mon[redacted]");
    }

    #[test]
    fn builds_http_errors_from_javascript_shapes() {
        let key = "sk-unit-secret-1234567890";
        let nested = http_error_from_body(
            401,
            &json!({"error": {"message": format!("bad key {key}"), "type": "auth"}}).to_string(),
            key,
        );
        let (status, message) = expect_http(nested);
        assert_eq!(status, 401);
        assert_eq!(message, "bad key [redacted]");
        assert_eq!(
            http_error_from_body(400, r#"{"message":"top level"}"#, "").to_string(),
            "400 top level"
        );
        assert_eq!(
            http_error_from_body(429, r#"{"detail":"slow down"}"#, "").to_string(),
            "429 slow down"
        );
        assert_eq!(
            http_error_from_body(400, r#"{"error":"bad thing"}"#, "").to_string(),
            "400 bad thing"
        );
        assert_eq!(
            http_error_from_body(
                400,
                r#"{"message":"top","error":{"message":"nested wins"}}"#,
                ""
            )
            .to_string(),
            "400 nested wins"
        );
        let object_error = http_error_from_body(400, r#"{"error":{"code":"x","type":"bad"}}"#, "");
        let (_, object_message) = expect_http(object_error);
        let parsed: Value = serde_json::from_str(&object_message).expect("JSON error message");
        assert_eq!(parsed["code"], "x");
        assert_eq!(parsed["type"], "bad");
        let number_error = http_error_from_body(400, r#"{"error":42}"#, "");
        assert_eq!(number_error.to_string(), r#"400 {"error":42}"#);

        let raw = format!("not json {}", "x".repeat(3_000));
        let (status, message) = expect_http(http_error_from_body(502, &raw, ""));
        assert_eq!(status, 502);
        assert_eq!(message.chars().count(), 320);
        assert!(message.starts_with("not json"));

        let empty = http_error_from_body(503, "", "");
        assert_eq!(expect_http(empty.clone()), (503, "HTTP 503".to_string()));
        assert_eq!(empty.to_string(), "503 HTTP 503");

        assert_eq!(
            ProviderError::Http {
                status: 0,
                message: "stream broke".to_string()
            }
            .to_string(),
            "stream broke"
        );
        assert_eq!(
            ProviderError::Network("offline".to_string()).to_string(),
            "offline"
        );
        assert_eq!(
            ProviderError::Config("bad base".to_string()).to_string(),
            "bad base"
        );
        assert_eq!(
            ProviderError::Parse("bad json".to_string()).to_string(),
            "bad json"
        );
    }

    #[test]
    fn cleans_messages_and_hoists_system_prompts() {
        let long_user = "u".repeat(12_050);
        let long_system = "s".repeat(4_050);
        let messages = vec![
            ChatMessage {
                role: "system".to_string(),
                content: format!("  {long_system}  "),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "leading assistant is dropped".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: long_user,
            },
            ChatMessage {
                role: "system".to_string(),
                content: "second system".to_string(),
            },
            ChatMessage {
                role: "tool".to_string(),
                content: "ignored role".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "  answer  ".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "   ".to_string(),
            },
            ChatMessage {
                role: "User".to_string(),
                content: "wrong case is dropped".to_string(),
            },
        ];
        let (cleaned, system) = clean_messages(&messages);
        assert_eq!(system, "s".repeat(4_000));
        assert_eq!(cleaned.len(), 2);
        assert_eq!(cleaned[0].role, "user");
        assert_eq!(cleaned[0].content.chars().count(), 12_000);
        assert_eq!(cleaned[1].role, "assistant");
        assert_eq!(cleaned[1].content, "answer");

        let short_messages = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "first".to_string(),
            },
            ChatMessage {
                role: "system".to_string(),
                content: "second".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "hi".to_string(),
            },
        ];
        let (_, joined_system) = clean_messages(&short_messages);
        assert_eq!(joined_system, "first\n\nsecond");

        let no_user = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "sys".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "only assistant".to_string(),
            },
        ];
        let (cleaned, system) = clean_messages(&no_user);
        assert!(cleaned.is_empty());
        assert_eq!(system, "sys");
    }

    /* ------------------------------ parser units ----------------------------- */

    #[test]
    fn parser_handles_split_utf8_and_crlf_boundaries() {
        let mut parser = StreamParser::new(StreamProtocol::OpenAi);
        let event = "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r\n\r\n";
        let bytes = event.as_bytes();
        let inside_character = event.find('你').unwrap() + 1;
        assert!(parser.feed(&bytes[..inside_character]).is_empty());
        assert!(
            parser
                .feed(&bytes[inside_character..inside_character + 1])
                .is_empty()
        );
        assert!(
            parser
                .feed(&bytes[inside_character + 1..inside_character + 4])
                .is_empty()
        );
        // Split right between \r and \n as well.
        let line_end = event.find("\r\n").unwrap();
        let first = parser.feed(&bytes[inside_character + 4..line_end + 1]);
        assert!(first.is_empty(), "\r alone must wait for \n");
        let events = parser.feed(&bytes[line_end + 1..]);
        assert_eq!(events, vec![StreamEvent::Delta("你好".to_string())]);

        let mut ollama = StreamParser::new(StreamProtocol::Ollama);
        let line = "{\"message\":{\"content\":\"本地\"},\"done\":false}\n";
        let bytes = line.as_bytes();
        let inside = line.find('本').unwrap() + 1;
        assert!(ollama.feed(&bytes[..inside]).is_empty());
        assert_eq!(
            ollama.feed(&bytes[inside..]),
            vec![StreamEvent::Delta("本地".to_string())]
        );
    }

    #[test]
    fn parsers_emit_errors_and_stop_for_all_protocols() {
        let mut openai = StreamParser::new(StreamProtocol::OpenAi);
        let events = openai.feed(
            concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n",
                "data: {\"error\":{\"message\":\"boom\"}}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n\n"
            )
            .as_bytes(),
        );
        assert_eq!(
            events,
            vec![
                StreamEvent::Delta("a".to_string()),
                StreamEvent::Error("boom".to_string())
            ]
        );
        assert!(openai.is_finished());

        let mut anthropic = StreamParser::new(StreamProtocol::Anthropic);
        let events = anthropic.feed(
            b"data: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"overloaded\"}}\n\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"never\"}}\n\n",
        );
        assert_eq!(events, vec![StreamEvent::Error("overloaded".to_string())]);
        assert!(anthropic.is_finished());

        let mut gemini = StreamParser::new(StreamProtocol::Gemini);
        let events = gemini.feed(
            b"data: {\"error\":{\"code\":429,\"message\":\"quota\"}}\n\ndata: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"never\"}]}}]}\n\n",
        );
        assert_eq!(events, vec![StreamEvent::Error("quota".to_string())]);
        assert!(gemini.is_finished());

        let mut ollama = StreamParser::new(StreamProtocol::Ollama);
        let events = ollama.feed(
            b"{\"error\":\"model not found\"}\n{\"message\":{\"content\":\"never\"},\"done\":true}\n",
        );
        assert_eq!(
            events,
            vec![StreamEvent::Error("model not found".to_string())]
        );
        assert!(ollama.is_finished());
    }

    #[test]
    fn parsers_ignore_reasoning_only_events_and_follow_finish_rules() {
        let mut openai = StreamParser::new(StreamProtocol::OpenAi);
        let events = openai.feed(
            concat!(
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":null,\"reasoning\":\"thinking\"}}]}\n\n",
                "data: {\"choices\":[]}\n\n",
                "data: not json\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"answer\"}}]}\n\n",
                "data: [DONE]\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"after done\"}}]}\n\n"
            )
            .as_bytes(),
        );
        assert_eq!(events, vec![StreamEvent::Delta("answer".to_string())]);
        assert!(openai.is_finished());
        assert!(
            openai
                .feed(b"data: {\"choices\":[{\"delta\":{\"content\":\"more\"}}]}\n\n")
                .is_empty()
        );

        // Trailing event without a newline is flushed only for OpenAI, and only
        // delta.content strings are extracted.
        let mut trailing = StreamParser::new(StreamProtocol::OpenAi);
        assert!(
            trailing
                .feed(b"data: {\"choices\":[{\"delta\":{\"content\":\"tail\"}}]}")
                .is_empty()
        );
        assert_eq!(
            trailing.finish(),
            vec![StreamEvent::Delta("tail".to_string())]
        );
        let mut trailing_done = StreamParser::new(StreamProtocol::OpenAi);
        trailing_done.feed(b"data: [DONE]");
        assert!(trailing_done.finish().is_empty());
        let mut trailing_bad = StreamParser::new(StreamProtocol::OpenAi);
        trailing_bad.feed(b"data: {\"choices\":[{\"delta\":");
        assert!(trailing_bad.finish().is_empty());
        let mut trailing_error = StreamParser::new(StreamProtocol::OpenAi);
        trailing_error.feed(b"data: {\"error\":{\"message\":\"ignored at eof\"}}");
        assert!(trailing_error.finish().is_empty());

        let mut anthropic = StreamParser::new(StreamProtocol::Anthropic);
        let events = anthropic.feed(
            concat!(
                "event: content_block_delta\n",
                "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"hidden\"}}\n\n",
                "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"shown\"}}\n\n",
                "data: {\"type\":\"message_stop\"}\n\n"
            )
            .as_bytes(),
        );
        assert_eq!(events, vec![StreamEvent::Delta("shown".to_string())]);
        anthropic.feed(b"data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"unterminated\"}}");
        assert!(anthropic.finish().is_empty());

        let mut gemini = StreamParser::new(StreamProtocol::Gemini);
        let events = gemini.feed(
            concat!(
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"hidden\"}]}}]}\n\n",
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"\"}]}}]}\n\n",
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"shown\"},{\"thought\":true,\"text\":\"skip\"}]}}]}\n\n",
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"A\"}]}},{\"content\":{\"parts\":[{\"text\":\"B\"}]}}]}\n\n"
            )
            .as_bytes(),
        );
        assert_eq!(
            events,
            vec![
                StreamEvent::Delta("shown".to_string()),
                StreamEvent::Delta("A".to_string()),
                StreamEvent::Delta("B".to_string())
            ]
        );

        let mut ollama = StreamParser::new(StreamProtocol::Ollama);
        let events = ollama.feed(
            concat!(
                "{\"message\":{\"thinking\":\"hidden\"},\"done\":false}\n",
                "{\"message\":{\"content\":\"shown\"},\"done\":false}\n",
                "{\"message\":{\"content\":\"last\"},\"done\":true}\n",
                "{\"message\":{\"content\":\"after done\"},\"done\":false}\n"
            )
            .as_bytes(),
        );
        assert_eq!(
            events,
            vec![
                StreamEvent::Delta("shown".to_string()),
                StreamEvent::Delta("last".to_string())
            ]
        );
        assert!(ollama.is_finished());
        let mut ollama_trailing = StreamParser::new(StreamProtocol::Ollama);
        ollama_trailing.feed(b"{\"message\":{\"content\":\"no newline\"},\"done\":false}");
        assert!(ollama_trailing.finish().is_empty());
    }

    /* ---------------------------- model list mocks --------------------------- */

    #[tokio::test]
    async fn lists_openai_compatible_models_with_auth_metadata_and_order() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_json(
                        &mut stream,
                        200,
                        &json!({
                            "object": "list",
                            "data": [
                                {"id": "gpt-old", "object": "model", "created": 1000},
                                {"id": "text-embedding-3-large", "object": "model", "created": 5000},
                                {"id": "gpt-new", "object": "model", "created": 3000, "context_length": 400000},
                                {"id": "gpt-old", "object": "model", "created": 9000}
                            ]
                        }),
                    )
                    .await;
                })
            }
        })
        .await;
        let client = test_client();
        let key = "sk-test-key-1234567890";
        let models = list_models(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1/", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("model list");
        assert_eq!(
            models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["text-embedding-3-large", "gpt-new", "gpt-old"]
        );
        assert_eq!(models[0].kind, "embedding");
        assert_eq!(models[1].kind, "chat");
        assert_eq!(models[1].context_length, Some(400_000));
        assert_eq!(models[2].created, Some(1_000_000.0));

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.method, "GET");
        assert_eq!(request.target, "/v1/models");
        assert_eq!(
            request.header("authorization"),
            Some(format!("Bearer {key}").as_str())
        );
        assert_eq!(request.header("accept"), Some("application/json"));
        assert_eq!(request.header("content-type"), None);
        assert_eq!(request.body.len(), 0);
    }

    #[tokio::test]
    async fn lists_openai_models_accepts_array_and_models_shapes_and_empty_body() {
        let server = MockServer::start(|request, mut stream| {
            Box::pin(async move {
                match request.path() {
                    "/array/v1/models" => {
                        write_json(
                            &mut stream,
                            200,
                            &json!([
                                {"id": "models/array-one", "created": 2000},
                                {"id": "array-two", "created": 1000}
                            ]),
                        )
                        .await;
                    }
                    "/models-key/v1/models" => {
                        write_json(
                            &mut stream,
                            200,
                            &json!({"models": [{"model": "via-models", "created": 3000}]}),
                        )
                        .await;
                    }
                    "/empty/v1/models" => {
                        write_raw(&mut stream, 200, "application/json", b" \n\t").await;
                    }
                    _ => write_raw(&mut stream, 404, "text/plain", b"unexpected").await,
                }
            })
        })
        .await;
        let client = test_client();
        let definition = get_provider_def("custom").unwrap();
        let array_models = list_models(
            &client,
            definition,
            &format!("{}/array/v1", server.base),
            "",
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("array payload");
        assert_eq!(
            array_models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["array-one", "array-two"]
        );
        let models_key = list_models(
            &client,
            definition,
            &format!("{}/models-key/v1", server.base),
            "",
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("models payload");
        assert_eq!(models_key.len(), 1);
        assert_eq!(models_key[0].id, "via-models");
        let empty = list_models(
            &client,
            definition,
            &format!("{}/empty/v1", server.base),
            "",
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("empty body is an empty catalogue");
        assert!(empty.is_empty());
    }

    #[tokio::test]
    async fn lists_anthropic_models_with_pagination_and_required_headers() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request.clone());
                Box::pin(async move {
                    let after = request
                        .url()
                        .query_pairs()
                        .find(|(key, _)| key == "after_id")
                        .map(|(_, value)| value.into_owned());
                    if after.is_none() {
                        write_json(
                            &mut stream,
                            200,
                            &json!({
                                "data": [
                                    {"id": "claude-new", "display_name": "Claude New", "created_at": "2026-01-02T00:00:00Z"},
                                    {"id": "claude-mid", "display_name": "Claude Mid", "created_at": "2025-09-01T00:00:00Z"}
                                ],
                                "has_more": true,
                                "last_id": "claude-mid"
                            }),
                        )
                        .await;
                    } else {
                        write_json(
                            &mut stream,
                            200,
                            &json!({
                                "data": [
                                    {"id": "claude-old", "display_name": "Claude Old", "created_at": "2025-01-01T00:00:00Z"}
                                ],
                                "has_more": false,
                                "last_id": "claude-old"
                            }),
                        )
                        .await;
                    }
                })
            }
        })
        .await;
        let client = test_client();
        let key = "anthropic-test-key";
        let models = list_models(
            &client,
            get_provider_def("anthropic").unwrap(),
            &format!("{}/v1", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("anthropic list");
        assert_eq!(
            models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["claude-new", "claude-mid", "claude-old"]
        );
        assert_eq!(models[0].name, "Claude New");
        assert_eq!(models[2].created, Some(1_735_689_600_000.0));

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].target, "/v1/models?limit=1000");
        assert_eq!(
            requests[1].target,
            "/v1/models?limit=1000&after_id=claude-mid"
        );
        for request in requests.iter() {
            assert_eq!(request.method, "GET");
            assert_eq!(request.header("x-api-key"), Some(key));
            assert_eq!(request.header("anthropic-version"), Some("2023-06-01"));
            assert_eq!(request.header("authorization"), None);
            assert_eq!(request.header("accept"), Some("application/json"));
        }
    }

    #[tokio::test]
    async fn lists_gemini_models_with_generate_content_filter_and_page_token() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request.clone());
                Box::pin(async move {
                    let page_token = request
                        .url()
                        .query_pairs()
                        .find(|(key, _)| key == "pageToken")
                        .map(|(_, value)| value.into_owned());
                    if page_token.is_none() {
                        write_json(
                            &mut stream,
                            200,
                            &json!({
                                "models": [
                                    {"name": "models/gemini-chat", "displayName": "Gemini Chat", "supportedGenerationMethods": ["generateContent", "countTokens"], "inputTokenLimit": 1048576},
                                    {"name": "models/gemini-embed", "displayName": "Gemini Embed", "supportedGenerationMethods": ["embedContent"]}
                                ],
                                "nextPageToken": "next-page"
                            }),
                        )
                        .await;
                    } else {
                        write_json(
                            &mut stream,
                            200,
                            &json!({
                                "models": [
                                    {"name": "models/gemini-image", "displayName": "Gemini Image", "supportedGenerationMethods": ["predict"]},
                                    {"name": "models/gemini-live", "displayName": "Gemini Live", "supportedGenerationMethods": ["generateContent"]},
                                    {"name": "models/gemini-unlisted-methods"}
                                ]
                            }),
                        )
                        .await;
                    }
                })
            }
        })
        .await;
        let client = test_client();
        let key = "gemini-test-key";
        let models = list_models(
            &client,
            get_provider_def("google").unwrap(),
            &format!("{}/v1beta", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("gemini list");
        assert_eq!(
            models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["gemini-chat", "gemini-live", "gemini-unlisted-methods"]
        );
        assert_eq!(models[0].context_length, Some(1_048_576));
        assert_eq!(models[0].name, "Gemini Chat");
        // JavaScript falls back to the raw `name` when displayName is absent.
        assert_eq!(models[2].name, "models/gemini-unlisted-methods");

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].target, "/v1beta/models?pageSize=1000");
        assert_eq!(
            requests[1].target,
            "/v1beta/models?pageSize=1000&pageToken=next-page"
        );
        for request in requests.iter() {
            assert_eq!(request.method, "GET");
            assert_eq!(request.header("x-goog-api-key"), Some(key));
            assert_eq!(request.header("authorization"), None);
            assert_eq!(request.header("x-api-key"), None);
            assert_eq!(request.header("accept"), Some("application/json"));
        }
    }

    #[tokio::test]
    async fn lists_dashscope_models_from_account_level_origin_endpoint() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_json(
                        &mut stream,
                        200,
                        &json!({
                            "output": {
                                "models": [
                                    {"model": "qwen-max", "name": "qwen-max", "created": 2000, "context_length": 131072},
                                    {"model": "qwen-old", "name": "qwen-old", "created": 1000}
                                ]
                            }
                        }),
                    )
                    .await;
                })
            }
        })
        .await;
        let client = test_client();
        let key = "dashscope-test-key";
        let models = list_models(
            &client,
            get_provider_def("dashscope-cn").unwrap(),
            &format!("{}/compatible-mode/v1", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("dashscope list");
        assert_eq!(
            models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["qwen-max", "qwen-old"]
        );
        assert_eq!(models[0].context_length, Some(131_072));
        assert_eq!(models[0].created, Some(2_000_000.0));

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.target, "/api/v1/models");
        assert_eq!(
            request.header("authorization"),
            Some(format!("Bearer {key}").as_str())
        );
        assert_eq!(request.header("accept"), Some("application/json"));
    }

    #[tokio::test]
    async fn lists_ollama_models_from_tags_without_credentials() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_json(
                        &mut stream,
                        200,
                        &json!({
                            "models": [
                                {"name": "llama3.2:latest", "model": "llama3.2:latest", "modified_at": "2026-02-01T10:00:00Z", "size": 1234},
                                {"name": "qwen2.5:7b", "model": "qwen2.5:7b", "modified_at": "2025-12-01T10:00:00Z", "size": 4321}
                            ]
                        }),
                    )
                    .await;
                })
            }
        })
        .await;
        let client = test_client();
        let models = list_models(
            &client,
            get_provider_def("ollama").unwrap(),
            &server.base,
            "",
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("ollama list");
        assert_eq!(
            models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            vec!["llama3.2:latest", "qwen2.5:7b"]
        );
        assert_eq!(models[0].name, "llama3.2:latest");
        assert!(
            models[0].created.expect("created timestamp")
                > models[1].created.expect("created timestamp")
        );

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.target, "/api/tags");
        assert_eq!(request.header("authorization"), None);
        assert_eq!(request.header("accept"), Some("application/json"));
    }

    #[tokio::test]
    async fn list_http_errors_redact_keys_and_invalid_json_is_parse_error() {
        let key = "sk-super-secret-key-123456789";
        let server = MockServer::start(move |request, mut stream| {
            let key = key.to_string();
            Box::pin(async move {
                match request.path() {
                    "/redact/v1/models" => {
                        write_json(
                            &mut stream,
                            401,
                            &json!({
                                "error": {
                                    "message": format!("Incorrect API key provided: {key}. Bearer abcdefghijklmnop and sk-othersecret1234567890")
                                }
                            }),
                        )
                        .await;
                    }
                    "/plain/v1/models" => {
                        let body = format!("bad gateway\n\t{key}   Bearer abcdefghijklmnop   end");
                        write_raw(&mut stream, 502, "text/plain", body.as_bytes()).await;
                    }
                    "/invalid/v1/models" => {
                        write_raw(&mut stream, 200, "application/json", b"not json").await;
                    }
                    _ => write_raw(&mut stream, 404, "text/plain", b"unexpected").await,
                }
            })
        })
        .await;
        let client = test_client();
        let definition = get_provider_def("openai").unwrap();

        let error = list_models(
            &client,
            definition,
            &format!("{}/redact/v1", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect_err("401 must fail");
        let (status, message) = expect_http(error.clone());
        assert_eq!(status, 401);
        assert!(message.starts_with("Incorrect API key provided: [redacted]."));
        assert!(!message.contains(key));
        assert!(!message.contains("abcdefghijklmnop"));
        assert!(!message.contains("othersecret"));
        assert!(message.contains("[redacted]"));
        let display = error.to_string();
        assert!(display.starts_with("401 "));
        assert!(!display.contains(key));

        let error = list_models(
            &client,
            definition,
            &format!("{}/plain/v1", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect_err("502 must fail");
        let (status, message) = expect_http(error);
        assert_eq!(status, 502);
        assert_eq!(message, "bad gateway [redacted] Bearer [redacted] end");

        let error = list_models(
            &client,
            definition,
            &format!("{}/invalid/v1", server.base),
            key,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect_err("invalid JSON must fail");
        match error {
            ProviderError::Parse(message) => assert_eq!(message, "Provider returned invalid JSON"),
            other => panic!("expected Parse, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn rejects_missing_credentials_base_urls_and_messages_before_network() {
        let client = test_client();
        let openai = get_provider_def("openai").unwrap();
        let custom = get_provider_def("custom").unwrap();
        let unreachable = "http://127.0.0.1:1/v1";

        assert_eq!(
            expect_config(
                list_models(&client, openai, unreachable, "", TEST_TIMEOUT_SECS)
                    .await
                    .unwrap_err()
            ),
            "尚未配置 API Key"
        );
        assert_eq!(
            expect_config(
                list_models(&client, custom, "", "", TEST_TIMEOUT_SECS)
                    .await
                    .unwrap_err()
            ),
            "尚未配置 Base URL"
        );
        let dashscope = get_provider_def("dashscope-cn").unwrap();
        assert_eq!(
            expect_config(
                list_models(&client, dashscope, "not a url", "key", TEST_TIMEOUT_SECS)
                    .await
                    .unwrap_err()
            ),
            "Base URL 无效"
        );

        let user = vec![ChatMessage {
            role: "user".to_string(),
            content: "hello".to_string(),
        }];
        assert_eq!(
            expect_config(
                start_chat(&client, custom, "", "", "m", &user, TEST_TIMEOUT_SECS)
                    .await
                    .err()
                    .unwrap()
            ),
            "尚未配置 Base URL"
        );
        assert_eq!(
            expect_config(
                start_chat(
                    &client,
                    openai,
                    unreachable,
                    "key",
                    "",
                    &user,
                    TEST_TIMEOUT_SECS
                )
                .await
                .err()
                .unwrap()
            ),
            "尚未选择模型"
        );
        assert_eq!(
            expect_config(
                start_chat(
                    &client,
                    openai,
                    unreachable,
                    "",
                    "m",
                    &user,
                    TEST_TIMEOUT_SECS
                )
                .await
                .err()
                .unwrap()
            ),
            "尚未配置 API Key"
        );
        assert_eq!(
            expect_config(
                start_chat(
                    &client,
                    openai,
                    unreachable,
                    "key",
                    "m",
                    &[],
                    TEST_TIMEOUT_SECS
                )
                .await
                .err()
                .unwrap()
            ),
            "没有可发送的消息"
        );
        let only_assistant = vec![ChatMessage {
            role: "assistant".to_string(),
            content: "leading assistant".to_string(),
        }];
        assert_eq!(
            expect_config(
                start_chat(
                    &client,
                    openai,
                    unreachable,
                    "key",
                    "m",
                    &only_assistant,
                    TEST_TIMEOUT_SECS
                )
                .await
                .err()
                .unwrap()
            ),
            "没有可发送的消息"
        );
    }

    /* ----------------------------- chat streaming ---------------------------- */

    #[tokio::test]
    async fn streams_openai_compatible_sse_across_split_frames_and_utf8() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                    let first = "data: {\"choices\":[{\"delta\":{\"content\":\"你\"}}]}\n\n";
                    let inside_character = first.find('你').unwrap() + 1;
                    write_stream_chunk(&mut stream, &first.as_bytes()[..inside_character]).await;
                    sleep(Duration::from_millis(15)).await;
                    let mut second = first.as_bytes()[inside_character..].to_vec();
                    second.extend_from_slice(
                        concat!(
                            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking only\"}}]}\n\n",
                            "data: {\"choices\":[{\"delta\":{\"content\":[{\"type\":\"text\",\"text\":\"好\"},\"!\"]}}]}\n\n"
                        )
                        .as_bytes(),
                    );
                    write_stream_chunk(&mut stream, &second).await;
                    sleep(Duration::from_millis(15)).await;
                    write_stream_chunk(
                        &mut stream,
                        concat!(
                            "data: {\"choices\":[{\"message\":{\"content\":\"?\"}}]}\n\n",
                            "data: [DONE]\n\n",
                            "data: {\"choices\":[{\"delta\":{\"content\":\"after done\"}}]}\n\n"
                        )
                        .as_bytes(),
                    )
                    .await;
                })
            }
        })
        .await;
        let client = test_client();
        let key = "sk-stream-key-1234567890";
        let messages = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "  test system prompt  ".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "leading assistant dropped".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "你好".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "你好！".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "  再说一次  ".to_string(),
            },
            ChatMessage {
                role: "tool".to_string(),
                content: "ignored".to_string(),
            },
        ];
        let stream = start_chat(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1", server.base),
            key,
            "gpt-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start OpenAI stream");
        let items = collect(stream).await;
        assert_eq!(
            ok_deltas(items),
            vec![
                "你".to_string(),
                "好".to_string(),
                "!".to_string(),
                "?".to_string()
            ]
        );

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.method, "POST");
        assert_eq!(request.target, "/v1/chat/completions");
        assert_eq!(
            request.header("authorization"),
            Some(format!("Bearer {key}").as_str())
        );
        assert_eq!(request.header("accept"), Some("application/json"));
        assert_eq!(request.header("content-type"), Some("application/json"));
        assert_eq!(request.header("http-referer"), None);
        assert_eq!(request.header("x-title"), None);
        let body = request.json();
        assert_eq!(body["model"], "gpt-test");
        assert_eq!(body["stream"], true);
        assert_eq!(
            body["messages"],
            json!([
                {"role": "system", "content": "test system prompt"},
                {"role": "user", "content": "你好"},
                {"role": "assistant", "content": "你好！"},
                {"role": "user", "content": "再说一次"}
            ])
        );
        assert!(body.get("system").is_none());
        assert!(body.get("max_tokens").is_none());
    }

    #[tokio::test]
    async fn openai_trailing_event_at_eof_is_flushed_and_incomplete_json_is_ignored() {
        let server = MockServer::start(|request, mut stream| {
            Box::pin(async move {
                match request.path() {
                    "/v1/chat/completions" => {
                        write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                        // No trailing newline: the JavaScript OpenAI reader flushes
                        // this final delta at EOF.
                        write_stream_chunk(
                            &mut stream,
                            "data: {\"choices\":[{\"delta\":{\"content\":\"尾\"}}]}".as_bytes(),
                        )
                        .await;
                    }
                    "/broken/v1/chat/completions" => {
                        write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                        write_stream_chunk(
                            &mut stream,
                            b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\ndata: {\"choices\":[{\"delta\":",
                        )
                        .await;
                    }
                    _ => write_raw(&mut stream, 404, "text/plain", b"unexpected").await,
                }
            })
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];
        let stream = start_chat(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1", server.base),
            "key",
            "gpt-tail",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start trailing stream");
        assert_eq!(ok_deltas(collect(stream).await), vec!["尾".to_string()]);

        let stream = start_chat(
            &client,
            get_provider_def("custom").unwrap(),
            &format!("{}/broken/v1", server.base),
            "",
            "gpt-broken",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start broken trailing stream");
        assert_eq!(
            ok_deltas(collect(stream).await),
            vec!["partial".to_string()]
        );
    }

    #[tokio::test]
    async fn streams_anthropic_sse_with_thinking_ignored_and_split_frames() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                    write_stream_chunk(
                        &mut stream,
                        b"event: message_start\ndata: {\"type\":\"message_start\"}\n\n",
                    )
                    .await;
                    write_stream_chunk(
                        &mut stream,
                        b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"hidden\"}}\n\n",
                    )
                    .await;
                    sleep(Duration::from_millis(10)).await;
                    let first_frame = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude \"}}\n\n";
                    let frame_split = first_frame.find("text_delta").unwrap();
                    write_stream_chunk(&mut stream, &first_frame.as_bytes()[..frame_split]).await;
                    sleep(Duration::from_millis(10)).await;
                    write_stream_chunk(&mut stream, &first_frame.as_bytes()[frame_split..]).await;
                    let second_frame = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"回答\"}}\n\n";
                    let inside_character = second_frame.find('回').unwrap() + 1;
                    write_stream_chunk(&mut stream, &second_frame.as_bytes()[..inside_character]).await;
                    sleep(Duration::from_millis(15)).await;
                    write_stream_chunk(&mut stream, &second_frame.as_bytes()[inside_character..]).await;
                    write_stream_chunk(
                        &mut stream,
                        b"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
                    )
                    .await;
                })
            }
        })
        .await;
        let client = test_client();
        let key = "anthropic-stream-key";
        let messages = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "be brief".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "hello".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "previous".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "again".to_string(),
            },
        ];
        let stream = start_chat(
            &client,
            get_provider_def("anthropic").unwrap(),
            &format!("{}/v1", server.base),
            key,
            "claude-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start Anthropic stream");
        assert_eq!(
            ok_deltas(collect(stream).await),
            vec!["Claude ".to_string(), "回答".to_string()]
        );

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.target, "/v1/messages");
        assert_eq!(request.header("x-api-key"), Some(key));
        assert_eq!(request.header("anthropic-version"), Some("2023-06-01"));
        assert_eq!(request.header("authorization"), None);
        assert_eq!(request.header("content-type"), Some("application/json"));
        let body = request.json();
        assert_eq!(body["model"], "claude-test");
        assert_eq!(body["stream"], true);
        assert_eq!(body["max_tokens"], 2048);
        assert_eq!(body["system"], "be brief");
        assert_eq!(
            body["messages"],
            json!([
                {"role": "user", "content": "hello"},
                {"role": "assistant", "content": "previous"},
                {"role": "user", "content": "again"}
            ])
        );
    }

    #[tokio::test]
    async fn streams_gemini_sse_with_mapped_roles_and_encoded_model_path() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                    write_stream_chunk(
                        &mut stream,
                        b"data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini \"}]}}]}\n\n",
                    )
                    .await;
                    write_stream_chunk(
                        &mut stream,
                        concat!(
                            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"hidden reasoning\"}]}}]}\n\n",
                            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"\"}]}}]}\n\n"
                        )
                        .as_bytes(),
                    )
                    .await;
                    sleep(Duration::from_millis(10)).await;
                    let frame = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"回答\"}]},\"finishReason\":\"STOP\"}]}\n\n";
                    let inside_character = frame.find('回').unwrap() + 1;
                    write_stream_chunk(&mut stream, &frame.as_bytes()[..inside_character]).await;
                    sleep(Duration::from_millis(15)).await;
                    let mut rest = frame.as_bytes()[inside_character..].to_vec();
                    rest.extend_from_slice(
                        b"data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"A\"}]}},{\"content\":{\"parts\":[{\"text\":\"B\"}]}}]}\n\n",
                    );
                    write_stream_chunk(&mut stream, &rest).await;
                })
            }
        })
        .await;
        let client = test_client();
        let key = "gemini-stream-key";
        let messages = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "be brief".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "first".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "previous answer".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "second".to_string(),
            },
        ];
        let stream = start_chat(
            &client,
            get_provider_def("google").unwrap(),
            &format!("{}/v1beta", server.base),
            key,
            "models/org/gemini test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start Gemini stream");
        assert_eq!(
            ok_deltas(collect(stream).await),
            vec![
                "Gemini ".to_string(),
                "回答".to_string(),
                "A".to_string(),
                "B".to_string()
            ]
        );

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(
            request.target,
            "/v1beta/models/org%2Fgemini%20test:streamGenerateContent?alt=sse"
        );
        assert_eq!(request.header("x-goog-api-key"), Some(key));
        assert_eq!(request.header("authorization"), None);
        assert_eq!(request.header("content-type"), Some("application/json"));
        let body = request.json();
        assert_eq!(
            body["contents"],
            json!([
                {"role": "user", "parts": [{"text": "first"}]},
                {"role": "model", "parts": [{"text": "previous answer"}]},
                {"role": "user", "parts": [{"text": "second"}]}
            ])
        );
        assert_eq!(body["systemInstruction"]["parts"][0]["text"], "be brief");
        assert_eq!(body["generationConfig"]["temperature"], 0.7);
        assert_eq!(body["generationConfig"]["maxOutputTokens"], 2048);
        assert!(body.get("stream").is_none());
        assert!(body.get("model").is_none());
        drop(requests);

        // A follow-up without a system prompt omits systemInstruction.
        let stream = start_chat(
            &client,
            get_provider_def("google").unwrap(),
            &format!("{}/v1beta", server.base),
            key,
            "gemini-test",
            &[ChatMessage {
                role: "user".to_string(),
                content: "hi".to_string(),
            }],
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start Gemini stream without system");
        let _ = collect(stream).await;
        let requests = seen.lock().expect("request log");
        let body = requests[1].json();
        assert_eq!(
            requests[1].target,
            "/v1beta/models/gemini-test:streamGenerateContent?alt=sse"
        );
        assert!(body.get("systemInstruction").is_none());
    }

    #[tokio::test]
    async fn streams_ollama_ndjson_with_split_lines_and_done_handling() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    write_stream_chunk(&mut stream, stream_head("application/x-ndjson").as_bytes()).await;
                    let first = "{\"message\":{\"role\":\"assistant\",\"content\":\"本地 \",\"thinking\":\"hidden reasoning\"},\"done\":false}\n";
                    let inside_character = first.find('本').unwrap() + 1;
                    write_stream_chunk(&mut stream, &first.as_bytes()[..inside_character]).await;
                    sleep(Duration::from_millis(15)).await;
                    let mut rest = first.as_bytes()[inside_character..].to_vec();
                    rest.extend_from_slice(
                        concat!(
                            "{\"message\":{\"thinking\":\"only thinking\"},\"done\":false}\n",
                            "{\"message\":{\"role\":\"assistant\",\"content\":\"Ollama\"},\"done\":false}\n"
                        )
                        .as_bytes(),
                    );
                    write_stream_chunk(&mut stream, &rest).await;
                    sleep(Duration::from_millis(10)).await;
                    write_stream_chunk(
                        &mut stream,
                        concat!(
                            "{\"message\":{\"content\":\"!\"},\"done\":true}\n",
                            "{\"message\":{\"content\":\"after done\"},\"done\":false}\n"
                        )
                        .as_bytes(),
                    )
                    .await;
                })
            }
        })
        .await;
        let client = test_client();
        let messages = vec![
            ChatMessage {
                role: "system".to_string(),
                content: "local system".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "dropped".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "hi".to_string(),
            },
        ];
        let stream = start_chat(
            &client,
            get_provider_def("ollama").unwrap(),
            &server.base,
            "",
            "llama-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start Ollama stream");
        assert_eq!(
            ok_deltas(collect(stream).await),
            vec!["本地 ".to_string(), "Ollama".to_string(), "!".to_string()]
        );

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.target, "/api/chat");
        assert_eq!(request.header("authorization"), None);
        assert_eq!(request.header("accept"), Some("application/json"));
        assert_eq!(request.header("content-type"), Some("application/json"));
        let body = request.json();
        assert_eq!(body["model"], "llama-test");
        assert_eq!(body["stream"], true);
        assert_eq!(
            body["messages"],
            json!([
                {"role": "system", "content": "local system"},
                {"role": "user", "content": "hi"}
            ])
        );
    }

    #[tokio::test]
    async fn dashscope_chat_is_openai_compatible_and_openrouter_sends_attribution_headers() {
        let seen: Arc<Mutex<Vec<MockRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let server = MockServer::start({
            let seen = Arc::clone(&seen);
            move |request, mut stream| {
                let is_list = request.path().ends_with("/models");
                seen.lock().expect("request log").push(request);
                Box::pin(async move {
                    if is_list {
                        write_json(&mut stream, 200, &json!({"data": []})).await;
                    } else {
                        write_stream_chunk(
                            &mut stream,
                            stream_head("text/event-stream").as_bytes(),
                        )
                        .await;
                        write_stream_chunk(
                            &mut stream,
                            concat!(
                                "data: {\"choices\":[{\"delta\":{\"content\":\"通义\"}}]}\n\n",
                                "data: [DONE]\n\n"
                            )
                            .as_bytes(),
                        )
                        .await;
                    }
                })
            }
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];

        let stream = start_chat(
            &client,
            get_provider_def("dashscope-cn").unwrap(),
            &format!("{}/compatible-mode/v1", server.base),
            "dash-key-123456",
            "qwen-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start DashScope stream");
        assert_eq!(ok_deltas(collect(stream).await), vec!["通义".to_string()]);

        let openrouter = get_provider_def("openrouter").unwrap();
        let models = list_models(
            &client,
            openrouter,
            &format!("{}/api/v1", server.base),
            "or-key-123456",
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("OpenRouter model list");
        assert!(models.is_empty());
        let stream = start_chat(
            &client,
            openrouter,
            &format!("{}/api/v1", server.base),
            "or-key-123456",
            "vendor/model",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start OpenRouter stream");
        assert_eq!(ok_deltas(collect(stream).await), vec!["通义".to_string()]);

        let requests = seen.lock().expect("request log");
        assert_eq!(requests.len(), 3);
        assert_eq!(requests[0].target, "/compatible-mode/v1/chat/completions");
        assert_eq!(
            requests[0].header("authorization"),
            Some("Bearer dash-key-123456")
        );
        assert_eq!(requests[0].json()["model"], "qwen-test");
        assert_eq!(requests[0].json()["stream"], true);

        assert_eq!(requests[1].target, "/api/v1/models");
        assert_eq!(
            requests[1].header("authorization"),
            Some("Bearer or-key-123456")
        );
        assert_eq!(requests[1].header("http-referer"), None);
        assert_eq!(requests[1].header("x-title"), None);
        assert_eq!(requests[2].target, "/api/v1/chat/completions");
        assert_eq!(
            requests[2].header("authorization"),
            Some("Bearer or-key-123456")
        );
        assert_eq!(requests[2].header("http-referer"), Some("http://127.0.0.1"));
        assert_eq!(requests[2].header("x-title"), Some("CLT ORBITAL AI Bridge"));
    }

    #[tokio::test]
    async fn chat_http_errors_are_returned_before_stream_and_redact_keys() {
        let key = "sk-chat-secret-key-1234567890";
        let server = MockServer::start(move |request, mut stream| {
            let key = key.to_string();
            Box::pin(async move {
                match request.path() {
                    "/v1/chat/completions" => {
                        write_json(
                            &mut stream,
                            401,
                            &json!({"error": {"message": format!("upstream rejected {key} (Bearer abcdefghijklmnop)")}}),
                        )
                        .await;
                    }
                    "/v1/messages" => {
                        write_json(
                            &mut stream,
                            400,
                            &json!({"error": {"type": "invalid_request_error", "message": "bad request"}}),
                        )
                        .await;
                    }
                    "/v1beta/models/gemini-test:streamGenerateContent" => {
                        write_json(
                            &mut stream,
                            503,
                            &json!({"error": {"code": 503, "message": format!("Gemini overloaded for {key}")}}),
                        )
                        .await;
                    }
                    "/api/chat" => {
                        write_raw(&mut stream, 500, "text/plain", b"ollama exploded").await;
                    }
                    _ => write_raw(&mut stream, 404, "text/plain", b"unexpected").await,
                }
            })
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];

        let error = start_chat(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1", server.base),
            key,
            "gpt-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .err()
        .expect("401 must fail before streaming");
        let (status, message) = expect_http(error.clone());
        assert_eq!(status, 401);
        assert!(message.contains("upstream rejected [redacted]"));
        assert!(message.contains("Bearer [redacted]"));
        assert!(!message.contains(key));
        assert!(!message.contains("abcdefghijklmnop"));
        assert!(error.to_string().starts_with("401 "));

        let error = start_chat(
            &client,
            get_provider_def("anthropic").unwrap(),
            &format!("{}/v1", server.base),
            "anthropic-key-123456",
            "claude-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .err()
        .expect("400 must fail before streaming");
        assert_eq!(expect_http(error), (400, "bad request".to_string()));

        let error = start_chat(
            &client,
            get_provider_def("google").unwrap(),
            &format!("{}/v1beta", server.base),
            key,
            "models/gemini-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .err()
        .expect("503 must fail before streaming");
        let (status, message) = expect_http(error);
        assert_eq!(status, 503);
        assert_eq!(message, "Gemini overloaded for [redacted]");

        let error = start_chat(
            &client,
            get_provider_def("ollama").unwrap(),
            &server.base,
            "",
            "llama-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .err()
        .expect("500 must fail before streaming");
        assert_eq!(expect_http(error), (500, "ollama exploded".to_string()));
    }

    #[tokio::test]
    async fn in_stream_errors_are_sent_once_then_receiver_closes() {
        let key = "sk-stream-error-secret-1234567890";
        let server = MockServer::start(move |request, mut stream| {
            let key = key.to_string();
            Box::pin(async move {
                match request.path() {
                    "/v1/chat/completions" => {
                        write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                        write_stream_chunk(
                            &mut stream,
                            format!(
                                "data: {{\"choices\":[{{\"delta\":{{\"content\":\"part\"}}}}]}}\n\ndata: {{\"error\":{{\"message\":\"rate limited {key} Bearer abcdefghijklmnop\"}}}}\n\ndata: {{\"choices\":[{{\"delta\":{{\"content\":\"never\"}}}}]}}\n\n"
                            )
                            .as_bytes(),
                        )
                        .await;
                    }
                    "/api/chat" => {
                        write_stream_chunk(&mut stream, stream_head("application/x-ndjson").as_bytes()).await;
                        write_stream_chunk(
                            &mut stream,
                            b"{\"message\":{\"content\":\"partial\"},\"done\":false}\n{\"error\":\"model not found\"}\n{\"message\":{\"content\":\"never\"},\"done\":false}\n",
                        )
                        .await;
                    }
                    _ => write_raw(&mut stream, 404, "text/plain", b"unexpected").await,
                }
            })
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];

        let stream = start_chat(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1", server.base),
            key,
            "gpt-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start OpenAI stream");
        let items = collect(stream).await;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].as_ref().expect("delta before error"), "part");
        let error = items[1].as_ref().expect_err("error item");
        let (status, message) = expect_http(error.clone());
        assert_eq!(status, 0);
        assert!(message.starts_with("rate limited [redacted]"));
        assert!(message.contains("Bearer [redacted]"));
        assert!(!message.contains(key));
        assert!(!message.contains("abcdefghijklmnop"));
        assert_eq!(error.to_string(), message);

        let stream = start_chat(
            &client,
            get_provider_def("ollama").unwrap(),
            &server.base,
            "",
            "llama-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start Ollama stream");
        let items = collect(stream).await;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].as_ref().expect("delta before error"), "partial");
        let error = items[1].as_ref().expect_err("error item");
        let (status, message) = expect_http(error.clone());
        assert_eq!(status, 0);
        assert_eq!(message, "model not found");
    }

    #[tokio::test]
    async fn dropping_receiver_stops_the_stream_task_and_connection() {
        let (closed_tx, mut closed_rx) = tokio_mpsc::unbounded_channel::<()>();
        let server = MockServer::start(move |_request, mut stream| {
            let closed_tx = closed_tx.clone();
            Box::pin(async move {
                write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                write_stream_chunk(
                    &mut stream,
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n",
                )
                .await;
                let mut buffer = [0u8; 64];
                let _ = timeout(Duration::from_secs(5), async {
                    loop {
                        match stream.read(&mut buffer).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => continue,
                        }
                    }
                })
                .await;
                let _ = closed_tx.send(());
            })
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];
        let mut stream = start_chat(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1", server.base),
            "key",
            "gpt-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start stream");
        let first = stream
            .rx
            .recv()
            .await
            .expect("first item")
            .expect("first delta");
        assert_eq!(first, "first");
        drop(stream.rx);
        timeout(Duration::from_secs(2), stream.handle)
            .await
            .expect("stream task should stop after receiver drop")
            .expect("stream task should not panic");
        timeout(Duration::from_secs(2), closed_rx.recv())
            .await
            .expect("server should observe the client disconnect")
            .expect("disconnect signal");
    }

    #[tokio::test]
    async fn aborting_handle_stops_network_work() {
        let (closed_tx, mut closed_rx) = tokio_mpsc::unbounded_channel::<()>();
        let server = MockServer::start(move |_request, mut stream| {
            let closed_tx = closed_tx.clone();
            Box::pin(async move {
                write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
                write_stream_chunk(
                    &mut stream,
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n",
                )
                .await;
                let mut buffer = [0u8; 64];
                let _ = timeout(Duration::from_secs(5), async {
                    loop {
                        match stream.read(&mut buffer).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => continue,
                        }
                    }
                })
                .await;
                let _ = closed_tx.send(());
            })
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];
        let mut stream = start_chat(
            &client,
            get_provider_def("openai").unwrap(),
            &format!("{}/v1", server.base),
            "key",
            "gpt-test",
            &messages,
            TEST_TIMEOUT_SECS,
        )
        .await
        .expect("start stream");
        let first = stream
            .rx
            .recv()
            .await
            .expect("first item")
            .expect("first delta");
        assert_eq!(first, "first");
        stream.handle.abort();
        let joined = timeout(Duration::from_secs(2), stream.handle)
            .await
            .expect("aborted task should settle");
        assert!(
            joined
                .expect_err("aborted task is cancelled")
                .is_cancelled()
        );
        timeout(Duration::from_secs(2), closed_rx.recv())
            .await
            .expect("server should observe the aborted request")
            .expect("disconnect signal");
    }

    #[tokio::test]
    async fn request_timeout_is_reported_as_a_network_error() {
        let server = MockServer::start(|_request, mut stream| {
            Box::pin(async move {
                sleep(Duration::from_millis(2_500)).await;
                write_stream_chunk(&mut stream, stream_head("text/event-stream").as_bytes()).await;
            })
        })
        .await;
        let client = test_client();
        let messages = [ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];
        let result = timeout(
            Duration::from_secs(3),
            start_chat(
                &client,
                get_provider_def("openai").unwrap(),
                &format!("{}/v1", server.base),
                "key",
                "gpt-test",
                &messages,
                1,
            ),
        )
        .await
        .expect("start_chat should time out before the test deadline");
        let error = result.err().expect("slow headers must fail");
        match error {
            ProviderError::Network(message) => assert_eq!(message, "请求超时"),
            other => panic!("expected Network timeout, got {other:?}"),
        }
    }
}

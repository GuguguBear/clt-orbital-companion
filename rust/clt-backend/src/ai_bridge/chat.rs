//! Streaming chat engine: `POST /api/chat`, NDJSON framing, single-active-chat
//! mutex, stop/cancel semantics, HUD phase updates and the idle-after-done timer
//! (port of `handleChat` / `stopChat` / `normalizeMessages` in `ai/bridge.mjs`).

use std::pin::Pin;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::response::Response;
use futures_util::Stream;
use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};

use super::*;

/// `normalizeMessages(input)`.
pub(crate) fn normalize_messages(input: Option<&Value>) -> Result<Vec<ChatMessage>, HttpError> {
    let Some(array) = input.and_then(Value::as_array).filter(|array| !array.is_empty()) else {
        return Err(HttpError::new(400, "消息列表不能为空"));
    };
    if array.len() > MAX_MESSAGES {
        return Err(HttpError::new(
            400,
            format!("一次最多发送 {MAX_MESSAGES} 条消息"),
        ));
    }
    let mut total = 0usize;
    let mut messages = Vec::with_capacity(array.len());
    for raw in array {
        let Some(object) = raw.as_object() else {
            return Err(HttpError::new(400, "消息角色只能是 user 或 assistant"));
        };
        let role = match object.get("role").and_then(Value::as_str) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => return Err(HttpError::new(400, "消息角色只能是 user 或 assistant")),
        };
        let Some(content) = object.get("content").and_then(Value::as_str) else {
            return Err(HttpError::new(400, "消息内容必须是文本"));
        };
        let content = content.trim();
        if content.is_empty() {
            return Err(HttpError::new(400, "消息内容不能为空"));
        }
        let length = content.chars().count();
        if length > MAX_MESSAGE_CHARS {
            return Err(HttpError::new(
                400,
                format!("单条消息最多 {MAX_MESSAGE_CHARS} 字符"),
            ));
        }
        total += length;
        messages.push(ChatMessage {
            role: role.to_string(),
            content: content.to_string(),
        });
    }
    if total > MAX_TOTAL_CHARS {
        return Err(HttpError::new(
            400,
            format!("一次对话总长度最多 {MAX_TOTAL_CHARS} 字符，请新建对话或缩短内容"),
        ));
    }
    let Some(last) = messages.last() else {
        return Err(HttpError::new(400, "消息列表不能为空"));
    };
    if last.role != "user" {
        return Err(HttpError::new(400, "最后一条消息必须来自用户"));
    }
    if !messages.iter().any(|message| message.role == "user") {
        return Err(HttpError::new(400, "至少需要一条用户消息"));
    }
    Ok(messages)
}

/// Response-body drop guard: when the HTTP client disconnects mid-stream the
/// body (and this guard) is dropped, which marks the chat as `clientGone` and
/// wakes the chat task so the provider request is aborted promptly.
struct ChatDropGuard {
    cancel: Arc<ChatCancel>,
}

impl Drop for ChatDropGuard {
    fn drop(&mut self) {
        if !self.cancel.finished.load(Ordering::SeqCst) {
            self.cancel.request_client_gone();
        }
    }
}

struct ChatBodyStream {
    rx: mpsc::Receiver<String>,
    _guard: ChatDropGuard,
}

impl Stream for ChatBodyStream {
    type Item = Result<axum::body::Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match Pin::new(&mut self.rx).poll_recv(cx) {
            Poll::Ready(Some(line)) => Poll::Ready(Some(Ok(axum::body::Bytes::from(line)))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    loop {
        if *rx.borrow() {
            return;
        }
        if rx.changed().await.is_err() {
            return;
        }
    }
}

enum ChatExit {
    End,
    Cancelled,
    Truncated,
    Error(ProviderError),
}

impl AiBridge {
    /// `handleChat(req, res, body)` up to (and including) writing the response
    /// headers; the actual streaming runs in a spawned task that owns the NDJSON
    /// channel. All validation failures are ordinary JSON HTTP errors.
    pub(super) async fn handle_chat(
        self: &Arc<Self>,
        body: Value,
    ) -> Result<Response, HttpError> {
        // Node checks the busy flags before validating messages.
        {
            let inner = self.inner.lock().await;
            if inner.active_chat.is_some() {
                return Err(HttpError::new(409, "已有回答正在生成，请先停止或等待完成"));
            }
            if inner.assistant.listening {
                return Err(HttpError::new(409, "桌面语音正在识别，请稍候或先取消。"));
            }
        }
        let messages = normalize_messages(body.get("messages"))?;
        let assistant_mode = body.get("assistant") == Some(&Value::Bool(true));
        let user_text = messages
            .last()
            .map(|message| message.content.clone())
            .unwrap_or_default();

        // Local allowlisted commands are handled before any provider lookup.
        // They work without an API key/model, but every interactive execution
        // still requires the native confirmation dialog.
        if let Some(actions) = self.actions.clone() {
            if let Some(request) = actions.interpret_command(&user_text) {
                return self
                    .start_action_chat(request, user_text, assistant_mode)
                    .await;
            }
        }

        let registration = {
            let mut inner = self.inner.lock().await;
            if inner.active_chat.is_some() {
                return Err(HttpError::new(409, "已有回答正在生成，请先停止或等待完成"));
            }
            if inner.assistant.listening {
                return Err(HttpError::new(409, "桌面语音正在识别，请稍候或先取消。"));
            }
            let Some(def) = get_provider_def(&inner.config.active_provider) else {
                return Err(HttpError::new(409, "请先在控制台选择厂商和模型"));
            };
            let Some(index) = provider_index(def.id) else {
                return Err(HttpError::new(409, "请先在控制台选择厂商和模型"));
            };
            let model = inner.config.active_model.clone();
            if model.is_empty() {
                return Err(HttpError::new(409, "请先在控制台选择厂商和模型"));
            }
            let Some(selected) = inner.providers[index]
                .models
                .iter()
                .find(|entry| entry.id == model)
                .cloned()
            else {
                return Err(HttpError::new(
                    409,
                    "当前模型不在该厂商的最新可用列表中，请刷新后重新选择",
                ));
            };
            if selected.kind != "chat" {
                return Err(HttpError::new(
                    409,
                    "当前模型不在该厂商的最新可用列表中，请刷新后重新选择",
                ));
            }
            let resolved = self.resolve_provider(&inner, def);
            if !self.can_call_provider(def, &resolved) {
                return Err(HttpError::new(
                    409,
                    "当前厂商尚未配置可用的 API Key 或 Base URL",
                ));
            }
            inner.next_chat_id += 1;
            let chat_id = inner.next_chat_id;
            let (cancel, cancel_rx) = ChatCancel::new();
            inner.active_chat = Some(ActiveChat {
                id: chat_id,
                assistant: assistant_mode,
                provider: def.id.to_string(),
                model: model.clone(),
                key: resolved.key.clone(),
                cancel: Arc::clone(&cancel),
            });
            inner.idle_token = inner.idle_token.wrapping_add(1);
            inner.state = BridgeState {
                phase: "thinking",
                provider: def.id.to_string(),
                model: model.clone(),
                user_text: clip_dialogue(&user_text, MAX_HUD_USER_CHARS),
                assistant_text: String::new(),
                error: String::new(),
            };
            let envelope = self.build_state(&inner);
            inner.broadcast(&envelope);
            (
                chat_id,
                cancel,
                cancel_rx,
                def,
                resolved.base_url,
                resolved.key,
                model,
            )
        };
        let (chat_id, cancel, cancel_rx, def, base_url, key, model) = registration;

        // System prompt: assistant mode adds the voice-first prompt, the chosen
        // persona and (only when opted in) the whitelisted desktop context.
        // `ai_providers::start_chat` hoists a `system` message into the system
        // prompt, trimming and clipping it to 4,000 characters like Node.
        let system_prompt = if assistant_mode {
            self.assistant_prompt_for_request().await
        } else {
            DEFAULT_SYSTEM_PROMPT.to_string()
        };
        let mut provider_messages = Vec::with_capacity(messages.len() + 1);
        provider_messages.push(ChatMessage {
            role: "system".to_string(),
            content: system_prompt,
        });
        provider_messages.extend(messages);

        let (tx, rx) = mpsc::channel::<String>(128);
        let stream = ChatBodyStream {
            rx,
            _guard: ChatDropGuard {
                cancel: Arc::clone(&cancel),
            },
        };
        let response = base_response_builder(200)
            .header(header::CONTENT_TYPE, "application/x-ndjson; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store, no-transform")
            .header("x-accel-buffering", "no")
            .body(Body::from_stream(stream))
            .map_err(|_| HttpError::new(500, "本地 AI Bridge 内部错误"))?;

        let bridge = Arc::clone(self);
        tokio::spawn(async move {
            run_chat_task(
                bridge,
                chat_id,
                cancel,
                cancel_rx,
                def,
                base_url,
                key,
                model,
                provider_messages,
                user_text,
                tx,
            )
            .await;
        });
        Ok(response)
    }

    /// A local action command (console chat or desktop voice) uses the same
    /// NDJSON shape as an LLM answer, but never calls a provider. The action
    /// engine performs the native confirmation and audit.
    async fn start_action_chat(
        self: &Arc<Self>,
        request: crate::actions::ActionRequest,
        user_text: String,
        assistant_mode: bool,
    ) -> Result<Response, HttpError> {
        let (cancel, _cancel_rx) = ChatCancel::new();
        let chat_id = {
            let mut inner = self.inner.lock().await;
            if inner.active_chat.is_some() {
                return Err(HttpError::new(409, "已有回答正在生成，请先停止或等待完成"));
            }
            if inner.assistant.listening {
                return Err(HttpError::new(409, "桌面语音正在识别，请稍候或先取消。"));
            }
            inner.next_chat_id += 1;
            let chat_id = inner.next_chat_id;
            inner.active_chat = Some(ActiveChat {
                id: chat_id,
                assistant: assistant_mode,
                provider: "local".to_owned(),
                model: "actions".to_owned(),
                key: String::new(),
                cancel: Arc::clone(&cancel),
            });
            inner.idle_token = inner.idle_token.wrapping_add(1);
            inner.state = BridgeState {
                phase: "thinking",
                provider: "local".to_owned(),
                model: "actions".to_owned(),
                user_text: clip_dialogue(&user_text, MAX_HUD_USER_CHARS),
                assistant_text: String::new(),
                error: String::new(),
            };
            let envelope = self.build_state(&inner);
            inner.broadcast(&envelope);
            chat_id
        };
        let (tx, rx) = mpsc::channel::<String>(16);
        let stream = ChatBodyStream {
            rx,
            _guard: ChatDropGuard {
                cancel: Arc::clone(&cancel),
            },
        };
        let response = base_response_builder(200)
            .header(header::CONTENT_TYPE, "application/x-ndjson; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store, no-transform")
            .header("x-accel-buffering", "no")
            .body(Body::from_stream(stream))
            .map_err(|_| HttpError::new(500, "本地 AI Bridge 内部错误"))?;
        let bridge = Arc::clone(self);
        tokio::spawn(async move {
            run_action_task(
                bridge,
                chat_id,
                cancel,
                request,
                user_text,
                tx,
                assistant_mode,
            )
            .await;
        });
        Ok(response)
    }
}

async fn run_action_task(
    bridge: Arc<AiBridge>,
    chat_id: u64,
    cancel: Arc<ChatCancel>,
    request: crate::actions::ActionRequest,
    user_text: String,
    tx: mpsc::Sender<String>,
    assistant_mode: bool,
) {
    let provider = "local";
    let model = "actions";
    let start = json!({
        "type": "start",
        "protocol": "clt-ai",
        "v": 1,
        "phase": "thinking",
        "provider": provider,
        "model": model,
    });
    let _ = tx.send(format!("{start}\n")).await;

    let cancelled_before = cancel.is_requested();
    let outcome = if cancelled_before {
        None
    } else if let Some(engine) = bridge.actions.clone() {
        let source = if assistant_mode { "assistant" } else { "chat" };
        match tokio::task::spawn_blocking(move || engine.run_confirmed(request, source)).await {
            Ok(outcome) => Some(outcome),
            Err(_) => None,
        }
    } else {
        None
    };

    if cancel.client_gone.load(Ordering::SeqCst) {
        let mut inner = bridge.inner.lock().await;
        if inner.active_chat.as_ref().map(|chat| chat.id) == Some(chat_id) {
            inner.active_chat = None;
        }
        inner.state = BridgeState::idle(
            inner.config.active_provider.clone(),
            inner.config.active_model.clone(),
        );
        let envelope = bridge.build_state(&inner);
        inner.broadcast(&envelope);
        drop(inner);
        cancel.finished.store(true, Ordering::SeqCst);
        return;
    }

    let stopped = outcome.is_none() && cancel.stop_requested.load(Ordering::SeqCst);
    let reply = match &outcome {
        Some(outcome) if outcome.cancelled => format!("已取消：{}", outcome.summary),
        Some(outcome) if outcome.ok => outcome.message.clone(),
        Some(outcome) => format!("动作未完成：{}", outcome.message),
        None if stopped => "已取消动作。".to_owned(),
        None => "本地动作未能执行：动作引擎不可用或任务异常中断。".to_owned(),
    };
    {
        let mut inner = bridge.inner.lock().await;
        if inner.active_chat.as_ref().map(|chat| chat.id) == Some(chat_id) {
            inner.active_chat = None;
        }
    }
    bridge
        .set_phase(
            "done",
            PhasePatch {
                provider: Some(provider.to_owned()),
                model: Some(model.to_owned()),
                user_text: Some(user_text),
                assistant_text: Some(reply.clone()),
                error: Some(String::new()),
            },
            true,
            false,
        )
        .await;
    bridge.schedule_idle().await;
    let delta = json!({ "type": "delta", "text": reply });
    let _ = tx.send(format!("{delta}\n")).await;
    let action = outcome
        .as_ref()
        .and_then(|outcome| serde_json::to_value(outcome).ok())
        .unwrap_or(Value::Null);
    let terminal = json!({
        "type": "done",
        "stopped": stopped,
        "text": reply,
        "provider": provider,
        "model": model,
        "action": action,
    });
    cancel.finished.store(true, Ordering::SeqCst);
    let _ = tx.send(format!("{terminal}\n")).await;
    drop(tx);
}

#[allow(clippy::too_many_arguments)]
async fn run_chat_task(
    bridge: Arc<AiBridge>,
    chat_id: u64,
    cancel: Arc<ChatCancel>,
    mut cancel_rx: watch::Receiver<bool>,
    def: &'static ProviderDef,
    base_url: String,
    key: String,
    model: String,
    provider_messages: Vec<ChatMessage>,
    user_text: String,
    tx: mpsc::Sender<String>,
) {
    let provider = def.id.to_string();

    // `start` is written before the provider request is attempted, so upstream
    // failures surface as NDJSON error terminals on an HTTP 200 stream.
    let start = json!({
        "type": "start",
        "protocol": "clt-ai",
        "v": 1,
        "phase": "thinking",
        "provider": provider,
        "model": model,
    });
    let _ = tx.send(format!("{start}\n")).await;

    let started = if cancel.is_requested() {
        None
    } else {
        tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => None,
            result = ai_providers::start_chat(
                &bridge.client,
                def,
                &base_url,
                &key,
                &model,
                &provider_messages,
                CHAT_TIMEOUT_SECS,
            ) => Some(result),
        }
    };

    let mut exit = ChatExit::End;
    let mut stream: Option<ai_providers::ChatStream> = match started {
        None => {
            exit = ChatExit::Cancelled;
            None
        }
        Some(Ok(stream)) => Some(stream),
        Some(Err(err)) => {
            exit = if cancel.is_requested() {
                ChatExit::Cancelled
            } else {
                ChatExit::Error(err)
            };
            None
        }
    };
    let mut assistant = String::new();
    let mut first_delta = true;
    let mut truncated = false;

    if let Some(active) = stream.as_mut() {
        loop {
            tokio::select! {
                biased;
                _ = wait_cancelled(&mut cancel_rx) => {
                    exit = ChatExit::Cancelled;
                    break;
                }
                item = active.rx.recv() => {
                    match item {
                        Some(Ok(delta)) => {
                            // Stop/client-gone wins over a delta that raced in.
                            if cancel.is_requested() {
                                exit = ChatExit::Cancelled;
                                break;
                            }
                            if delta.is_empty() {
                                continue;
                            }
                            let remaining = MAX_ASSISTANT_CHARS
                                .saturating_sub(assistant.chars().count());
                            if remaining == 0 {
                                truncated = true;
                                exit = ChatExit::Truncated;
                                break;
                            }
                            let delta_length = delta.chars().count();
                            let piece: String = delta.chars().take(remaining).collect();
                            if delta_length > remaining {
                                truncated = true;
                            }
                            let became_answering = first_delta;
                            first_delta = false;
                            assistant.push_str(&piece);
                            let line = json!({ "type": "delta", "text": piece });
                            if tx.send(format!("{line}\n")).await.is_err() {
                                // The HTTP client is gone.
                                cancel.request_client_gone();
                                exit = ChatExit::Cancelled;
                                break;
                            }
                            if became_answering {
                                bridge
                                    .set_phase(
                                        "answering",
                                        PhasePatch {
                                            provider: Some(provider.clone()),
                                            model: Some(model.clone()),
                                            user_text: Some(user_text.clone()),
                                            assistant_text: Some(assistant.clone()),
                                            error: Some(String::new()),
                                        },
                                        true,
                                        false,
                                    )
                                    .await;
                            } else {
                                let mut inner = bridge.inner.lock().await;
                                inner.state.phase = "answering";
                                inner.state.assistant_text =
                                    clip_dialogue(&assistant, MAX_HUD_ASSISTANT_CHARS);
                                let envelope = bridge.build_state(&inner);
                                inner.broadcast(&envelope);
                            }
                            if truncated {
                                exit = ChatExit::Truncated;
                                break;
                            }
                        }
                        Some(Err(err)) => {
                            exit = if cancel.is_requested() {
                                ChatExit::Cancelled
                            } else {
                                ChatExit::Error(err)
                            };
                            break;
                        }
                        None => {
                            exit = ChatExit::End;
                            break;
                        }
                    }
                }
            }
        }
    }

    if let Some(active) = stream.take() {
        // Stop reading from the provider immediately unless the stream ended on
        // its own ([DONE] / error / normal end). Dropping `rx` also cancels the
        // provider task at its next wake-up; aborting makes it immediate.
        if !matches!(exit, ChatExit::End) {
            active.handle.abort();
        }
        drop(active.rx);
    }

    // The chat slot must be free before the terminal NDJSON event is sent: the
    // console may start the next request / browser TTS as soon as `done` lands.
    {
        let mut inner = bridge.inner.lock().await;
        if inner.active_chat.as_ref().map(|chat| chat.id) == Some(chat_id) {
            inner.active_chat = None;
        }
    }

    if cancel.client_gone.load(Ordering::SeqCst) {
        let mut inner = bridge.inner.lock().await;
        inner.state = BridgeState::idle(
            inner.config.active_provider.clone(),
            inner.config.active_model.clone(),
        );
        let envelope = bridge.build_state(&inner);
        inner.broadcast(&envelope);
        drop(inner);
        cancel.finished.store(true, Ordering::SeqCst);
        return;
    }

    let stop_requested = cancel.stop_requested.load(Ordering::SeqCst);
    let mut stopped = false;
    let mut stream_error: Option<ProviderError> = None;
    match exit {
        ChatExit::End | ChatExit::Truncated => {}
        ChatExit::Cancelled => stopped = true,
        ChatExit::Error(err) => {
            if stop_requested || cancel.stop_requested.load(Ordering::SeqCst) {
                stopped = true;
            } else {
                stream_error = Some(err);
            }
        }
    }

    let terminal: Value;
    if let Some(err) = stream_error {
        let message = clean_error(&err.to_string(), &key);
        bridge
            .set_phase(
                "error",
                PhasePatch {
                    provider: Some(provider.clone()),
                    model: Some(model.clone()),
                    user_text: Some(user_text.clone()),
                    assistant_text: Some(assistant.clone()),
                    error: Some(message.clone()),
                },
                true,
                false,
            )
            .await;
        bridge.schedule_idle().await;
        terminal = json!({
            "type": "error",
            "error": message,
            "text": assistant,
            "provider": provider,
            "model": model,
        });
    } else if stopped {
        let message = if assistant.is_empty() {
            "已停止生成"
        } else {
            ""
        };
        bridge
            .set_phase(
                "done",
                PhasePatch {
                    provider: Some(provider.clone()),
                    model: Some(model.clone()),
                    user_text: Some(user_text.clone()),
                    assistant_text: Some(assistant.clone()),
                    error: Some(message.to_string()),
                },
                true,
                false,
            )
            .await;
        bridge.schedule_idle().await;
        terminal = json!({
            "type": "done",
            "stopped": true,
            "text": assistant,
            "provider": provider,
            "model": model,
        });
    } else if assistant.is_empty() {
        let message = "模型没有返回文本";
        bridge
            .set_phase(
                "error",
                PhasePatch {
                    provider: Some(provider.clone()),
                    model: Some(model.clone()),
                    user_text: Some(user_text.clone()),
                    assistant_text: Some(String::new()),
                    error: Some(message.to_string()),
                },
                true,
                false,
            )
            .await;
        bridge.schedule_idle().await;
        terminal = json!({
            "type": "error",
            "error": message,
            "text": "",
            "provider": provider,
            "model": model,
        });
    } else {
        bridge
            .set_phase(
                "done",
                PhasePatch {
                    provider: Some(provider.clone()),
                    model: Some(model.clone()),
                    user_text: Some(user_text.clone()),
                    assistant_text: Some(assistant.clone()),
                    error: Some(String::new()),
                },
                true,
                false,
            )
            .await;
        bridge.schedule_idle().await;
        terminal = if truncated {
            json!({
                "type": "done",
                "text": assistant,
                "provider": provider,
                "model": model,
                "truncated": true,
            })
        } else {
            json!({
                "type": "done",
                "text": assistant,
                "provider": provider,
                "model": model,
            })
        };
    }
    cancel.finished.store(true, Ordering::SeqCst);
    let _ = tx.send(format!("{terminal}\n")).await;
    drop(tx);
}

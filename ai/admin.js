/* CLT // ORBITAL — local AI Bridge console. Vanilla JS, no external resources. */

const TOKEN_KEY = 'clt.ai.token';
const PREF_TTS = 'clt.ai.tts';
const PREF_LANG = 'clt.ai.lang';
const PREF_THEME = 'clt.ai.skin';
const CONSOLE_THEMES = ['oxide', 'harbour', 'drift', 'orbital'];
const MAX_MESSAGES = 24;
const MAX_MESSAGE_CHARS = 12000;
const MAX_TOTAL_CHARS = 60000;
const MAX_RENDERED_MODELS = 350;

const PHASE_LABELS = {
  idle: '待机',
  listening: '正在聆听',
  thinking: '正在思考',
  answering: '正在回答',
  speaking: '正在播报',
  done: '回答完成',
  error: '发生错误',
};
const PROTOCOL_LABELS = {
  openai: 'OPENAI-COMPATIBLE',
  anthropic: 'ANTHROPIC MESSAGES',
  gemini: 'GEMINI GENERATE-CONTENT',
  ollama: 'OLLAMA CHAT',
};
const KIND_LABELS = {
  chat: 'CHAT',
  embedding: 'EMBEDDING',
  audio: 'AUDIO',
  image: 'IMAGE',
  video: 'VIDEO',
  moderation: 'MODERATION',
};

class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const RecognitionCtor = typeof window !== 'undefined'
  ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
  : null;
const ttsSupported = typeof window !== 'undefined'
  && 'speechSynthesis' in window
  && typeof window.SpeechSynthesisUtterance === 'function';

const state = {
  token: '',
  connected: false,
  bridgeOnline: false,
  providers: [],
  activeProvider: '',
  activeModel: '',
  activeProviderName: '',
  phase: 'idle',
  refreshIntervalMs: 0,
  assistant: null,
  assistantSaving: false,
  assistantTestingSpeech: false,
  assistantSettingsOpen: false,
  actions: null,
  actionsOpen: false,
  actionsBusy: false,
  selectedProviderId: '',
  detailSignature: '',
  providerListSignature: '',
  formDirty: false,
  providerSearch: '',
  modelSearch: '',
  chatOnly: true,
  messages: [],
  msgSeq: 0,
  streaming: false,
  stopping: false,
  controller: null,
  mutating: false,
  polling: false,
  recognizing: false,
  recognition: null,
  recognitionAbort: false,
  recognitionError: '',
  recognitionHeard: false,
  recognitionFinal: '',
  recognitionPrefix: '',
  voiceLang: 'zh-CN',
  ttsEnabled: false,
  speaking: false,
  speakToken: 0,
  voices: [],
  stickToBottom: true,
  pollTimer: null,
  toastSeq: 0,
};

const els = {};

function byId(name) {
  return document.getElementById(name);
}

function cacheElements() {
  for (const name of [
    'gate', 'console', 'tokenForm', 'tokenInput', 'unlockButton', 'gateError', 'bridgePulse', 'bridgeStatus',
    'refreshAllButton', 'activeProviderSummary', 'providerSearch', 'providerList', 'providerCount',
    'providerEmpty', 'providerDetail', 'providerMeta', 'providerName', 'providerNote', 'providerDocs',
    'providerRegion', 'providerProtocol', 'providerActiveTag', 'providerRefreshTag',
    'keyForm', 'keyInput', 'keyState', 'saveKeyButton', 'clearKeyButton', 'keyHint',
    'baseForm', 'baseInput', 'baseState', 'saveBaseButton', 'resetBaseButton', 'baseHint',
    'modelMeta', 'refreshProviderButton', 'providerError', 'modelSearch', 'chatOnlyToggle', 'modelShown',
    'modelList', 'newChatButton', 'activeModelLabel', 'chatMessages', 'chatEmpty', 'chatEmptyHint',
    'messageList', 'chatError', 'chatForm', 'voiceStatus', 'voiceStatusText', 'messageInput',
    'micButton', 'stopSpeechButton', 'voiceLang', 'ttsToggle', 'stopButton', 'sendButton', 'toastHost',
    'assistantVoiceState', 'assistantHint', 'assistantSpeechToggle', 'assistantContextToggle', 'assistantResetButton',
    'assistantSettingsToggle', 'assistantSettingsPanel', 'assistantVoiceSelect', 'assistantPersonaSelect',
    'assistantSttEngineSelect', 'assistantSttLanguageSelect', 'assistantSttLanguageLabel', 'assistantSttProviderSelect',
    'assistantSttModelInput', 'assistantSttModelLabel', 'assistantSettingsNote', 'assistantVoiceTestButton', 'assistantSpeechStatus', 'aiThemeSelect',
    'actionsToggle', 'actionsOverlay', 'actionsCloseButton', 'actionsReloadButton', 'actionsNotice', 'actionsDisabled',
    'actionsBody', 'actionsDryRun', 'actionsVolume', 'actionsVolumeValue', 'actionsMute', 'actionsUnmute', 'actionsToggleMute',
    'actionsPowerPlan', 'actionsPowerApply', 'actionsSettingsPage', 'actionsSettingsApply', 'actionsLock', 'actionsUrl',
    'actionsUrlApply', 'actionsApps', 'actionsScripts', 'actionsAudit', 'actionsRules', 'actionsAutomationState',
    'actionsConfigPath', 'actionsCommands', 'actionsGroups',
  ]) els[name] = byId(name);
}

function isUnauthorized(err) {
  return err instanceof ApiError && err.status === 401;
}

function isAbort(err) {
  return err && err.name === 'AbortError';
}

function formatMessage(message) {
  const text = String(message ?? '').trim();
  return text || '操作失败';
}

async function api(path, { method = 'GET', body, silentAuth = false, keepalive = false } = {}) {
  const headers = {};
  if (state.token) headers['X-CLT-AI-Token'] = state.token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      keepalive,
    });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new ApiError('无法连接本地 AI Bridge。请确认完整功能伴侣仍在运行。', 0);
  }
  if (response.status === 401) {
    if (!silentAuth) lockConsole('本地令牌无效或已失效，请重新输入伴侣窗口打印的共享令牌。');
    throw new ApiError('UNAUTHORIZED', 401);
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!response.ok) {
    const message = data && typeof data.error === 'string' ? data.error : `请求失败（HTTP ${response.status}）`;
    throw new ApiError(message, response.status);
  }
  if (text && data === null) throw new ApiError('本地 AI Bridge 返回了无法解析的响应。', response.status);
  return data ?? {};
}

function showGateError(message) {
  if (!message) {
    els.gateError.hidden = true;
    els.gateError.textContent = '';
    return;
  }
  els.gateError.hidden = false;
  els.gateError.textContent = message;
}

function showChatError(message) {
  if (!message) {
    els.chatError.hidden = true;
    els.chatError.textContent = '';
    return;
  }
  els.chatError.hidden = false;
  els.chatError.textContent = message;
}

function showToast(message, kind = 'ok') {
  const text = formatMessage(message);
  const toast = document.createElement('div');
  toast.className = `toast${kind === 'error' ? ' error' : kind === 'warn' ? ' warn' : ''}`;
  toast.textContent = text;
  while (els.toastHost.children.length >= 4) els.toastHost.firstElementChild?.remove();
  els.toastHost.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('out');
    setTimeout(() => toast.remove(), 220);
  }, 4200);
}

function setButtonBusy(button, busy) {
  if (!button) return;
  button.classList.toggle('is-busy', Boolean(busy));
  button.setAttribute('aria-busy', busy ? 'true' : 'false');
}

function setSessionToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch { /* sessionStorage can be disabled; the in-memory token still works. */ }
}

function findProvider(id) {
  return state.providers.find((p) => p.id === id) ?? null;
}

function isActiveReady() {
  const provider = findProvider(state.activeProvider);
  if (!provider || !state.activeModel) return false;
  const model = provider.models.find((m) => m.id === state.activeModel);
  if (!model || model.kind !== 'chat') return false;
  return Boolean(provider.keyPresent || provider.allowNoKey);
}

function formatTime(ts) {
  if (!ts) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function formatDateOnly(ts) {
  if (!ts) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  } catch {
    return '';
  }
}

function formatContext(length) {
  if (!length) return '';
  if (length >= 1_000_000) {
    const value = length / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M`;
  }
  if (length >= 1000) return `${Math.round(length / 1000)}K`;
  return String(length);
}

function keySourceLabel(source) {
  if (source === 'stored') return '本机保存';
  if (source === 'env') return '环境变量';
  return '未配置';
}

function baseSourceLabel(source) {
  if (source === 'stored') return '自定义';
  if (source === 'env') return '环境变量';
  if (source === 'default') return '默认';
  return '未配置';
}

function setBridgePill() {
  if (!state.connected) {
    els.bridgePulse.className = 'status-pill phase-offline';
    els.bridgeStatus.textContent = '等待连接';
    return;
  }
  if (!state.bridgeOnline) {
    els.bridgePulse.className = 'status-pill phase-error';
    els.bridgeStatus.textContent = 'AI BRIDGE // 离线 · 重试中';
    return;
  }
  const phase = Object.prototype.hasOwnProperty.call(PHASE_LABELS, state.phase) ? state.phase : 'idle';
  els.bridgePulse.className = `status-pill phase-${phase}`;
  els.bridgeStatus.textContent = `AI BRIDGE // ${PHASE_LABELS[phase]}`;
}

function setBridgePhase(phase) {
  if (Object.prototype.hasOwnProperty.call(PHASE_LABELS, phase)) state.phase = phase;
  setBridgePill();
}

function renderActiveIdentity() {
  const provider = findProvider(state.activeProvider);
  const name = provider?.name || '尚未选择';
  els.activeProviderSummary.textContent = name;
  let label = '尚未选择模型';
  if (provider && state.activeModel) label = `${provider.name} · ${state.activeModel}`;
  else if (provider) label = `${provider.name} · 未选择模型`;
  els.activeModelLabel.textContent = label;
  els.activeModelLabel.title = label;
}

function renderAssistantSttProviders(a) {
  const select = els.assistantSttProviderSelect;
  if (!select) return '';
  const selected = typeof a?.sttProvider === 'string' ? a.sttProvider : '';
  const entries = [{ id: '', label: '当前厂商' }];
  for (const provider of state.providers) {
    if (provider.protocol !== 'openai') continue;
    if (!provider.keyPresent && !provider.allowNoKey && provider.id !== state.activeProvider) continue;
    entries.push({
      id: provider.id,
      label: `${provider.name}${provider.keyPresent || provider.allowNoKey ? '' : '（未配置）'}`,
    });
  }
  if (selected && !entries.some((entry) => entry.id === selected)) {
    const provider = state.providers.find((item) => item.id === selected);
    entries.push({ id: selected, label: provider ? `${provider.name}（未配置）` : selected });
  }
  const signature = JSON.stringify(entries.map((entry) => [entry.id, entry.label]));
  if (select.dataset.signature !== signature) {
    select.replaceChildren(...entries.map((entry) => {
      const option = document.createElement('option');
      option.value = entry.id;
      option.textContent = entry.label;
      return option;
    }));
    select.dataset.signature = signature;
  }
  select.value = selected;
  return selected;
}

function assistantSttProvider(a) {
  const providerId = typeof a?.sttProvider === 'string' && a.sttProvider ? a.sttProvider : state.activeProvider;
  return state.providers.find((provider) => provider.id === providerId) ?? null;
}

function assistantSttKind(provider) {
  if (!provider) return '';
  if (typeof provider.sttKind === 'string' && provider.sttKind) return provider.sttKind;
  return provider.protocol === 'openai' ? 'openai' : '';
}

function assistantSettingsNote(a) {
  const parts = [
    '神经语音由 Microsoft Edge 在线服务合成（只发送回答文本，失败时自动回退本机语音）；本机音色完全离线。',
  ];
  const sttProvider = assistantSttProvider(a);
  const sttKind = assistantSttKind(sttProvider);
  if (a?.sttEngine === 'cloud') {
    if (sttKind === 'deepseek') {
      parts.push('DeepSeek 使用官方 /v1/tools/asr，自动检测语种，无需填写转写模型。');
      parts.push('云端识别只在你主动触发后把这一句录音上传给所选转写厂商，识别完成后删除临时文件。');
      if (a?.sttReady === false && a.sttMessage) {
        parts.push(a.sttMessage);
      } else if (!sttProvider.keyPresent && !sttProvider.allowNoKey) {
        parts.push(`转写厂商「${sttProvider.name}」尚未配置 API Key / Base URL，请先保存凭据。`);
      }
    } else {
      parts.push('OpenAI 兼容协议不等于支持转写：只有厂商提供 OpenAI 兼容的 /audio/transcriptions 时才能使用，只提供文本的厂商通常会返回 404/405。');
      parts.push('云端识别只在你主动触发后把这一句录音上传给所选转写厂商，识别完成后删除临时文件；请填写该厂商实际支持的转写模型名。');
      if (a?.sttReady === false && a.sttMessage) {
        parts.push(a.sttMessage);
      } else if (!sttProvider || sttKind !== 'openai') {
        parts.push('当前厂商不是 OpenAI 兼容协议，请在“转写厂商”中另选一个已配置厂商。');
      } else if (!sttProvider.keyPresent && !sttProvider.allowNoKey) {
        parts.push(`转写厂商「${sttProvider.name}」尚未配置 API Key / Base URL，请先保存凭据。`);
      }
    }
  } else {
    parts.push('本机识别不上传音频，但准确度取决于 Windows 语音识别语言包。');
    if (a && Number(a.recognizers) === 0) parts.push('本机未检测到语音识别器：请安装 Windows 语音识别语言包，或改用云端识别。');
    const active = state.providers.find((provider) => provider.id === state.activeProvider);
    if (active && assistantSttKind(active) === 'deepseek' && (active.keyPresent || active.allowNoKey)) {
      parts.push('DeepSeek 已提供官方云端识别（/v1/tools/asr）；如本机识别不理想，可将上方“语音识别”改为“云端识别”，无需另配 Key。');
    }
  }
  if (a && a.voice === 'windows' && Number(a.voices) === 0) parts.push('本机未检测到 Windows 合成语音，请选择神经语音或安装系统语音。');
  if (a && a.edgeTtsAvailable === false && typeof a.voice === 'string' && a.voice.startsWith('edge:')) {
    parts.push('未检测到神经语音依赖 msedge-tts，朗读会自动回退本机；请重新运行 03 自动检查依赖，或执行 npm install。');
  }
  return parts.join(' ');
}

function assistantSpeechStatusText(a) {
  if (state.assistantTestingSpeech || a?.testingSpeech) return '正在试听当前音色…';
  const speech = a?.lastSpeech;
  if (!speech || typeof speech !== 'object') return '尚未朗读';
  if (speech.interrupted && speech.ok !== true) return '最近朗读：已中断';
  if (speech.ok === false) return '最近朗读失败：请检查本机语音组件与音频输出设备。';
  if (speech.ok === true && speech.engine === 'edge') return '最近朗读：Edge 神经语音';
  if (speech.ok === true && speech.fallback) {
    if (speech.fallbackReason === 'synthesis-failed') return '最近朗读：已回退本机（神经合成失败）';
    if (speech.fallbackReason === 'playback-failed') return '最近朗读：已回退本机（神经音频播放失败）';
    if (speech.fallbackReason === 'invalid-voice') return '最近朗读：已回退本机（神经音色无效）';
    if (speech.fallbackReason === 'cooldown') return '最近朗读：已回退本机（神经语音冷却中，稍后自动重试）';
    return '最近朗读：已回退本机';
  }
  if (speech.ok === true) return '最近朗读：本机 Windows 语音';
  return '正在朗读…';
}

function renderAssistant() {
  const a = state.assistant;
  const connected = state.connected && Boolean(a);
  const canEdit = connected && !state.assistantSaving;
  if (els.assistantSettingsPanel) {
    els.assistantSettingsPanel.hidden = !(connected && state.assistantSettingsOpen);
    els.assistantSettingsPanel.dataset.stt = a?.sttEngine === 'cloud' ? 'cloud' : 'local';
  }
  if (els.assistantSettingsToggle) {
    els.assistantSettingsToggle.disabled = !connected;
    els.assistantSettingsToggle.setAttribute('aria-expanded', state.assistantSettingsOpen ? 'true' : 'false');
  }
  if (els.assistantSpeechToggle) {
    els.assistantSpeechToggle.disabled = !canEdit;
    els.assistantSpeechToggle.checked = Boolean(a && a.speech);
  }
  if (els.assistantContextToggle) {
    els.assistantContextToggle.disabled = !canEdit;
    els.assistantContextToggle.checked = Boolean(a && a.desktopContext);
  }
  if (els.assistantResetButton) {
    els.assistantResetButton.disabled = !canEdit || !a || a.busy === true || !(Number(a.historyMessages) > 0);
  }
  if (els.assistantVoiceTestButton) {
    els.assistantVoiceTestButton.disabled = !canEdit
      || !a
      || !a.voiceReady
      || a.busy === true
      || a.testingSpeech === true
      || state.assistantTestingSpeech;
  }
  if (els.assistantSpeechStatus) {
    els.assistantSpeechStatus.textContent = assistantSpeechStatusText(a);
  }
  const setSelect = (element, value) => {
    if (!element) return;
    element.disabled = !canEdit;
    if (typeof value === 'string') element.value = value;
  };
  setSelect(els.assistantVoiceSelect, a?.voice || 'edge:zh-CN-XiaoxiaoNeural');
  setSelect(els.assistantPersonaSelect, a?.persona || 'warm');
  setSelect(els.assistantSttEngineSelect, a?.sttEngine === 'cloud' ? 'cloud' : 'local');
  const sttKind = a?.sttEngine === 'cloud' ? assistantSttKind(assistantSttProvider(a)) : '';
  setSelect(els.assistantSttLanguageSelect, a?.sttLanguage || 'auto');
  if (els.assistantSttLanguageSelect) {
    els.assistantSttLanguageSelect.disabled = !canEdit || sttKind === 'deepseek';
    els.assistantSttLanguageSelect.title = sttKind === 'deepseek' ? 'DeepSeek ASR 自动检测语种；此设置仅在 OpenAI 兼容转写时生效。' : '';
  }
  if (els.assistantSttLanguageLabel) {
    els.assistantSttLanguageLabel.textContent = sttKind === 'deepseek' ? '识别语言（DeepSeek 自动检测）' : '识别语言';
  }
  if (els.assistantSttProviderSelect) {
    els.assistantSttProviderSelect.disabled = !canEdit;
    renderAssistantSttProviders(a);
  }
  if (els.assistantSttModelInput) {
    els.assistantSttModelInput.disabled = !canEdit || sttKind === 'deepseek';
    if (document.activeElement !== els.assistantSttModelInput) {
      els.assistantSttModelInput.value = sttKind === 'deepseek' ? '' : (a?.sttModel || '');
    }
    els.assistantSttModelInput.placeholder = sttKind === 'deepseek' ? 'DeepSeek 自动识别，无需模型' : '如 whisper-1 / gpt-4o-transcribe';
  }
  if (els.assistantSttModelLabel) {
    els.assistantSttModelLabel.textContent = sttKind === 'deepseek' ? '转写模型（DeepSeek 无需填写）' : '转写模型';
  }
  if (els.assistantSettingsNote) els.assistantSettingsNote.textContent = assistantSettingsNote(a);

  let label = '未启用';
  let className = 'tag';
  let hint = 'HUD 顶部 AI 按钮';
  if (a) {
    if (!a.enabled) {
      label = '未启用';
      hint = '使用 03 完整功能启动器';
    } else if (!a.voiceReady) {
      label = a.error ? '语音不可用' : '启动中';
      className = 'tag warn';
      hint = a.error || '等待本机语音组件';
    } else if (state.phase === 'listening') {
      label = '正在聆听';
      className = 'tag accent';
    } else if (state.phase === 'thinking' || state.phase === 'answering') {
      label = '思考中';
      className = 'tag accent';
    } else if (state.phase === 'speaking') {
      label = '正在播报';
      className = 'tag accent';
    } else if (state.phase === 'error') {
      label = '语音错误';
      className = 'tag warn';
    } else {
      label = '语音待命';
      className = 'tag accent';
    }
    if (a.voiceReady && a.hotkey) {
      hint = `${a.hotkey}${a.hotkeyRegistered ? '' : '（托盘）'} · HUD AI`;
    }
  }
  if (els.assistantVoiceState) {
    els.assistantVoiceState.className = className;
    els.assistantVoiceState.textContent = label;
    els.assistantVoiceState.title = a?.error || '';
  }
  if (els.assistantHint) {
    els.assistantHint.textContent = hint;
    els.assistantHint.title = a?.error || '';
  }
}

async function saveAssistantSettings(patch) {
  if (!state.connected || !state.assistant || state.assistantSaving) return;
  const previous = state.assistant;
  state.assistantSaving = true;
  state.assistant = { ...previous, ...patch };
  renderAssistant();
  try {
    const data = await api('/api/assistant/settings', { method: 'POST', body: patch });
    if (data && data.assistant && typeof data.assistant === 'object') state.assistant = data.assistant;
    showToast('桌面助手设置已保存');
  } catch (err) {
    state.assistant = previous;
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.assistantSaving = false;
    renderAssistant();
  }
}

async function resetAssistantConversation() {
  if (!state.connected || !state.assistant || state.assistantSaving) return;
  state.assistantSaving = true;
  setButtonBusy(els.assistantResetButton, true);
  renderAssistant();
  try {
    const data = await api('/api/assistant/reset', { method: 'POST', body: {} });
    if (data && data.assistant && typeof data.assistant === 'object') state.assistant = data.assistant;
    showToast('桌面语音上下文已清空');
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.assistantSaving = false;
    setButtonBusy(els.assistantResetButton, false);
    renderAssistant();
  }
}

async function testAssistantSpeech() {
  if (!state.connected || !state.assistant || state.assistantTestingSpeech) return;
  if (!state.assistant.voiceReady || state.assistant.busy) {
    showToast('当前有语音或对话正在进行，请稍后再试听', 'error');
    return;
  }
  state.assistantTestingSpeech = true;
  setButtonBusy(els.assistantVoiceTestButton, true);
  renderAssistant();
  try {
    const data = await api('/api/assistant/test-speech', { method: 'POST', body: {} });
    if (data && data.assistant && typeof data.assistant === 'object') state.assistant = data.assistant;
    const speech = state.assistant && state.assistant.lastSpeech;
    showToast(
      speech && speech.fallback ? '神经语音不可用，本次已用本机音色试听' : '试听完成',
      speech && speech.fallback ? 'warn' : 'info',
    );
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.assistantTestingSpeech = false;
    setButtonBusy(els.assistantVoiceTestButton, false);
    renderAssistant();
  }
}

function providerListSignature() {
  return JSON.stringify({
    activeProvider: state.activeProvider,
    selected: state.selectedProviderId,
    query: state.providerSearch,
    providers: state.providers.map((p) => ({
      id: p.id, name: p.name, region: p.region, keySource: p.keySource, keyPresent: p.keyPresent,
      modelCount: p.modelCount, refreshing: p.refreshing, error: p.error, allowNoKey: p.allowNoKey,
    })),
  });
}

function createProviderItem(provider) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'provider-item';
  if (provider.id === state.selectedProviderId) button.classList.add('selected');
  button.dataset.provider = provider.id;
  button.setAttribute('role', 'listitem');
  button.setAttribute('aria-pressed', provider.id === state.selectedProviderId ? 'true' : 'false');
  button.title = `${provider.name} · ${keySourceLabel(provider.keySource)}${provider.keyPresent ? ` (${provider.keyMask})` : ''}`;

  const dot = document.createElement('span');
  dot.className = 'provider-dot';
  if (provider.refreshing) dot.classList.add('env');
  else if (provider.error && !provider.modelCount) dot.classList.add('error');
  else if (provider.keySource === 'stored') dot.classList.add('ok');
  else if (provider.keySource === 'env') dot.classList.add('env');
  else if (provider.allowNoKey) dot.classList.add('ok');
  dot.setAttribute('aria-hidden', 'true');
  button.appendChild(dot);

  const copy = document.createElement('span');
  copy.className = 'provider-copy';
  const name = document.createElement('span');
  name.className = 'provider-name';
  name.textContent = provider.name;
  const meta = document.createElement('span');
  meta.className = 'provider-meta';
  if (provider.refreshing) meta.textContent = `${provider.region} · 刷新中…`;
  else if (provider.error && !provider.modelCount) meta.textContent = `${provider.region} · 需要检查配置`;
  else meta.textContent = `${provider.region} · ${provider.modelCount} 个模型`;
  copy.append(name, meta);
  button.appendChild(copy);

  let badgeText = '';
  let badgeClass = 'provider-badge';
  if (provider.refreshing) { badgeText = '刷新中'; badgeClass += ' busy'; }
  else if (provider.error) { badgeText = '异常'; badgeClass += ' error'; }
  else if (provider.id === state.activeProvider) { badgeText = '当前'; }
  else if (!provider.keyPresent && !provider.allowNoKey) { badgeText = '未配置'; badgeClass += ' muted'; }
  if (badgeText) {
    const badge = document.createElement('span');
    badge.className = badgeClass;
    badge.textContent = badgeText;
    button.appendChild(badge);
  }
  return button;
}

function renderProviderList(force = false) {
  const signature = providerListSignature();
  if (!force && signature === state.providerListSignature) return;
  state.providerListSignature = signature;

  const query = state.providerSearch.trim().toLowerCase();
  const filtered = state.providers.filter((p) => {
    if (!query) return true;
    return [p.id, p.name, p.region, p.note].some((value) => String(value ?? '').toLowerCase().includes(query));
  });
  els.providerList.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'provider-list-empty';
    empty.textContent = state.providers.length ? '没有匹配的厂商' : '暂无厂商数据';
    els.providerList.appendChild(empty);
  } else {
    for (const provider of filtered) els.providerList.appendChild(createProviderItem(provider));
  }
  els.providerCount.textContent = `${filtered.length} / ${state.providers.length} 个厂商 · 当前 ${state.activeProvider || '未选择'}`;
}

function applyActiveTag() {
  els.providerActiveTag.hidden = state.selectedProviderId !== state.activeProvider;
}

function renderProviderDetail(provider) {
  els.providerEmpty.hidden = true;
  els.providerDetail.hidden = false;
  els.providerMeta.textContent = `PROVIDER // ${provider.id.toUpperCase()} · ${String(provider.region || '').toUpperCase()}`;
  els.providerName.textContent = provider.name;
  els.providerNote.textContent = provider.note || '';
  const docsUrl = typeof provider.docsUrl === 'string' && /^https:\/\//i.test(provider.docsUrl) ? provider.docsUrl : '';
  if (docsUrl) {
    els.providerDocs.href = docsUrl;
    els.providerDocs.hidden = false;
  } else {
    els.providerDocs.removeAttribute('href');
    els.providerDocs.hidden = true;
  }
  els.providerRegion.textContent = provider.region || '—';
  els.providerProtocol.textContent = PROTOCOL_LABELS[provider.protocol] || provider.protocol || '—';
  applyActiveTag();
  els.providerRefreshTag.hidden = !provider.refreshing;

  const locked = state.streaming;
  els.providerRefreshTag.textContent = '刷新中';

  /* Credentials */
  const keyStateText = provider.keyPresent
    ? `${keySourceLabel(provider.keySource)}${provider.keyMask ? ` · ${provider.keyMask}` : ''}`
    : '未配置';
  els.keyState.textContent = keyStateText;
  els.keyInput.value = '';
  if (provider.keySource === 'env' && provider.envKeyName) {
    els.keyInput.placeholder = `当前来自环境变量 ${provider.envKeyName}；留空保持`;
    els.keyHint.textContent = `正在读取环境变量 ${provider.envKeyName}。在本页保存新的密钥后，本机保存的值优先；清除后若环境变量仍在，会回退到它。`;
  } else if (provider.keySource === 'stored') {
    els.keyInput.placeholder = '已保存在本机；输入新值可替换';
    els.keyHint.textContent = `密钥只保存在本机当前用户的数据目录，并通过回环连接发送给本机 AI Bridge。页面和壁纸都不会收到完整密钥。支持环境变量：${provider.envKeys.join('、') || '无'}。`;
  } else if (provider.allowNoKey) {
    els.keyInput.placeholder = '可选：该厂商允许无 API Key';
    els.keyHint.textContent = '这个接入允许无 API Key（例如本机 Ollama 或自建的 OpenAI 兼容服务）。如该服务需要鉴权，可在此保存 Key。';
  } else {
    els.keyInput.placeholder = '输入 API Key';
    els.keyHint.textContent = `保存后会自动刷新该厂商的模型列表。也可通过环境变量 ${provider.envKeys.join(' 或 ') || '（无）'} 提供；本机保存的值优先。`;
  }
  els.keyInput.disabled = locked;
  els.saveKeyButton.disabled = locked;
  els.clearKeyButton.hidden = !provider.storedKeyPresent;
  els.clearKeyButton.disabled = locked;

  /* Base URL */
  els.baseInput.value = provider.baseUrl || '';
  let baseHint = '';
  if (provider.baseUrlSource === 'stored') baseHint = '正在使用本页自定义的 Base URL。点击「恢复默认」可回退到环境变量或官方端点。';
  else if (provider.baseUrlSource === 'env') baseHint = `来自环境变量 ${provider.envBaseName || '（Base URL）'}。保存新地址会覆盖它。`;
  else if (provider.baseUrlSource === 'default') baseHint = '正在使用官方默认端点。支持 OpenAI 兼容协议的服务也可以填入这里。';
  else baseHint = provider.id === 'custom' ? '请填写完整的 OpenAI 兼容服务地址，例如 https://your-gateway.example/v1。' : '尚未配置 Base URL。';
  els.baseState.textContent = baseSourceLabel(provider.baseUrlSource);
  els.baseHint.textContent = baseHint;
  els.baseInput.disabled = locked || !provider.editableBaseUrl;
  els.saveBaseButton.disabled = locked || !provider.editableBaseUrl;
  els.resetBaseButton.hidden = !provider.storedBaseUrl;
  els.resetBaseButton.disabled = locked;

  /* Catalogue status */
  els.providerError.hidden = !provider.error;
  els.providerError.textContent = provider.error
    ? `刷新失败：${provider.error}${provider.modelCount ? '（已保留上次成功获取的列表）' : ''}`
    : '';

  let meta = '';
  if (provider.refreshing) meta = provider.modelCount ? `正在刷新… 当前缓存 ${provider.modelCount} 个模型` : '正在从厂商 API 获取模型列表…';
  else if (provider.updatedAt) meta = `更新于 ${formatTime(provider.updatedAt)} · ${provider.modelCount} 个模型`;
  else if (provider.lastAttemptAt) meta = `上次尝试 ${formatTime(provider.lastAttemptAt)} · 尚未成功获取`;
  else if (!provider.keyPresent && !provider.allowNoKey) meta = '尚未配置 API Key；保存密钥后自动刷新';
  else meta = '尚未刷新';
  els.modelMeta.textContent = meta;
  setButtonBusy(els.refreshProviderButton, provider.refreshing);
  els.refreshProviderButton.disabled = provider.refreshing;

  els.modelSearch.value = state.modelSearch;
  els.chatOnlyToggle.checked = state.chatOnly;
  renderModelList(provider);
}

function renderProviderDetailIfNeeded(force = false) {
  const provider = findProvider(state.selectedProviderId);
  if (!provider) {
    els.providerDetail.hidden = true;
    els.providerEmpty.hidden = false;
    state.detailSignature = '';
    return;
  }
  const signature = JSON.stringify({
    provider,
    activeProvider: state.activeProvider,
    activeModel: state.activeModel,
    streaming: state.streaming,
  });
  if (!force && signature === state.detailSignature) return;
  if (!force && state.formDirty) return;
  renderProviderDetail(provider);
  state.detailSignature = signature;
}

function renderModelList(provider) {
  if (!provider) {
    els.modelList.replaceChildren();
    return;
  }
  const query = state.modelSearch.trim().toLowerCase();
  const all = Array.isArray(provider.models) ? provider.models : [];
  const filtered = all.filter((model) => {
    if (state.chatOnly && model.kind !== 'chat') return false;
    if (!query) return true;
    return String(model.id || '').toLowerCase().includes(query)
      || String(model.name || '').toLowerCase().includes(query);
  });
  const shown = filtered.slice(0, MAX_RENDERED_MODELS);
  const latestChat = all.find((model) => model.kind === 'chat' && typeof model.created === 'number')?.id ?? null;
  const locked = state.streaming || provider.refreshing || state.mutating;

  els.modelList.replaceChildren();
  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'model-empty';
    if (provider.refreshing) empty.textContent = '正在从厂商获取当前可用模型…';
    else if (!all.length && provider.error) empty.textContent = '暂无可显示的模型。请先检查上方错误并重新刷新。';
    else if (!all.length) empty.textContent = provider.keyPresent || provider.allowNoKey ? '尚无可用模型，点击「刷新列表」从厂商获取。' : '先保存 API Key 或配置 Base URL，再刷新模型列表。';
    else empty.textContent = '当前筛选条件下没有模型。';
    els.modelList.appendChild(empty);
  } else {
    for (const model of shown) {
      const current = provider.id === state.activeProvider && model.id === state.activeModel;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `model-row${current ? ' current' : ''}`;
      button.dataset.model = model.id;
      button.disabled = model.kind !== 'chat' || locked || current;
      const metaParts = [];
      if (model.kind === 'chat' && model.contextLength) metaParts.push(`CTX ${formatContext(model.contextLength)}`);
      if (model.created) metaParts.push(formatDateOnly(model.created));
      button.title = `${model.id}\n${KIND_LABELS[model.kind] || model.kind}${model.kind === 'chat' ? '' : ' · 仅可作为对话模型以外的模型，不在此处选用'}`;

      const main = document.createElement('span');
      main.className = 'model-main';
      const name = document.createElement('span');
      name.className = 'model-name';
      name.textContent = model.name || model.id;
      const id = document.createElement('span');
      id.className = 'model-id';
      id.textContent = model.id;
      main.appendChild(name);
      if ((model.name || model.id) !== model.id) main.appendChild(id);
      button.appendChild(main);

      const side = document.createElement('span');
      side.className = 'model-side';
      if (current) {
        const badge = document.createElement('span');
        badge.className = 'model-current';
        badge.textContent = '当前';
        side.appendChild(badge);
      }
      if (model.id === latestChat) {
        const badge = document.createElement('span');
        badge.className = 'model-latest';
        badge.textContent = '最新';
        side.appendChild(badge);
      }
      if (model.kind !== 'chat') {
        const kind = document.createElement('span');
        kind.className = 'model-kind nonchat';
        kind.textContent = KIND_LABELS[model.kind] || model.kind;
        side.appendChild(kind);
      }
      if (metaParts.length) {
        const meta = document.createElement('span');
        meta.className = 'model-meta';
        meta.textContent = metaParts.join(' · ');
        side.appendChild(meta);
      }
      button.appendChild(side);
      els.modelList.appendChild(button);
    }
  }
  const total = all.length;
  const clipped = filtered.length > shown.length;
  els.modelShown.textContent = clipped
    ? `显示前 ${MAX_RENDERED_MODELS} / 共 ${filtered.length} 个（全部 ${total}）`
    : `${filtered.length} / ${total} 个模型`;
}

function updateControls() {
  const ready = isActiveReady();
  const inputText = els.messageInput.value.trim();
  const canSend = state.connected && !state.streaming && !state.recognizing && !state.mutating
    && ready && inputText.length > 0;
  els.sendButton.disabled = !canSend;
  els.stopButton.hidden = !state.streaming;
  els.stopButton.disabled = state.stopping;
  els.stopButton.textContent = state.stopping ? '正在停止…' : '停止生成';
  els.messageInput.disabled = !state.connected;
  els.messageInput.placeholder = !state.connected
    ? '请先连接本地 AI Bridge…'
    : ready ? '输入消息… Enter 发送，Shift+Enter 换行' : '请先在左侧选择厂商与模型…';
  els.newChatButton.disabled = state.streaming;
  if (els.actionsToggle) els.actionsToggle.disabled = !state.connected;
  els.ttsToggle.checked = state.ttsEnabled;
  els.ttsToggle.disabled = !ttsSupported || state.streaming;
  els.voiceLang.value = state.voiceLang;
  els.voiceLang.disabled = state.recognizing;
  els.micButton.disabled = !RecognitionCtor || state.streaming || !ready || state.mutating || state.speaking;
  els.micButton.setAttribute('aria-pressed', state.recognizing ? 'true' : 'false');
  els.micButton.textContent = state.recognizing ? '取消聆听' : '语音输入';
  els.micButton.title = !RecognitionCtor
    ? '当前浏览器不支持语音识别，请使用文本输入'
    : state.recognizing ? '取消本次语音输入' : '使用浏览器语音识别输入';
  els.stopSpeechButton.hidden = !state.speaking;
  els.refreshAllButton.disabled = state.mutating || state.providers.length === 0;
  els.chatEmptyHint.textContent = ready
    ? '对话只发送你在这里输入的文字；回复会同步成 HUD 状态。'
    : '先在左侧选择厂商与模型。对话只发送你在这里输入的文字。';
  setButtonBusy(els.refreshAllButton, state.mutating && state.refreshMode === 'all');
}

function applySnapshot(data, { forceDetail = false } = {}) {
  if (!data || !Array.isArray(data.providers)) return;
  state.providers = data.providers;
  if (data.assistant && typeof data.assistant === 'object' && !state.assistantSaving) {
    state.assistant = data.assistant;
  }
  state.activeProvider = typeof data.activeProvider === 'string' ? data.activeProvider : '';
  state.activeModel = typeof data.activeModel === 'string' ? data.activeModel : '';
  state.activeProviderName = typeof data.activeProviderName === 'string' ? data.activeProviderName : '';
  if (Number.isFinite(data.refreshIntervalMs)) state.refreshIntervalMs = data.refreshIntervalMs;
  if (!state.streaming && !state.recognizing && !state.speaking) {
    if (typeof data.phase === 'string' && PHASE_LABELS[data.phase]) state.phase = data.phase;
  }
  if (!findProvider(state.selectedProviderId)) {
    const preferred = findProvider(state.activeProvider) ? state.activeProvider : state.providers[0]?.id ?? '';
    state.selectedProviderId = preferred;
    state.detailSignature = '';
    state.modelSearch = '';
    state.formDirty = false;
  }
  renderProviderList();
  renderActiveIdentity();
  renderAssistant();
  renderProviderDetailIfNeeded(forceDetail);
  updateControls();
  setBridgePill();
}

function resetFormState() {
  state.formDirty = false;
  els.keyInput.value = '';
  const provider = findProvider(state.selectedProviderId);
  if (provider) els.baseInput.value = provider.baseUrl || '';
}

function selectProvider(id) {
  if (!findProvider(id)) return;
  if (state.selectedProviderId === id && state.detailSignature) return;
  state.selectedProviderId = id;
  state.detailSignature = '';
  state.modelSearch = '';
  state.formDirty = false;
  els.modelSearch.value = '';
  renderProviderList(true);
  renderProviderDetailIfNeeded(true);
  updateControls();
}

function syncFormDirty() {
  const provider = findProvider(state.selectedProviderId);
  if (!provider) { state.formDirty = false; return; }
  state.formDirty = Boolean(els.keyInput.value.trim())
    || els.baseInput.value.trim() !== String(provider.baseUrl || '').trim();
}

/* ------------------------------------------------------------------ */
/* Connect / lock                                                      */
/* ------------------------------------------------------------------ */

function cancelRecognition({ post = false } = {}) {
  if (!state.recognition) return;
  state.recognitionAbort = true;
  try { state.recognition.abort(); } catch { /* ignore */ }
  if (post) void postPresence('idle');
}

function cancelSpeech({ presence = 'none' } = {}) {
  const wasSpeaking = state.speaking;
  state.speakToken += 1;
  state.speaking = false;
  if (ttsSupported) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
  setVoiceStatus('');
  if (presence === 'idle' && state.connected) {
    state.phase = 'idle';
    setBridgePill();
    void postPresence('idle');
  } else if (presence === 'done' && wasSpeaking && state.connected) {
    void postPresence('done');
  }
  updateControls();
}

function resetConsoleState() {
  state.providers = [];
  state.activeProvider = '';
  state.activeModel = '';
  state.activeProviderName = '';
  state.selectedProviderId = '';
  state.detailSignature = '';
  state.providerListSignature = '';
  state.formDirty = false;
  state.assistant = null;
  state.assistantSaving = false;
  state.assistantSettingsOpen = false;
  state.messages = [];
  state.streaming = false;
  state.stopping = false;
  state.controller = null;
  state.mutating = false;
  state.recognizing = false;
  state.recognition = null;
  state.recognitionAbort = false;
  state.recognitionError = '';
  state.recognitionHeard = false;
  state.recognitionFinal = '';
  state.recognitionPrefix = '';
  state.speaking = false;
  state.speakToken += 1;
  state.phase = 'idle';
  state.bridgeOnline = false;
  showChatError('');
  showGateError('');
  els.messageList.replaceChildren();
  els.chatEmpty.hidden = false;
  els.voiceStatus.hidden = true;
  els.modelList.replaceChildren();
  els.providerList.replaceChildren();
  els.providerDetail.hidden = true;
  els.providerEmpty.hidden = false;
  els.providerCount.textContent = '';
  renderAssistant();
}

function lockConsole(message = '') {
  if (state.controller) {
    try { state.controller.abort(); } catch { /* ignore */ }
  }
  cancelRecognition({ post: false });
  cancelSpeech({ presence: 'none' });
  state.streaming = false;
  state.stopping = false;
  state.controller = null;
  state.connected = false;
  state.bridgeOnline = false;
  state.token = '';
  state.assistantSettingsOpen = false;
  setSessionToken('');
  els.console.hidden = true;
  els.gate.hidden = false;
  els.tokenInput.value = '';
  showGateError(message || '本地令牌无效或已失效，请重新输入。');
  setBridgePill();
  els.bridgeStatus.textContent = '需要本地令牌';
  updateControls();
  renderAssistant();
  setTimeout(() => { try { els.tokenInput.focus(); } catch { /* ignore */ } }, 30);
}

async function connectWithToken(rawToken, { announce = false } = {}) {
  const token = String(rawToken ?? '').trim();
  if (!token) {
    showGateError('请输入伴侣窗口打印的共享令牌。');
    els.tokenInput.focus();
    return false;
  }
  state.token = token;
  setButtonBusy(els.unlockButton, true);
  els.unlockButton.setAttribute('aria-busy', 'true');
  els.unlockButton.disabled = true;
  showGateError('');
  try {
    const data = await api('/api/providers', { silentAuth: true });
    setSessionToken(token);
    state.connected = true;
    state.bridgeOnline = true;
    state.phase = typeof data.phase === 'string' && PHASE_LABELS[data.phase] ? data.phase : 'idle';
    els.gate.hidden = true;
    els.console.hidden = false;
    els.tokenInput.value = '';
    applySnapshot(data);
    resetFormState();
    updateControls();
    setBridgePill();
    void loadActions();
    if (window.location.hash === '#actions') openActions();
    if (announce) showToast('已连接本地 AI Bridge');
    return true;
  } catch (err) {
    state.token = '';
    setSessionToken('');
    state.connected = false;
    if (err instanceof ApiError && err.status === 401) {
      showGateError('令牌无效或已失效，请重新输入伴侣窗口打印的共享令牌。');
    } else {
      showGateError(formatMessage(err.message));
    }
    return false;
  } finally {
    setButtonBusy(els.unlockButton, false);
    els.unlockButton.removeAttribute('aria-busy');
    els.unlockButton.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Provider actions                                                    */
/* ------------------------------------------------------------------ */

async function refreshProviderById(id, button) {
  if (state.mutating || state.streaming) return;
  if (!findProvider(id)) return;
  state.mutating = true;
  state.refreshMode = 'one';
  setButtonBusy(button, true);
  updateControls();
  try {
    const data = await api('/api/refresh', { method: 'POST', body: { provider: id } });
    state.mutating = false;
    state.refreshMode = '';
    applySnapshot(data);
    const updated = findProvider(id);
    if (updated?.error) showToast(`${updated.name} 刷新失败：${updated.error}`, 'warn');
    else if (updated) showToast(`${updated.name} 模型列表已刷新（${updated.modelCount} 个模型）`);
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    state.refreshMode = '';
    setButtonBusy(button, false);
    updateControls();
    renderProviderDetailIfNeeded();
  }
}

async function refreshAllProviders() {
  if (state.mutating || state.streaming) return;
  state.mutating = true;
  state.refreshMode = 'all';
  updateControls();
  try {
    const data = await api('/api/refresh', { method: 'POST', body: {} });
    state.mutating = false;
    state.refreshMode = '';
    applySnapshot(data);
    showToast('已刷新所有已配置厂商的模型列表');
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    state.refreshMode = '';
    updateControls();
    renderProviderDetailIfNeeded();
  }
}

async function saveProviderKey() {
  if (state.mutating || state.streaming) return;
  const provider = findProvider(state.selectedProviderId);
  if (!provider) return;
  const value = els.keyInput.value.trim();
  if (!value) {
    showToast('请输入要保存的 API Key。', 'warn');
    els.keyInput.focus();
    return;
  }
  state.mutating = true;
  setButtonBusy(els.saveKeyButton, true);
  updateControls();
  try {
    const data = await api(`/api/providers/${encodeURIComponent(provider.id)}`, { method: 'POST', body: { apiKey: value } });
    state.mutating = false;
    state.formDirty = false;
    els.keyInput.value = '';
    state.detailSignature = '';
    applySnapshot(data, { forceDetail: true });
    const updated = findProvider(provider.id);
    if (updated?.error) showToast(`密钥已保存，但模型列表刷新失败：${updated.error}`, 'warn');
    else showToast(`${provider.name} 的 API Key 已保存在本机；模型列表已刷新`);
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    setButtonBusy(els.saveKeyButton, false);
    updateControls();
  }
}

async function clearProviderKey() {
  if (state.mutating || state.streaming) return;
  const provider = findProvider(state.selectedProviderId);
  if (!provider || !provider.storedKeyPresent) return;
  if (!window.confirm(`清除本机保存的 ${provider.name} API Key？环境变量（若存在）不会被修改。`)) return;
  state.mutating = true;
  setButtonBusy(els.clearKeyButton, true);
  updateControls();
  try {
    const data = await api(`/api/providers/${encodeURIComponent(provider.id)}`, { method: 'POST', body: { clearKey: true } });
    state.mutating = false;
    state.formDirty = false;
    els.keyInput.value = '';
    state.detailSignature = '';
    applySnapshot(data, { forceDetail: true });
    showToast('已清除本机保存的 API Key。');
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    setButtonBusy(els.clearKeyButton, false);
    updateControls();
  }
}

async function saveProviderBase() {
  if (state.mutating || state.streaming) return;
  const provider = findProvider(state.selectedProviderId);
  if (!provider) return;
  const value = els.baseInput.value.trim();
  state.mutating = true;
  setButtonBusy(els.saveBaseButton, true);
  updateControls();
  try {
    const data = await api(`/api/providers/${encodeURIComponent(provider.id)}`, { method: 'POST', body: { baseUrl: value } });
    state.mutating = false;
    state.formDirty = false;
    state.detailSignature = '';
    applySnapshot(data, { forceDetail: true });
    const updated = findProvider(provider.id);
    if (updated?.error && value) showToast(`Base URL 已保存，但连接测试失败：${updated.error}`, 'warn');
    else showToast('Base URL 已保存并应用到本机厂商配置。');
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    setButtonBusy(els.saveBaseButton, false);
    updateControls();
  }
}

async function resetProviderBase() {
  if (state.mutating || state.streaming) return;
  const provider = findProvider(state.selectedProviderId);
  if (!provider || !provider.storedBaseUrl) return;
  state.mutating = true;
  setButtonBusy(els.resetBaseButton, true);
  updateControls();
  try {
    const data = await api(`/api/providers/${encodeURIComponent(provider.id)}`, { method: 'POST', body: { clearBaseUrl: true } });
    state.mutating = false;
    state.formDirty = false;
    els.keyInput.value = '';
    state.detailSignature = '';
    applySnapshot(data, { forceDetail: true });
    showToast('已恢复为环境变量或官方默认 Base URL。');
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    setButtonBusy(els.resetBaseButton, false);
    updateControls();
  }
}

async function chooseModel(modelId) {
  if (state.streaming || state.mutating) return;
  const provider = findProvider(state.selectedProviderId);
  if (!provider) return;
  const model = provider.models.find((m) => m.id === modelId);
  if (!model || model.kind !== 'chat') return;
  if (provider.id === state.activeProvider && modelId === state.activeModel) return;
  state.mutating = true;
  const scroll = els.modelList.scrollTop;
  renderModelList(provider);
  updateControls();
  try {
    const data = await api('/api/active', { method: 'POST', body: { provider: provider.id, model: modelId } });
    state.mutating = false;
    state.detailSignature = '';
    applySnapshot(data);
    els.modelList.scrollTop = scroll;
    showToast(`当前模型已切换为 ${modelId}`);
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) showToast(err.message, 'error');
  } finally {
    state.mutating = false;
    const current = findProvider(state.selectedProviderId);
    renderModelList(current);
    renderProviderDetailIfNeeded();
    updateControls();
  }
}

/* ------------------------------------------------------------------ */
/* Chat rendering                                                      */
/* ------------------------------------------------------------------ */

function messageBodyText(message) {
  if (message.content) return message.content;
  if (message.role === 'assistant') {
    if (message.pending) return '正在思考…';
    if (message.error) return '没有收到回答。';
    if (message.incomplete) return '（空回答）';
  }
  return '';
}

function messageStateText(message) {
  if (message.role !== 'assistant') return '';
  if (message.pending) return 'STREAMING';
  if (message.error) return '生成失败';
  if (message.stopped) return '已停止';
  if (message.truncated) return '已截断';
  if (message.incomplete) return '未完成';
  return '';
}

function createMessageElement(message) {
  const article = document.createElement('article');
  article.className = `msg msg-${message.role}`;
  if (message.pending) article.classList.add('pending');
  if (message.error) article.classList.add('error');
  article.dataset.id = String(message.id);

  const head = document.createElement('div');
  head.className = 'msg-head';
  const role = document.createElement('span');
  role.className = 'msg-role';
  role.textContent = message.role === 'user' ? 'USER // 你' : 'ORBITAL // 回答';
  const time = document.createElement('time');
  time.className = 'msg-time';
  time.dateTime = new Date(message.ts).toISOString();
  time.textContent = formatTime(message.ts);
  head.append(role, time);

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.textContent = messageBodyText(message);

  article.append(head, body);
  const stateText = messageStateText(message);
  if (stateText) {
    const footer = document.createElement('div');
    footer.className = `msg-state${message.error ? ' msg-error' : ''}`;
    footer.textContent = stateText;
    article.appendChild(footer);
  }
  return article;
}

function renderMessages({ scroll = false } = {}) {
  els.messageList.replaceChildren();
  if (!state.messages.length) {
    els.chatEmpty.hidden = false;
    if (scroll) els.chatMessages.scrollTop = 0;
    return;
  }
  els.chatEmpty.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const message of state.messages) fragment.appendChild(createMessageElement(message));
  els.messageList.appendChild(fragment);
  if (scroll) {
    state.stickToBottom = true;
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  }
}

function updateMessageElement(message) {
  const article = els.messageList.querySelector(`.msg[data-id="${message.id}"]`);
  if (!article) return;
  const body = article.querySelector('.msg-body');
  if (body) body.textContent = messageBodyText(message);
  article.classList.toggle('pending', Boolean(message.pending));
  article.classList.toggle('error', Boolean(message.error));
  let footer = article.querySelector('.msg-state');
  const stateText = messageStateText(message);
  if (stateText) {
    if (!footer) {
      footer = document.createElement('div');
      article.appendChild(footer);
    }
    footer.className = `msg-state${message.error ? ' msg-error' : ''}`;
    footer.textContent = stateText;
  } else if (footer) {
    footer.remove();
  }
  if (state.stickToBottom) els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
}

function buildHistory() {
  const eligible = state.messages.filter((message) => (
    (message.role === 'user' || message.role === 'assistant')
    && !message.pending
    && !message.incomplete
    && typeof message.content === 'string'
    && message.content.trim()
  ));
  const out = [];
  let total = 0;
  for (let i = eligible.length - 1; i >= 0 && out.length < MAX_MESSAGES; i -= 1) {
    const content = eligible[i].content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (total + content.length > MAX_TOTAL_CHARS) break;
    out.unshift({ role: eligible[i].role, content });
    total += content.length;
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

function clearChatError() {
  showChatError('');
}

async function sendMessage(textOverride) {
  if (state.streaming) return;
  if (state.recognizing) {
    showToast('语音输入仍在进行，请先结束或取消。', 'warn');
    return;
  }
  if (!isActiveReady()) {
    showChatError('请先在左侧选择有可用凭证的厂商和文本对话模型，再发送消息。');
    updateControls();
    return;
  }
  const raw = String(textOverride ?? els.messageInput.value).trim();
  if (!raw) {
    updateControls();
    return;
  }
  if (raw.length > MAX_MESSAGE_CHARS) {
    showChatError(`单条消息最多 ${MAX_MESSAGE_CHARS} 字符，请缩短后再发送。`);
    return;
  }
  if (state.mutating) return;
  cancelSpeech({ presence: 'none' });
  clearChatError();

  const userMessage = {
    id: ++state.msgSeq,
    role: 'user',
    content: raw,
    ts: Date.now(),
    pending: false,
    incomplete: false,
  };
  state.messages.push(userMessage);
  const history = buildHistory();
  const assistant = {
    id: ++state.msgSeq,
    role: 'assistant',
    content: '',
    ts: Date.now(),
    pending: true,
    incomplete: false,
    stopped: false,
    truncated: false,
    error: false,
  };
  state.messages.push(assistant);
  while (state.messages.length > 140) state.messages.shift();

  els.messageInput.value = '';
  state.streaming = true;
  state.stopping = false;
  state.controller = new AbortController();
  state.phase = 'thinking';
  state.stickToBottom = true;
  setBridgePill();
  updateControls();
  renderMessages({ scroll: true });
  renderProviderDetailIfNeeded();

  let terminalType = '';
  let terminalPayload = null;
  let errorMessage = '';
  let completed = false;

  const handleEvent = (event) => {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'delta' && typeof event.text === 'string') {
      if (state.phase !== 'answering') {
        state.phase = 'answering';
        setBridgePill();
      }
      assistant.content += event.text;
      updateMessageElement(assistant);
    } else if (event.type === 'done') {
      if (typeof event.text === 'string') assistant.content = event.text;
      terminalType = 'done';
      terminalPayload = event;
      completed = true;
    } else if (event.type === 'error') {
      if (typeof event.text === 'string') assistant.content = event.text;
      terminalType = 'error';
      terminalPayload = event;
      completed = true;
    }
  };

  try {
    let response;
    try {
      response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'X-CLT-AI-Token': state.token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ messages: history }),
        signal: state.controller.signal,
        cache: 'no-store',
      });
    } catch (err) {
      if (isAbort(err)) throw err;
      throw new ApiError('无法连接本地 AI Bridge，请确认伴侣仍在运行。', 0);
    }
    if (response.status === 401) {
      lockConsole('本地令牌无效或已失效，请重新输入伴侣窗口打印的共享令牌。');
      terminalType = 'error';
      terminalPayload = { error: '' };
      completed = true;
    } else if (!response.ok) {
      let message = `请求失败（HTTP ${response.status}）`;
      try {
        const parsed = await response.json();
        if (parsed && typeof parsed.error === 'string') message = parsed.error;
      } catch { /* ignore a non-JSON error body */ }
      throw new ApiError(message, response.status);
    } else if (!response.body) {
      throw new ApiError('当前浏览器不支持流式响应。', 0);
    } else {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let event;
          try { event = JSON.parse(line); } catch { continue; }
          handleEvent(event);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        try { handleEvent(JSON.parse(buffer.trim())); } catch { /* ignore a partial trailing line */ }
      }
      if (!completed) throw new ApiError('回答流提前结束，内容可能不完整。', 0);
    }

    assistant.pending = false;
    if (terminalType === 'error') {
      errorMessage = terminalPayload && typeof terminalPayload.error === 'string'
        ? terminalPayload.error
        : '模型返回了错误。';
      assistant.incomplete = true;
      assistant.error = true;
      if (!errorMessage) errorMessage = '回答失败。';
      showChatError(errorMessage);
      state.phase = state.connected ? 'error' : 'idle';
      setBridgePill();
    } else if (terminalType === 'done') {
      assistant.stopped = terminalPayload?.stopped === true;
      assistant.truncated = terminalPayload?.truncated === true;
      assistant.incomplete = assistant.stopped || assistant.truncated;
      state.phase = state.connected ? 'done' : 'idle';
      setBridgePill();
      if (assistant.truncated) showToast('回答超过本地长度上限，已截断。', 'warn');
      if (assistant.stopped && !assistant.content) showChatError('已停止生成。');
    }
  } catch (err) {
    assistant.pending = false;
    if (isUnauthorized(err)) {
      assistant.incomplete = true;
      errorMessage = '';
    } else if (isAbort(err)) {
      assistant.incomplete = true;
      assistant.stopped = true;
    } else {
      assistant.incomplete = true;
      assistant.error = true;
      errorMessage = err instanceof Error ? err.message : '请求失败。';
      showChatError(errorMessage);
      state.phase = state.connected ? 'error' : 'idle';
      setBridgePill();
    }
  } finally {
    assistant.pending = false;
    if (assistant.incomplete && errorMessage) assistant.errorMessage = errorMessage;
    state.streaming = false;
    state.stopping = false;
    state.controller = null;
    renderMessages({ scroll: false });
    updateControls();
    renderProviderDetailIfNeeded();
    if (state.connected) {
      const spokenText = assistant.content;
      const speakIt = terminalType === 'done' && !assistant.incomplete && assistant.error !== true
        && spokenText.trim() && state.ttsEnabled;
      if (speakIt) {
        startSpeaking(spokenText, raw, assistant.id);
      } else if (terminalType === 'done' && !assistant.incomplete) {
        // The HUD already received its done state from the bridge.
      }
    }
    try { els.messageInput.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
}

async function stopGeneration() {
  if (!state.streaming || state.stopping) return;
  state.stopping = true;
  updateControls();
  try {
    const result = await api('/api/stop', { method: 'POST', body: {} });
    if (!result || result.stopped !== true) {
      try { state.controller?.abort(); } catch { /* ignore */ }
    }
  } catch (err) {
    if (!isUnauthorized(err)) {
      try { state.controller?.abort(); } catch { /* ignore */ }
    }
  }
}

function startNewChat() {
  if (state.streaming) return;
  cancelRecognition({ post: false });
  cancelSpeech({ presence: 'idle' });
  state.messages = [];
  state.msgSeq = 0;
  els.messageInput.value = '';
  clearChatError();
  state.stickToBottom = true;
  state.phase = 'idle';
  renderMessages({ scroll: true });
  updateControls();
  setBridgePill();
  void postPresence('idle');
  try { els.messageInput.focus({ preventScroll: true }); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* Browser voice                                                       */
/* ------------------------------------------------------------------ */

function loadVoices() {
  if (!ttsSupported) { state.voices = []; return; }
  try { state.voices = window.speechSynthesis.getVoices() || []; } catch { state.voices = []; }
}

function pickVoice(lang) {
  const normalized = String(lang || '').replace(/_/g, '-').toLowerCase();
  const exact = state.voices.find((voice) => String(voice.lang || '').replace(/_/g, '-').toLowerCase() === normalized);
  if (exact) return exact;
  const prefix = normalized.split('-')[0];
  return state.voices.find((voice) => String(voice.lang || '').replace(/_/g, '-').toLowerCase().startsWith(`${prefix}-`)) ?? null;
}

function setVoiceStatus(text) {
  if (!text) {
    els.voiceStatus.hidden = true;
    els.voiceStatusText.textContent = '';
    return;
  }
  els.voiceStatus.hidden = false;
  els.voiceStatusText.textContent = text;
}

function voiceErrorMessage(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风权限被拒绝。请在浏览器地址栏允许此页面使用麦克风，或继续使用文本输入。';
    case 'audio-capture':
      return '未找到可用的麦克风，或麦克风正被其他程序占用。';
    case 'no-speech':
      return '没有检测到语音，请重试或使用文本输入。';
    case 'network':
      return '浏览器语音识别服务当前不可用；语音识别可能依赖浏览器厂商的联网服务，请改用文本输入。';
    case 'language-not-supported':
      return '当前浏览器不支持所选语言的语音识别，请切换语言或使用文本输入。';
    case 'aborted':
      return '';
    default:
      return '语音识别暂不可用，请继续使用文本输入。';
  }
}

async function postPresence(phase, extra = {}) {
  if (!state.connected || !state.token) return null;
  try {
    return await api('/api/presence', {
      method: 'POST',
      body: { phase, ...extra },
      keepalive: true,
    });
  } catch (err) {
    if (isUnauthorized(err)) return null;
    return null;
  }
}

function startSpeaking(text, userText, messageId) {
  if (!ttsSupported || !state.ttsEnabled) return;
  const readable = String(text)
    .replace(/```[\s\S]*?```/g, '，代码块已省略，')
    .replace(/https?:\/\/\S+/g, '，链接已省略，')
    .replace(/[*_`#>|~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 5000);
  if (!readable) return;
  cancelSpeech({ presence: 'none' });
  updateMessageElement({ ...state.messages.find((m) => m.id === messageId), pending: false });
  const token = ++state.speakToken;
  state.speaking = true;
  state.phase = 'speaking';
  setBridgePill();
  setVoiceStatus('正在朗读回答 · 浏览器语音合成');
  updateControls();
  void postPresence('speaking', { assistantText: text, userText });

  let utterance;
  try {
    utterance = new SpeechSynthesisUtterance(readable);
    utterance.lang = state.voiceLang;
    const voice = pickVoice(state.voiceLang);
    if (voice) utterance.voice = voice;
    utterance.rate = 1.02;
    utterance.pitch = 1;
  } catch (err) {
    state.speaking = false;
    setVoiceStatus('');
    state.phase = 'error';
    setBridgePill();
    updateControls();
    void postPresence('error', { assistantText: text, userText, error: '浏览器语音播报不可用' });
    showToast('浏览器语音播报不可用，可继续使用文本对话。', 'warn');
    return;
  }

  utterance.onend = () => {
    if (state.speakToken !== token) return;
    state.speaking = false;
    setVoiceStatus('');
    state.phase = state.connected ? 'done' : 'idle';
    setBridgePill();
    void postPresence('done', { assistantText: text, userText });
    updateControls();
  };
  utterance.onerror = (event) => {
    if (state.speakToken !== token) return;
    if (event && (event.error === 'canceled' || event.error === 'interrupted')) return;
    state.speaking = false;
    setVoiceStatus('');
    state.phase = state.connected ? 'error' : 'idle';
    setBridgePill();
    void postPresence('error', { assistantText: text, userText, error: '浏览器语音播报失败' });
    updateControls();
    showToast('浏览器语音播报失败，可继续使用文本对话。', 'warn');
  };

  try {
    window.speechSynthesis.speak(utterance);
  } catch (err) {
    if (state.speakToken !== token) return;
    state.speaking = false;
    setVoiceStatus('');
    state.phase = state.connected ? 'error' : 'idle';
    setBridgePill();
    void postPresence('error', { assistantText: text, userText, error: '浏览器语音播报不可用' });
    updateControls();
    showToast('浏览器语音播报不可用，可继续使用文本对话。', 'warn');
  }
}

function startRecognition() {
  if (!RecognitionCtor || state.recognizing || state.streaming || !isActiveReady()) return;
  cancelSpeech({ presence: 'none' });
  let recognition;
  try {
    recognition = new RecognitionCtor();
  } catch {
    showChatError('无法初始化浏览器语音识别，请继续使用文本输入。');
    return;
  }
  const prefix = els.messageInput.value.trim();
  state.recognizing = true;
  state.recognition = recognition;
  state.recognitionAbort = false;
  state.recognitionError = '';
  state.recognitionHeard = false;
  state.recognitionFinal = '';
  state.recognitionPrefix = prefix;
  state.phase = 'listening';
  state.voiceStatusPending = true;
  recognition.lang = state.voiceLang;
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  const cleanup = () => {
    if (state.recognition === recognition) state.recognition = null;
    state.recognizing = false;
    state.recognitionAbort = false;
    state.recognitionError = '';
    state.recognitionHeard = false;
    state.recognitionFinal = '';
    state.recognitionPrefix = '';
    setVoiceStatus('');
    updateControls();
  };

  recognition.onstart = () => {
    if (state.recognition !== recognition) return;
    setVoiceStatus('正在聆听 — 说完后自动发送；再次点击可取消');
    setBridgePill();
    updateControls();
    void postPresence('listening');
  };

  recognition.onresult = (event) => {
    if (state.recognition !== recognition) return;
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const transcript = result[0]?.transcript ?? '';
      if (!transcript) continue;
      if (result.isFinal) {
        state.recognitionFinal += transcript;
        state.recognitionHeard = true;
      } else {
        interim += transcript;
        state.recognitionHeard = true;
      }
    }
    const parts = [];
    if (state.recognitionPrefix) parts.push(state.recognitionPrefix);
    const spoken = `${state.recognitionFinal}${interim}`.trim();
    if (spoken) parts.push(spoken);
    els.messageInput.value = parts.join(' ').slice(0, MAX_MESSAGE_CHARS);
    updateControls();
    if (interim) setVoiceStatus('正在聆听并转写… 说完后自动发送');
  };

  recognition.onerror = (event) => {
    if (state.recognition !== recognition) return;
    state.recognitionError = event?.error || 'unknown';
    if (state.recognitionAbort) return;
    const message = voiceErrorMessage(state.recognitionError);
    if (message) showChatError(message);
  };

  recognition.onend = () => {
    if (state.recognition !== recognition) return;
    const aborted = state.recognitionAbort;
    const errorCode = state.recognitionError;
    const heard = state.recognitionHeard;
    const transcript = els.messageInput.value.trim();
    if (aborted) {
      cleanup();
      state.phase = state.connected ? 'idle' : 'idle';
      setBridgePill();
      if (state.connected) void postPresence('idle');
      return;
    }
    if (errorCode) {
      const message = voiceErrorMessage(errorCode);
      cleanup();
      if (errorCode === 'no-speech') {
        state.phase = 'idle';
        setBridgePill();
        void postPresence('idle');
      } else {
        state.phase = state.connected ? 'error' : 'idle';
        setBridgePill();
        void postPresence('error', { error: message || '语音识别失败' });
      }
      return;
    }
    cleanup();
    state.phase = 'idle';
    setBridgePill();
    void postPresence('idle');
    if (heard && transcript) {
      void sendMessage(transcript);
    }
  };

  try {
    recognition.start();
  } catch (err) {
    cleanup();
    state.phase = 'idle';
    setBridgePill();
    showChatError('无法启动语音输入，请检查浏览器麦克风权限或继续使用文本输入。');
    void postPresence('idle');
  }
}

/* ------------------------------------------------------------------ */
/* Polling & event wiring                                              */
/* ------------------------------------------------------------------ */

async function pollProviders() {
  if (!state.connected || state.polling || document.hidden || state.streaming || state.recognizing || state.mutating) return;
  state.polling = true;
  try {
    const data = await api('/api/providers');
    if (!state.connected) return;
    state.bridgeOnline = true;
    applySnapshot(data);
  } catch (err) {
    if (!isUnauthorized(err) && !isAbort(err)) {
      state.bridgeOnline = false;
      setBridgePill();
    }
  } finally {
    state.polling = false;
  }
}

function takeTokenFromUrl() {
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('token') ?? '';
    if (url.searchParams.has('token')) {
      url.searchParams.delete('token');
      history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    return token;
  } catch {
    return '';
  }
}

function loadPreferences() {
  try {
    const savedLang = localStorage.getItem(PREF_LANG);
    if (savedLang && ['zh-CN', 'en-US', 'ja-JP', 'ko-KR'].includes(savedLang)) state.voiceLang = savedLang;
    state.ttsEnabled = ttsSupported && localStorage.getItem(PREF_TTS) === '1';
  } catch { /* localStorage can be disabled. */ }
}

function savePreferences() {
  try {
    localStorage.setItem(PREF_LANG, state.voiceLang);
    localStorage.setItem(PREF_TTS, state.ttsEnabled ? '1' : '0');
  } catch { /* ignore */ }
}

function loadConsoleTheme() {
  try {
    const saved = localStorage.getItem(PREF_THEME);
    return CONSOLE_THEMES.includes(saved) ? saved : 'oxide';
  } catch {
    return 'oxide';
  }
}

function applyConsoleTheme(value) {
  const theme = CONSOLE_THEMES.includes(value) ? value : 'oxide';
  const root = document.documentElement;
  root.dataset.skin = theme === 'orbital' ? 'orbital' : 'shipboard';
  root.dataset.variant = theme;
  const select = els.aiThemeSelect || byId('aiThemeSelect');
  if (select) select.value = theme;
  try {
    localStorage.setItem(PREF_THEME, theme);
  } catch { /* localStorage can be disabled. */ }
}

/* ------------------------------------------------------------------ */
/* Native actions (allowlisted local system actions + automation)      */
/* ------------------------------------------------------------------ */

function setActionsNotice(text, kind = '') {
  const el = els.actionsNotice;
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.className = `notice actions-notice${kind === 'error' ? ' error' : kind === 'ok' ? ' ok' : ''}`;
  el.textContent = text;
}

function actionsEnabled() {
  return Boolean(state.actions && state.actions.enabled === true);
}

async function loadActions({ showConfigError = false } = {}) {
  if (!state.connected) return;
  try {
    const data = await api('/api/actions', { silentAuth: true });
    if (data && data.enabled === true) {
      state.actions = data;
    } else {
      state.actions = { enabled: false, unsupported: false, ...(data || {}) };
    }
    if (showConfigError && data && data.enabled === true && data.configError) {
      setActionsNotice(`动作配置错误：${data.configError}`, 'error');
    }
  } catch (err) {
    if (isUnauthorized(err)) {
      state.actions = { enabled: false, error: '本地令牌无效或已失效。' };
    } else if (err instanceof ApiError && err.status === 404) {
      state.actions = { enabled: false, unsupported: true };
    } else {
      state.actions = { enabled: false, error: formatMessage(err.message) };
    }
  }
  if (state.actionsOpen) renderActions();
}

function renderActions() {
  if (!els.actionsOverlay) return;
  const data = state.actions;
  const available = Boolean(data && data.enabled === true);
  if (els.actionsBody) els.actionsBody.hidden = !available;
  if (els.actionsDisabled) els.actionsDisabled.hidden = available;
  if (els.actionsReloadButton) els.actionsReloadButton.disabled = !state.connected || state.actionsBusy;
  if (!available) {
    if (els.actionsDisabled) {
      els.actionsDisabled.textContent = !data
        ? '正在读取本地动作引擎…'
        : data.unsupported
          ? '当前连接的是 legacy Node 后端，不支持 Rust 的本地动作引擎。请通过完整功能入口（已安装的 exe / CLT ORBITAL 快捷方式）启动 v3.0.0。'
          : data.error
            ? data.error
            : '本地动作当前未启用。请通过完整功能入口启动，或在手动 CLI 启动时加上 --allow-actions。';
    }
    return;
  }
  const busy = state.actionsBusy;
  if (els.actionsDryRun) els.actionsDryRun.hidden = !data.dryRun;
  for (const control of els.actionsBody.querySelectorAll('button, input, select')) {
    control.disabled = busy;
  }
  if (els.actionsDryRun) els.actionsDryRun.hidden = !data.dryRun;

  if (els.actionsApps) {
    els.actionsApps.replaceChildren();
    for (const app of Array.isArray(data.apps) ? data.apps : []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn small';
      button.dataset.action = `app:${app.id}`;
      button.textContent = app.label || app.id;
      button.title = app.path || '';
      button.disabled = busy;
      els.actionsApps.appendChild(button);
    }
  }
  if (els.actionsScripts) {
    els.actionsScripts.replaceChildren();
    for (const script of Array.isArray(data.scripts) ? data.scripts : []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn small';
      button.dataset.action = `script:${script.id}`;
      button.textContent = `运行：${script.label || script.id}`;
      button.title = script.path || '';
      button.disabled = busy;
      els.actionsScripts.appendChild(button);
    }
  }
  if (els.actionsRules) {
    els.actionsRules.replaceChildren();
    const rules = Array.isArray(data.rules) ? data.rules : [];
    for (const rule of rules) {
      const row = document.createElement('div');
      row.className = 'actions-rule';
      row.dataset.enabled = rule.enabled === true ? 'true' : 'false';
      const title = document.createElement('strong');
      title.textContent = rule.name || rule.id;
      const detail = document.createElement('span');
      detail.textContent = `${rule.condition || ''} → ${rule.actionSummary || ''}`;
      const tag = document.createElement('span');
      tag.className = `tag ${rule.enabled === true ? 'ok' : ''}`.trim();
      tag.textContent = rule.enabled === true ? '启用' : '停用';
      row.append(title, detail, tag);
      els.actionsRules.appendChild(row);
    }
    if (rules.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'actions-audit-empty';
      empty.textContent = '尚未配置自动化规则。可在 actions.json 中添加；默认示例规则为停用状态。';
      els.actionsRules.appendChild(empty);
    }
  }
  if (els.actionsAutomationState) {
    els.actionsAutomationState.textContent = data.automationEnabled === true
      ? '自动化规则：已开启（仅执行启用的规则；规则由本机配置文件预先授权，不弹单次确认）'
      : '自动化规则：关闭（示例规则不会执行；开启需手动编辑本地 actions.json）';
  }
  if (els.actionsAudit) {
    els.actionsAudit.replaceChildren();
    const audit = Array.isArray(data.audit) ? data.audit : [];
    for (const entry of audit.slice(0, 20)) {
      const row = document.createElement('div');
      row.className = 'actions-audit-row';
      row.title = typeof entry.message === 'string' ? entry.message : '';
      const time = document.createElement('time');
      const stamp = Number(entry.ts);
      time.textContent = Number.isFinite(stamp)
        ? new Date(stamp).toLocaleTimeString('zh-CN', { hour12: false })
        : '--:--:--';
      const body = document.createElement('p');
      const summary = document.createElement('b');
      summary.textContent = entry.summary || entry.kind || '动作';
      body.append(summary, document.createTextNode(` · ${entry.source || 'local'}${entry.dryRun ? ' · DRY RUN' : ''}`));
      const tag = document.createElement('span');
      const kind = entry.cancelled ? 'warn' : entry.ok ? 'ok' : 'danger';
      tag.className = `tag ${kind}`;
      tag.textContent = entry.cancelled ? '已取消' : entry.ok ? (entry.dryRun ? '演练' : '已执行') : '失败';
      row.append(time, body, tag);
      els.actionsAudit.appendChild(row);
    }
    if (audit.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'actions-audit-empty';
      empty.textContent = '暂无动作记录。每次确认、取消、执行与失败都会出现在这里。';
      els.actionsAudit.appendChild(empty);
    }
  }
  if (els.actionsCommands) {
    els.actionsCommands.replaceChildren();
    for (const command of Array.isArray(data.commands) ? data.commands : []) {
      const chip = document.createElement('span');
      chip.className = 'actions-command';
      chip.textContent = command;
      els.actionsCommands.appendChild(chip);
    }
  }
  if (els.actionsConfigPath) {
    els.actionsConfigPath.textContent = data.configPath || '--';
  }
}

function openActions() {
  if (!state.connected || !els.actionsOverlay) return;
  state.actionsOpen = true;
  els.actionsOverlay.hidden = false;
  setActionsNotice('');
  renderActions();
  void loadActions({ showConfigError: true }).then(() => renderActions());
  if (els.actionsCloseButton) els.actionsCloseButton.focus({ preventScroll: true });
}

function closeActions() {
  state.actionsOpen = false;
  if (els.actionsOverlay) els.actionsOverlay.hidden = true;
  if (els.actionsToggle) els.actionsToggle.focus({ preventScroll: true });
}

async function runAction(request) {
  if (!state.connected || state.actionsBusy) return;
  if (!actionsEnabled()) {
    setActionsNotice('本地动作未启用，无法执行。', 'error');
    return;
  }
  state.actionsBusy = true;
  renderActions();
  setActionsNotice(
    state.actions.dryRun
      ? '演练模式：不会修改系统，只会验证动作并写入审计。'
      : '等待 Windows 原生确认框；确认前不会执行任何系统动作。',
  );
  try {
    const result = await api('/api/actions/run', { method: 'POST', body: request });
    const ok = result && result.ok === true;
    const cancelled = result && result.cancelled === true;
    const message = result && typeof result.message === 'string'
      ? result.message
      : ok ? '动作完成' : '动作未完成';
    setActionsNotice(message, cancelled ? '' : ok ? 'ok' : 'error');
    showToast(message, ok ? 'ok' : cancelled ? 'warn' : 'error');
  } catch (err) {
    const message = formatMessage(err.message);
    setActionsNotice(`动作请求失败：${message}`, 'error');
    showToast(`动作请求失败：${message}`, 'error');
  } finally {
    state.actionsBusy = false;
    await loadActions();
    renderActions();
  }
}

async function reloadActions() {
  if (!state.connected || state.actionsBusy) return;
  setButtonBusy(els.actionsReloadButton, true);
  try {
    await api('/api/actions/reload', { method: 'POST', body: {} });
    await loadActions({ showConfigError: true });
    const error = state.actions && state.actions.enabled === true ? state.actions.configError : '';
    if (error) {
      setActionsNotice(`重新加载失败：${error}`, 'error');
    } else {
      setActionsNotice('已重新加载本地动作配置。', 'ok');
      showToast('动作配置已重新加载');
    }
  } catch (err) {
    setActionsNotice(`重新加载失败：${formatMessage(err.message)}`, 'error');
  } finally {
    setButtonBusy(els.actionsReloadButton, false);
    renderActions();
  }
}

function wireActionEvents() {
  if (!els.actionsToggle) return;
  els.actionsToggle.addEventListener('click', openActions);
  if (els.actionsCloseButton) els.actionsCloseButton.addEventListener('click', closeActions);
  if (els.actionsReloadButton) els.actionsReloadButton.addEventListener('click', () => { void reloadActions(); });
  if (els.actionsOverlay) {
    els.actionsOverlay.addEventListener('click', (event) => {
      if (event.target === els.actionsOverlay) closeActions();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.actionsOpen) {
      event.preventDefault();
      closeActions();
    }
  });
  if (els.actionsVolume) {
    els.actionsVolume.addEventListener('input', () => {
      if (els.actionsVolumeValue) els.actionsVolumeValue.textContent = `${els.actionsVolume.value}%`;
    });
  }
  if (els.actionsPowerApply) {
    els.actionsPowerApply.addEventListener('click', () => {
      void runAction({ kind: 'setPowerPlan', plan: els.actionsPowerPlan?.value || 'balanced' });
    });
  }
  if (els.actionsSettingsApply) {
    els.actionsSettingsApply.addEventListener('click', () => {
      void runAction({ kind: 'openSettings', page: els.actionsSettingsPage?.value || 'notifications' });
    });
  }
  if (els.actionsUrlApply) {
    els.actionsUrlApply.addEventListener('click', () => {
      const url = String(els.actionsUrl?.value || '').trim();
      if (!url) {
        setActionsNotice('请输入 http:// 或 https:// 网址。', 'error');
        return;
      }
      void runAction({ kind: 'openUrl', url });
    });
  }
  if (els.actionsUrl) {
    els.actionsUrl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (els.actionsUrlApply) els.actionsUrlApply.click();
      }
    });
  }
  if (els.actionsBody) {
    els.actionsBody.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button || button.disabled || state.actionsBusy) return;
      const action = button.dataset.action || '';
      if (action === 'setVolume') {
        const volume = Math.max(0, Math.min(100, Number.parseInt(els.actionsVolume?.value || '0', 10) || 0));
        void runAction({ kind: 'setVolume', volume });
      } else if (action === 'setMute:true') {
        void runAction({ kind: 'setMute', muted: true });
      } else if (action === 'setMute:false') {
        void runAction({ kind: 'setMute', muted: false });
      } else if (action === 'toggleMute') {
        void runAction({ kind: 'toggleMute' });
      } else if (action === 'media') {
        void runAction({ kind: 'mediaKey', key: button.dataset.key || '' });
      } else if (action === 'lock') {
        void runAction({ kind: 'lockWorkstation' });
      } else if (action.startsWith('app:')) {
        void runAction({ kind: 'openApp', app: action.slice(4) });
      } else if (action.startsWith('script:')) {
        void runAction({ kind: 'runScript', script: action.slice(7) });
      }
    });
  }
}

function wireEvents() {
  wireActionEvents();
  if (els.aiThemeSelect) {
    els.aiThemeSelect.addEventListener('change', () => applyConsoleTheme(els.aiThemeSelect.value));
  }

  els.tokenForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void connectWithToken(els.tokenInput.value, { announce: true });
  });

  els.providerSearch.addEventListener('input', () => {
    state.providerSearch = els.providerSearch.value;
    renderProviderList(true);
  });

  els.providerList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-provider]');
    if (!button) return;
    selectProvider(button.dataset.provider);
  });

  els.refreshAllButton.addEventListener('click', () => { void refreshAllProviders(); });
  els.refreshProviderButton.addEventListener('click', () => {
    const provider = findProvider(state.selectedProviderId);
    if (provider) void refreshProviderById(provider.id, els.refreshProviderButton);
  });

  els.keyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveProviderKey();
  });
  els.baseForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveProviderBase();
  });
  els.clearKeyButton.addEventListener('click', () => { void clearProviderKey(); });
  els.resetBaseButton.addEventListener('click', () => { void resetProviderBase(); });
  els.keyInput.addEventListener('input', syncFormDirty);
  els.baseInput.addEventListener('input', syncFormDirty);

  els.modelSearch.addEventListener('input', () => {
    state.modelSearch = els.modelSearch.value;
    renderModelList(findProvider(state.selectedProviderId));
  });
  els.chatOnlyToggle.addEventListener('change', () => {
    state.chatOnly = els.chatOnlyToggle.checked;
    renderModelList(findProvider(state.selectedProviderId));
  });
  els.modelList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-model]');
    if (!button || button.disabled) return;
    void chooseModel(button.dataset.model);
  });

  els.chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendMessage();
  });
  els.messageInput.addEventListener('input', updateControls);
  els.messageInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!els.sendButton.disabled) void sendMessage();
  });
  els.messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.speaking) {
      event.preventDefault();
      cancelSpeech({ presence: 'idle' });
    }
  });

  els.stopButton.addEventListener('click', () => { void stopGeneration(); });
  els.newChatButton.addEventListener('click', startNewChat);
  els.stopSpeechButton.addEventListener('click', () => cancelSpeech({ presence: 'idle' }));

  if (els.assistantSpeechToggle) {
    els.assistantSpeechToggle.addEventListener('change', () => {
      void saveAssistantSettings({ speech: els.assistantSpeechToggle.checked });
    });
  }
  if (els.assistantContextToggle) {
    els.assistantContextToggle.addEventListener('change', () => {
      void saveAssistantSettings({ desktopContext: els.assistantContextToggle.checked });
    });
  }
  if (els.assistantResetButton) {
    els.assistantResetButton.addEventListener('click', () => { void resetAssistantConversation(); });
  }
  if (els.assistantSettingsToggle) {
    els.assistantSettingsToggle.addEventListener('click', () => {
      state.assistantSettingsOpen = !state.assistantSettingsOpen;
      renderAssistant();
    });
  }
  if (els.assistantVoiceTestButton) {
    els.assistantVoiceTestButton.addEventListener('click', () => { void testAssistantSpeech(); });
  }
  if (els.assistantVoiceSelect) {
    els.assistantVoiceSelect.addEventListener('change', () => {
      void saveAssistantSettings({ voice: els.assistantVoiceSelect.value });
    });
  }
  if (els.assistantPersonaSelect) {
    els.assistantPersonaSelect.addEventListener('change', () => {
      void saveAssistantSettings({ persona: els.assistantPersonaSelect.value });
    });
  }
  if (els.assistantSttEngineSelect) {
    els.assistantSttEngineSelect.addEventListener('change', () => {
      void saveAssistantSettings({ sttEngine: els.assistantSttEngineSelect.value });
    });
  }
  if (els.assistantSttLanguageSelect) {
    els.assistantSttLanguageSelect.addEventListener('change', () => {
      void saveAssistantSettings({ sttLanguage: els.assistantSttLanguageSelect.value });
    });
  }
  if (els.assistantSttProviderSelect) {
    els.assistantSttProviderSelect.addEventListener('change', () => {
      void saveAssistantSettings({ sttProvider: els.assistantSttProviderSelect.value });
    });
  }
  if (els.assistantSttModelInput) {
    els.assistantSttModelInput.addEventListener('change', () => {
      const value = els.assistantSttModelInput.value.trim();
      if (!value || !state.assistant || value === state.assistant.sttModel) {
        renderAssistant();
        return;
      }
      void saveAssistantSettings({ sttModel: value });
    });
    els.assistantSttModelInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.assistantSttModelInput.blur();
      }
    });
  }

  els.chatMessages.addEventListener('scroll', () => {
    const el = els.chatMessages;
    state.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  });

  els.chatEmpty.addEventListener('click', (event) => {
    const chip = event.target.closest('button[data-prompt]');
    if (!chip || state.streaming) return;
    els.messageInput.value = chip.dataset.prompt || '';
    updateControls();
    els.messageInput.focus({ preventScroll: true });
  });

  els.voiceLang.addEventListener('change', () => {
    state.voiceLang = els.voiceLang.value;
    savePreferences();
    if (state.speaking) {
      // Keep the current utterance; the next answer uses the newly selected language.
      setVoiceStatus(`正在朗读回答 · 下一次使用 ${els.voiceLang.selectedOptions[0]?.textContent || state.voiceLang}`);
    }
  });

  els.ttsToggle.addEventListener('change', () => {
    state.ttsEnabled = ttsSupported && els.ttsToggle.checked;
    savePreferences();
    if (!state.ttsEnabled && state.speaking) cancelSpeech({ presence: 'idle' });
    else updateControls();
  });

  els.micButton.addEventListener('click', () => {
    if (state.recognizing) {
      cancelRecognition({ post: true });
      return;
    }
    startRecognition();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void pollProviders();
  });

  window.addEventListener('pagehide', () => {
    if (state.connected && (state.speaking || state.recognizing)) {
      try {
        // Release a voice/listening HUD phase even if the page is unloading
        // before the normal recognition/TTS end callbacks can run.
        fetch('/api/presence', {
          method: 'POST',
          headers: { 'X-CLT-AI-Token': state.token, 'content-type': 'application/json' },
          body: JSON.stringify({ phase: 'idle' }),
          keepalive: true,
        }).catch(() => {});
      } catch { /* ignore */ }
    }
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    if (state.recognition) {
      state.recognitionAbort = true;
      try { state.recognition.abort(); } catch { /* ignore */ }
    }
    if (state.streaming && state.connected) {
      try {
        fetch('/api/stop', {
          method: 'POST',
          headers: { 'X-CLT-AI-Token': state.token, 'content-type': 'application/json' },
          body: '{}',
          keepalive: true,
        }).catch(() => {});
      } catch { /* ignore */ }
    }
  });

  if (ttsSupported) {
    loadVoices();
    try { window.speechSynthesis.addEventListener('voiceschanged', loadVoices); } catch { /* ignore */ }
  }
}

function init() {
  cacheElements();
  loadPreferences();
  applyConsoleTheme(loadConsoleTheme());
  els.voiceLang.value = state.voiceLang;
  els.ttsToggle.checked = state.ttsEnabled;
  els.ttsToggle.disabled = !ttsSupported;
  if (!ttsSupported) els.ttsToggle.title = '当前浏览器不支持语音合成';
  if (!RecognitionCtor) {
    els.micButton.title = '当前浏览器不支持语音识别，请继续使用文本输入';
    els.micButton.textContent = '语音输入（不支持）';
  }
  wireEvents();
  updateControls();
  renderAssistant();
  renderProviderList(true);

  const urlToken = takeTokenFromUrl();
  let storedToken = '';
  try { storedToken = sessionStorage.getItem(TOKEN_KEY) || ''; } catch { storedToken = ''; }
  const initial = urlToken || storedToken;
  if (initial) {
    void connectWithToken(initial, { announce: false });
  } else {
    els.tokenInput.focus();
  }

  state.pollTimer = setInterval(() => { void pollProviders(); }, 12000);
}

init();

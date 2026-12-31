/**
 * Multi-vendor model catalog + chat transport adapters for the local AI Bridge.
 *
 * Nothing in this module reads or stores credentials. Callers pass the resolved
 * key/base URL for one provider. The wallpaper never sees these credentials.
 */

export class ProviderError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
  }
}

const normalizeBase = (value) => String(value ?? '').trim().replace(/\/+$/, '');
const joinUrl = (base, path) => `${normalizeBase(base)}/${String(path ?? '').replace(/^\/+/, '')}`;

function maskSecretText(text, key) {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('[redacted]');
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}

async function errorFromResponse(res, key) {
  let body = '';
  try { body = (await res.text()).slice(0, 2400); } catch { /* ignore */ }
  let message = '';
  try {
    const parsed = JSON.parse(body);
    const candidate = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? parsed?.detail;
    if (typeof candidate === 'string') message = candidate;
    else if (candidate && typeof candidate === 'object') message = JSON.stringify(candidate);
  } catch { /* ignore non-JSON error bodies */ }
  if (!message) message = body;
  const clean = maskSecretText(message, key) || `HTTP ${res.status}`;
  return new ProviderError(`${res.status} ${clean}`, res.status);
}

async function readJson(res, key) {
  if (!res.ok) throw await errorFromResponse(res, key);
  const text = await res.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError('Provider returned invalid JSON', res.status);
  }
}

/** @param {RequestInit & { signal?: AbortSignal, timeoutMs?: number }} init */
function withTimeout(init = {}, timeoutMs = 20000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return { ...init, signal };
}

export const PROVIDER_DEFS = Object.freeze([
  {
    id: 'openai',
    name: 'OpenAI',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    envKeys: ['OPENAI_API_KEY'],
    envBase: ['OPENAI_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://platform.openai.com/docs/api-reference/models/list',
    note: '官方 OpenAI API；GPT / o 系列。',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    region: 'Global',
    protocol: 'anthropic',
    modelListKind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    envKeys: ['ANTHROPIC_API_KEY'],
    envBase: ['ANTHROPIC_BASE_URL'],
    chatPath: '/messages',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://platform.claude.com/docs/en/api/models/list',
    note: '官方 Messages API；Claude 系列。',
  },
  {
    id: 'google',
    name: 'Google Gemini',
    region: 'Global',
    protocol: 'gemini',
    modelListKind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    envBase: ['GEMINI_BASE_URL'],
    chatPath: '',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://ai.google.dev/api/models',
    note: 'Google AI Studio / Gemini Developer API（generateContent）。',
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    envKeys: ['XAI_API_KEY'],
    envBase: ['XAI_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.x.ai/docs/api-reference',
    note: '官方 xAI API；Grok 系列。',
  },
  {
    id: 'cohere',
    name: 'Cohere',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    envKeys: ['COHERE_API_KEY'],
    envBase: ['COHERE_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.cohere.com/docs/compatibility-api',
    note: 'Cohere Compatibility API（OpenAI 兼容）；Command / North 系列。',
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1',
    envKeys: ['CEREBRAS_API_KEY'],
    envBase: ['CEREBRAS_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://inference-docs.cerebras.ai/api-reference/models/list-models',
    note: 'Cerebras Inference 高速推理；OpenAI 兼容。',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKeys: ['NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'],
    envBase: ['NVIDIA_BASE_URL', 'NVIDIA_NIM_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.nvidia.com/nim/large-language-models/latest/api-reference.html',
    note: 'NVIDIA 托管 NIM API；OpenAI 兼容的 /v1/models 与对话接口。',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    envKeys: ['DEEPSEEK_API_KEY'],
    envBase: ['DEEPSEEK_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    sttKind: 'deepseek',
    editableBaseUrl: true,
    docsUrl: 'https://api-docs.deepseek.com/',
    note: '官方 DeepSeek API；OpenAI 兼容对话，语音识别使用 /v1/tools/asr。',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    region: 'Europe',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    envKeys: ['MISTRAL_API_KEY'],
    envBase: ['MISTRAL_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.mistral.ai/api/',
    note: '官方 Mistral API；OpenAI 兼容端点。',
  },
  {
    id: 'groq',
    name: 'Groq',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKeys: ['GROQ_API_KEY'],
    envBase: ['GROQ_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://console.groq.com/docs/models',
    note: 'GroqCloud 高速推理；OpenAI 兼容。',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKeys: ['OPENROUTER_API_KEY'],
    envBase: ['OPENROUTER_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
    note: '一个密钥路由多家模型（模型 ID 通常带厂商前缀）。',
  },
  {
    id: 'together',
    name: 'Together AI',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    envKeys: ['TOGETHER_API_KEY'],
    envBase: ['TOGETHER_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.together.ai/docs/introduction',
    note: 'Together 推理云；OpenAI 兼容。',
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow (Global)',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.siliconflow.com/v1',
    envKeys: ['SILICONFLOW_API_KEY'],
    envBase: ['SILICONFLOW_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.siliconflow.com/en/api-reference/models/get-model-list',
    note: 'SiliconFlow 全球站；OpenAI 兼容，聚合开源模型。',
  },
  {
    id: 'siliconflow-cn',
    name: 'SiliconFlow (中国站)',
    region: 'China',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    envKeys: ['SILICONFLOW_CN_API_KEY'],
    envBase: ['SILICONFLOW_CN_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.siliconflow.cn/cn/api-reference/models/get-model-list',
    note: 'SiliconFlow 中国站；与全球站账号/密钥和端点不同。',
  },
  {
    id: 'zhipu',
    name: 'Zhipu BigModel / 智谱 (中国站)',
    region: 'China',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    envKeys: ['ZHIPU_API_KEY', 'ZHIPUAI_API_KEY'],
    envBase: ['ZHIPU_BASE_URL', 'ZHIPUAI_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.bigmodel.cn/cn/guide/develop/http/introduction',
    note: '智谱 BigModel v4（GLM 系列）；OpenAI 兼容接口。',
  },
  {
    id: 'zhipu-global',
    name: 'Z.ai / Zhipu (Global)',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    envKeys: ['ZAI_API_KEY'],
    envBase: ['ZAI_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://docs.z.ai/guides/develop/http/introduction',
    note: '智谱 Z.ai 全球站；OpenAI 兼容，端点与密钥区别于中国站。',
  },
  {
    id: 'minimax',
    name: 'MiniMax (Global)',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.minimax.io/v1',
    envKeys: ['MINIMAX_API_KEY'],
    envBase: ['MINIMAX_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://platform.minimax.io/docs/api-reference/models/openai/list-models',
    note: 'MiniMax 全球站；OpenAI 兼容模型列表与对话接口。',
  },
  {
    id: 'minimax-cn',
    name: 'MiniMax (中国站)',
    region: 'China',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.minimaxi.com/v1',
    envKeys: ['MINIMAX_CN_API_KEY'],
    envBase: ['MINIMAX_CN_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://platform.minimaxi.com/docs/api-reference/models/openai/list-models',
    note: 'MiniMax 中国站；与全球站账号/密钥和端点不同。',
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi (Global)',
    region: 'Global',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.moonshot.ai/v1',
    envKeys: ['MOONSHOT_API_KEY'],
    envBase: ['MOONSHOT_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://platform.kimi.ai/docs/api/list-models',
    note: 'Kimi 全球站 API；与中国站密钥不通用。',
  },
  {
    id: 'moonshot-cn',
    name: 'Moonshot Kimi (中国站)',
    region: 'China',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    envKeys: ['MOONSHOT_CN_API_KEY'],
    envBase: ['MOONSHOT_CN_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://platform.kimi.com/docs/api/list-models',
    note: 'Kimi 中国站 API；与全球站密钥不通用。',
  },
  {
    id: 'dashscope-cn',
    name: 'Alibaba Qwen / Model Studio (中国)',
    region: 'China',
    protocol: 'openai',
    modelListKind: 'dashscope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    envKeys: ['DASHSCOPE_API_KEY'],
    envBase: ['DASHSCOPE_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://help.aliyun.com/en/model-studio/list-models',
    note: '阿里云百炼中国站；OpenAI 兼容。',
  },
  {
    id: 'dashscope-intl',
    name: 'Alibaba Qwen / Model Studio (Intl)',
    region: 'Singapore',
    protocol: 'openai',
    modelListKind: 'dashscope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    envKeys: ['DASHSCOPE_INTL_API_KEY', 'DASHSCOPE_API_KEY'],
    envBase: ['DASHSCOPE_INTL_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    docsUrl: 'https://www.alibabacloud.com/help/en/model-studio/list-models',
    note: '阿里云百炼国际站（新加坡）；与北京站密钥不通用。',
  },
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    region: 'Local',
    protocol: 'ollama',
    modelListKind: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    envKeys: [],
    envBase: ['OLLAMA_BASE_URL'],
    chatPath: '/api/chat',
    modelsPath: '/api/tags',
    editableBaseUrl: true,
    allowNoKey: true,
    docsUrl: 'https://docs.ollama.com/api',
    note: '本机 Ollama 服务；不需要 API Key；列表自动读取 /api/tags。',
  },
  {
    id: 'custom',
    name: 'Custom OpenAI-compatible',
    region: 'Custom',
    protocol: 'openai',
    modelListKind: 'openai',
    baseUrl: '',
    envKeys: ['CUSTOM_OPENAI_API_KEY'],
    envBase: ['CUSTOM_OPENAI_BASE_URL'],
    chatPath: '/chat/completions',
    modelsPath: '/models',
    editableBaseUrl: true,
    allowNoKey: true,
    docsUrl: '',
    note: '任何提供 OpenAI 兼容 /models 与 /chat/completions 的服务（网关、自托管等）。',
  },
]);

export const PROVIDER_IDS = PROVIDER_DEFS.map((p) => p.id);

export function getProviderDef(id) {
  return PROVIDER_DEFS.find((p) => p.id === id) ?? null;
}

export function classifyModel(id) {
  const s = String(id ?? '').toLowerCase();
  if (/(^|[-_/])(embed|embedding|rerank|bge|e5)([-_/]|$)/.test(s) || /text-embedding|nomic-embed/.test(s)) return 'embedding';
  if (/whisper|transcrib|speech|tts|audio|realtime|voice/.test(s)) return 'audio';
  if (/dall-e|gpt-image|image|imagen|flux|stable-diffusion|midjourney|sdxl/.test(s)) return 'image';
  if (/sora|veo|video|seedance|runway/.test(s)) return 'video';
  if (/moderation|guard|safety|shield/.test(s)) return 'moderation';
  return 'chat';
}

function timeValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 10_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
  }
  return null;
}

function cleanModelId(value) {
  return typeof value === 'string' ? value.trim().replace(/^models\//, '').slice(0, 200) : '';
}

function normalizeModelRow(raw, fallbackKind = 'chat') {
  if (typeof raw === 'string') {
    const id = cleanModelId(raw);
    return id ? { id, name: id, created: null, kind: fallbackKind === 'chat' ? classifyModel(id) : fallbackKind, contextLength: null } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanModelId(raw.id ?? raw.model ?? raw.name ?? raw.model_id);
  if (!id) return null;
  const display = String(raw.display_name ?? raw.displayName ?? raw.name ?? raw.title ?? id).trim().slice(0, 180) || id;
  const created = timeValue(raw.created ?? raw.created_at ?? raw.modified_at ?? raw.release_date ?? raw.releaseDate);
  const ctxRaw = raw.context_length ?? raw.contextLength ?? raw.context_window ?? raw.max_context_length ?? raw.inputTokenLimit ?? raw.maxContextLength ?? raw.contextWindow;
  const contextLength = typeof ctxRaw === 'number' && Number.isFinite(ctxRaw) && ctxRaw > 0 ? Math.round(Math.min(ctxRaw, 100_000_000)) : null;
  return { id, name: display, created, kind: raw.kind ?? classifyModel(id), contextLength };
}

export function sortAndNormalizeModels(rows) {
  const seen = new Map();
  for (const raw of rows ?? []) {
    const row = normalizeModelRow(raw);
    if (row && !seen.has(row.id)) seen.set(row.id, row);
  }
  return [...seen.values()].sort((a, b) => {
    if (a.created !== null && b.created !== null && a.created !== b.created) return b.created - a.created;
    if (a.created !== null && b.created === null) return -1;
    if (a.created === null && b.created !== null) return 1;
    return a.id.localeCompare(b.id);
  });
}

function authHeaders(provider, key, json = false) {
  const headers = { accept: 'application/json' };
  if (json) headers['content-type'] = 'application/json';
  if (key) {
    if (provider.protocol === 'anthropic') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (provider.protocol === 'gemini') {
      headers['x-goog-api-key'] = key;
    } else {
      headers.authorization = `Bearer ${key}`;
    }
  }
  return headers;
}

async function fetchModelsOpenAI(provider, base, key) {
  const res = await fetch(joinUrl(base, provider.modelsPath || '/models'), withTimeout({ headers: authHeaders(provider, key) }));
  const payload = await readJson(res, key);
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
  return rows.map((row) => {
    const normalized = normalizeModelRow(row);
    if (!normalized) return null;
    if (row && typeof row.context_length === 'number') normalized.contextLength = Math.round(row.context_length);
    return normalized;
  });
}

function resolveDashscopeModelsUrl(base) {
  try {
    return new URL('/api/v1/models', base).href;
  } catch {
    throw new ProviderError('Base URL 无效');
  }
}

async function fetchModelsDashscope(provider, base, key) {
  const res = await fetch(resolveDashscopeModelsUrl(base), withTimeout({ headers: authHeaders(provider, key) }));
  const payload = await readJson(res, key);
  const rows = payload?.output?.models ?? payload?.models ?? payload?.data ?? [];
  return Array.isArray(rows) ? rows.map((row) => normalizeModelRow(row)) : [];
}

async function fetchModelsAnthropic(provider, base, key) {
  const out = [];
  let after = '';
  for (let page = 0; page < 5; page++) {
    const url = new URL(joinUrl(base, provider.modelsPath || '/models'));
    url.searchParams.set('limit', '1000');
    if (after) url.searchParams.set('after_id', after);
    const res = await fetch(url, withTimeout({ headers: authHeaders(provider, key) }));
    const payload = await readJson(res, key);
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    for (const row of rows) out.push(normalizeModelRow(row));
    if (!payload?.has_more || !payload?.last_id) break;
    after = String(payload.last_id);
  }
  return out;
}

async function fetchModelsGemini(provider, base, key) {
  const out = [];
  let pageToken = '';
  for (let page = 0; page < 5; page++) {
    const url = new URL(joinUrl(base, provider.modelsPath || '/models'));
    url.searchParams.set('pageSize', '1000');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const res = await fetch(url, withTimeout({ headers: authHeaders(provider, key) }));
    const payload = await readJson(res, key);
    const rows = Array.isArray(payload?.models) ? payload.models : [];
    for (const row of rows) {
      const methods = Array.isArray(row?.supportedGenerationMethods) ? row.supportedGenerationMethods : null;
      if (methods && !methods.includes('generateContent')) continue;
      const normalized = normalizeModelRow({ ...row, id: row.name ?? row.id, displayName: row.displayName });
      if (normalized) out.push(normalized);
    }
    if (!payload?.nextPageToken) break;
    pageToken = String(payload.nextPageToken);
  }
  return out;
}

async function fetchModelsOllama(base) {
  const res = await fetch(joinUrl(base, '/api/tags'), withTimeout({ headers: { accept: 'application/json' } }));
  const payload = await readJson(res, '');
  const rows = Array.isArray(payload?.models) ? payload.models : [];
  return rows.map((row) => normalizeModelRow({ ...row, id: row.model ?? row.name, displayName: row.name ?? row.model, created_at: row.modified_at }));
}

/**
 * Ask a provider for its currently available models. The provider's own API is
 * the source of truth; no static model names are fabricated here.
 */
export async function listProviderModels(provider, { key = '', baseUrl = '', timeoutMs = 20000 } = {}) {
  const base = normalizeBase(baseUrl || provider.baseUrl);
  if (!base) throw new ProviderError('尚未配置 Base URL');
  if (!key && !provider.allowNoKey) throw new ProviderError('尚未配置 API Key');
  if (provider.protocol === 'ollama') return sortAndNormalizeModels(await fetchModelsOllama(base));
  if (provider.modelListKind === 'anthropic') return sortAndNormalizeModels(await fetchModelsAnthropic(provider, base, key));
  if (provider.modelListKind === 'gemini') return sortAndNormalizeModels(await fetchModelsGemini(provider, base, key));
  if (provider.modelListKind === 'dashscope') return sortAndNormalizeModels(await fetchModelsDashscope(provider, base, key));
  return sortAndNormalizeModels(await fetchModelsOpenAI(provider, base, key));
}

/** Yields text deltas from an OpenAI-compatible SSE response. */
async function* openaiTextStream(res, key) {
  if (!res.ok) throw await errorFromResponse(res, key);
  if (!res.body) throw new ProviderError('Provider returned an empty stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let lineEnd;
      while ((lineEnd = buffer.indexOf('\n')) >= 0) {
        const raw = buffer.slice(0, lineEnd).replace(/\r$/, '');
        buffer = buffer.slice(lineEnd + 1);
        if (!raw.startsWith('data:')) continue;
        const data = raw.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') return;
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (parsed?.error) {
          const message = parsed.error?.message ?? parsed.error;
          throw new ProviderError(maskSecretText(typeof message === 'string' ? message : JSON.stringify(message), key));
        }
        const content = parsed?.choices?.[0]?.delta?.content ?? parsed?.choices?.[0]?.message?.content ?? parsed?.choices?.[0]?.text;
        if (typeof content === 'string' && content) yield content;
        else if (Array.isArray(content)) {
          for (const part of content) {
            if (typeof part === 'string') yield part;
            else if (typeof part?.text === 'string') yield part.text;
          }
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith('data:')) {
      const data = buffer.slice(5).trim();
      if (data && data !== '[DONE]') {
        try {
          const parsed = JSON.parse(data);
          const content = parsed?.choices?.[0]?.delta?.content;
          if (typeof content === 'string' && content) yield content;
        } catch { /* ignore trailing partial event */ }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

async function* anthropicTextStream(res, key) {
  if (!res.ok) throw await errorFromResponse(res, key);
  if (!res.body) throw new ProviderError('Provider returned an empty stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let lineEnd;
      while ((lineEnd = buffer.indexOf('\n')) >= 0) {
        const raw = buffer.slice(0, lineEnd).replace(/\r$/, '');
        buffer = buffer.slice(lineEnd + 1);
        if (!raw.startsWith('data:')) continue;
        const data = raw.slice(5).trim();
        if (!data) continue;
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (parsed?.type === 'error') {
          const message = parsed.error?.message ?? parsed.error;
          throw new ProviderError(maskSecretText(typeof message === 'string' ? message : JSON.stringify(message), key));
        }
        if (parsed?.type === 'content_block_delta' && parsed.delta?.type === 'text_delta' && typeof parsed.delta.text === 'string') yield parsed.delta.text;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

async function* geminiTextStream(res, key) {
  if (!res.ok) throw await errorFromResponse(res, key);
  if (!res.body) throw new ProviderError('Provider returned an empty stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let lineEnd;
      while ((lineEnd = buffer.indexOf('\n')) >= 0) {
        const raw = buffer.slice(0, lineEnd).replace(/\r$/, '');
        buffer = buffer.slice(lineEnd + 1);
        if (!raw.startsWith('data:')) continue;
        const data = raw.slice(5).trim();
        if (!data) continue;
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (parsed?.error) {
          throw new ProviderError(maskSecretText(parsed.error.message ?? JSON.stringify(parsed.error), key));
        }
        const candidates = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
        for (const candidate of candidates) {
          const parts = candidate?.content?.parts ?? [];
          for (const part of parts) {
            if (typeof part?.text === 'string' && part.text) yield part.text;
          }
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

async function* ollamaTextStream(res, key) {
  if (!res.ok) throw await errorFromResponse(res, key);
  if (!res.body) throw new ProviderError('Provider returned an empty stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let lineEnd;
      while ((lineEnd = buffer.indexOf('\n')) >= 0) {
        const raw = buffer.slice(0, lineEnd).trim();
        buffer = buffer.slice(lineEnd + 1);
        if (!raw) continue;
        let parsed;
        try { parsed = JSON.parse(raw); } catch { continue; }
        if (parsed?.error) throw new ProviderError(maskSecretText(parsed.error, key));
        const text = parsed?.message?.content;
        if (typeof text === 'string' && text) yield text;
        if (parsed?.done === true) return;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

function cleanMessages(messages, systemPrompt) {
  const out = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!content) continue;
    out.push({ role: msg.role, content: content.slice(0, 12000) });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return { messages: out, system: String(systemPrompt ?? '').trim().slice(0, 4000) };
}

/**
 * Stream a chat completion using whichever wire protocol the provider speaks.
 * Yields text chunks only; callers accumulate them.
 */
export async function* streamChat(provider, { key = '', baseUrl = '', model, messages, systemPrompt = '', signal, timeoutMs = 180000 } = {}) {
  const base = normalizeBase(baseUrl || provider.baseUrl);
  if (!base) throw new ProviderError('尚未配置 Base URL');
  if (!model || typeof model !== 'string') throw new ProviderError('尚未选择模型');
  if (!key && !provider.allowNoKey) throw new ProviderError('尚未配置 API Key');
  const clean = cleanMessages(messages, systemPrompt);
  if (!clean.messages.length) throw new ProviderError('没有可发送的消息');

  if (provider.protocol === 'anthropic') {
    const url = joinUrl(base, provider.chatPath || '/messages');
    const res = await fetch(url, withTimeout({
      method: 'POST',
      headers: authHeaders(provider, key, true),
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        ...(clean.system ? { system: clean.system } : {}),
        messages: clean.messages,
        stream: true,
      }),
      signal,
    }, timeoutMs));
    yield* anthropicTextStream(res, key);
    return;
  }

  if (provider.protocol === 'gemini') {
    const path = `/models/${encodeURIComponent(cleanModelId(model))}:streamGenerateContent?alt=sse`;
    const url = joinUrl(base, path);
    const contents = clean.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    const res = await fetch(url, withTimeout({
      method: 'POST',
      headers: authHeaders(provider, key, true),
      body: JSON.stringify({
        contents,
        ...(clean.system ? { systemInstruction: { parts: [{ text: clean.system }] } } : {}),
        generationConfig: { temperature: 0.7, maxOutputTokens: 2048 },
      }),
      signal,
    }, timeoutMs));
    yield* geminiTextStream(res, key);
    return;
  }

  if (provider.protocol === 'ollama') {
    const url = joinUrl(base, provider.chatPath || '/api/chat');
    const payloadMessages = [
      ...(clean.system ? [{ role: 'system', content: clean.system }] : []),
      ...clean.messages,
    ];
    const res = await fetch(url, withTimeout({
      method: 'POST',
      headers: authHeaders(provider, key, true),
      body: JSON.stringify({ model, messages: payloadMessages, stream: true }),
      signal,
    }, timeoutMs));
    yield* ollamaTextStream(res, key);
    return;
  }

  // OpenAI-compatible Chat Completions (OpenAI, xAI, DeepSeek, Mistral, Groq,
  // OpenRouter, Together, Moonshot, Alibaba compatible mode, custom services).
  const url = joinUrl(base, provider.chatPath || '/chat/completions');
  const payloadMessages = [
    ...(clean.system ? [{ role: 'system', content: clean.system }] : []),
    ...clean.messages,
  ];
  const res = await fetch(url, withTimeout({
    method: 'POST',
    headers: {
      ...authHeaders(provider, key, true),
      ...(provider.id === 'openrouter' ? { 'HTTP-Referer': 'http://127.0.0.1', 'X-Title': 'CLT ORBITAL AI Bridge' } : {}),
    },
    body: JSON.stringify({ model, messages: payloadMessages, stream: true }),
    signal,
  }, timeoutMs));
  yield* openaiTextStream(res, key);
}

export const CHAT_PROTOCOL_PROVIDERS = PROVIDER_DEFS.map((p) => ({ id: p.id, protocol: p.protocol, modelListKind: p.modelListKind }));

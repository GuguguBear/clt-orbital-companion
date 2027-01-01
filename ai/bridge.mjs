/**
 * CLT // ORBITAL - local AI Bridge.
 *
 * A loopback-only service that owns provider credentials and talks to external
 * model APIs on behalf of the wallpaper HUD. The wallpaper only receives a
 * short-lived visual state over WebSocket; API keys never leave this process.
 *
 * Served console:  http://127.0.0.1:<port>/
 * HUD WebSocket:   ws://127.0.0.1:<port>/ws?token=<shared token>
 * HTTP API:        /api/* with X-CLT-AI-Token or Authorization: Bearer
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DesktopVoice,
  assistantTempRecordingPath,
  cleanupStaleAssistantTempArtifacts,
  isAssistantTempRecordingPath,
  probeNeuralTts,
} from './assistantVoice.mjs';
import {
  ASSISTANT_PERSONAS,
  ASSISTANT_STT_LANGUAGES,
  ASSISTANT_VOICE_TEST_TEXT,
  ASSISTANT_VOICES,
  DEFAULT_ASSISTANT_SETTINGS,
  assistantVoiceErrorMessage,
  buildAssistantSystemPrompt,
  buildDesktopAssistantContext,
  prepareAssistantSpeech,
} from './assistant.mjs';
import {
  ProviderError,
  PROVIDER_DEFS,
  getProviderDef,
  listProviderModels,
  sortAndNormalizeModels,
  streamChat,
} from './providers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const AI_BRIDGE_VERSION = readPackageVersion();
export const AI_BRIDGE_SERVER = 'clt-ai-bridge';
export const AI_HUD_IDLE_AFTER_DONE_MS = 10000;
const DEFAULT_REFRESH_MS = 6 * 60 * 60 * 1000;
const MIN_REFRESH_MS = 60 * 1000;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_MESSAGES = 24;
const MAX_MESSAGE_CHARS = 12000;
const MAX_TOTAL_CHARS = 60000;
const MAX_ASSISTANT_CHARS = 32000;
const MAX_HUD_USER_CHARS = 1600;
const MAX_HUD_ASSISTANT_CHARS = 6000;
const MAX_ERROR_CHARS = 360;
const MAX_ASSISTANT_HISTORY_MESSAGES = 12;
const MAX_ASSISTANT_HISTORY_CHARS = 24000;
const MAX_ASSISTANT_AUDIO_BYTES = 4 * 1024 * 1024;
const HEARTBEAT_MS = 30000;
const MODEL_TIMEOUT_MS = 20000;
const CHAT_TIMEOUT_MS = 180000;
const VALID_MODEL_KINDS = new Set(['chat', 'embedding', 'audio', 'image', 'video', 'moderation']);
const PRESENCE_PHASES = new Set(['listening', 'speaking', 'done', 'idle', 'error']);
const MAX_MODELS_PER_PROVIDER = 5000;

const DEFAULT_SYSTEM_PROMPT = [
  '你是 CLT // ORBITAL 桌面 HUD 的 AI 助手。',
  '作为 HUD 里的智能核心，用简洁、准确、可执行的方式回答。',
  '默认使用用户当前使用的语言；除非用户要求细节，否则优先给出直接答案，避免冗长客套。',
  '不要声称能读取系统遥测、通知、屏幕、剪贴板或文件，除非用户在对话中提供了这些内容。',
].join('\n');

const STATIC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
};
const ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
/* Same-origin font files for the console. Keep this an explicit allow-list:
   the console never loads a CDN, an external stylesheet, or a user-supplied
   path, and the strict font-src 'self' policy stays intact. */
const CONSOLE_FONT_FILES = [
  'Rajdhani-Regular.woff2',
  'Rajdhani-SemiBold.woff2',
  'Rajdhani-Bold.woff2',
  'Orbitron-Medium.woff2',
  'JetBrainsMono-Regular.woff2',
  'JetBrainsMono-Medium.woff2',
  'JetBrainsMono-SemiBold.woff2',
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest();
}

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}

export function defaultAiDataDir(env = process.env) {
  const override = typeof env.CLT_AI_DATA_DIR === 'string' ? env.CLT_AI_DATA_DIR.trim() : '';
  if (override) return resolve(override);
  const base = env.APPDATA
    || (env.USERPROFILE ? join(env.USERPROFILE, 'AppData', 'Roaming') : join(homedir(), 'AppData', 'Roaming'));
  return join(base, 'CLT-ORBITAL');
}

function assistantSttKind(def) {
  if (!def) return '';
  if (typeof def.sttKind === 'string' && def.sttKind) return def.sttKind;
  return def.protocol === 'openai' ? 'openai' : '';
}

function deepseekAsrEndpoint(base) {
  const root = String(base || '').trim().replace(/\/+$/, '');
  if (/\/tools\/asr$/i.test(root)) return root;
  if (/\/v1$/i.test(root)) return `${root}/tools/asr`;
  return `${root}/v1/tools/asr`;
}

function resolveRefreshInterval(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_REFRESH_MS;
  const n = Number(value);
  if (!Number.isFinite(n) || n < MIN_REFRESH_MS) return DEFAULT_REFRESH_MS;
  return Math.min(Math.round(n), 30 * 24 * 60 * 60 * 1000);
}

function resolveExplicitInterval(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_REFRESH_MS;
  return Math.min(Math.max(Math.round(n), 50), 30 * 24 * 60 * 60 * 1000);
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (origin === 'null' || origin.startsWith('file://')) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:')
      && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname);
  } catch {
    return false;
  }
}

function validateBaseUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length > 500) throw new HttpError(400, 'Base URL 过长（最多 500 字符）');
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new HttpError(400, 'Base URL 无效，请输入 http:// 或 https:// 开头的地址');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'Base URL 只支持 http:// 或 https://');
  if (u.username || u.password) throw new HttpError(400, 'Base URL 不能包含用户名或密码');
  if (u.hash) throw new HttpError(400, 'Base URL 不能包含 # 片段');
  return text.replace(/\/+$/, '');
}

function validateKey(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'API Key 必须是字符串');
  const text = value.trim();
  if (text.length > 512) throw new HttpError(400, 'API Key 过长（最多 512 字符）');
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new HttpError(400, 'API Key 包含非法控制字符');
  return text;
}

function maskSecret(key) {
  if (!key) return '';
  if (key.length <= 10) return '••••••••';
  return `••••••••${key.slice(-4)}`;
}

function redactText(value, key = '') {
  let out = String(value ?? '');
  if (key) out = out.split(key).join('[redacted]');
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_CHARS);
}

function cleanError(err, key = '') {
  if (!err) return '未知错误';
  if (err.name === 'TimeoutError') return '请求超时';
  if (err.name === 'AbortError') return '已中止';
  const code = typeof err.code === 'string' ? err.code : '';
  let message = '';
  if (err instanceof ProviderError) message = err.message;
  else if (err instanceof HttpError) message = err.message;
  else if (err.message) message = err.message;
  else message = String(err);
  if (!message && code) message = code;
  if (/fetch failed/i.test(message)) message = code ? `无法连接厂商 API（${code}）` : '无法连接厂商 API';
  if (/invalid url|failed to parse url/i.test(message)) message = 'Base URL 无效';
  return redactText(message || code || '未知错误', key) || '未知错误';
}

/** Clean multi-line dialogue while keeping ordinary line breaks for the HUD. */
function clipDialogue(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .slice(0, max);
}

function normalizeMessages(input) {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, '消息列表不能为空');
  if (input.length > MAX_MESSAGES) throw new HttpError(400, `一次最多发送 ${MAX_MESSAGES} 条消息`);
  let total = 0;
  const messages = [];
  for (const raw of input) {
    if (!raw || (raw.role !== 'user' && raw.role !== 'assistant')) throw new HttpError(400, '消息角色只能是 user 或 assistant');
    if (typeof raw.content !== 'string') throw new HttpError(400, '消息内容必须是文本');
    const content = raw.content.trim();
    if (!content) throw new HttpError(400, '消息内容不能为空');
    if (content.length > MAX_MESSAGE_CHARS) throw new HttpError(400, `单条消息最多 ${MAX_MESSAGE_CHARS} 字符`);
    total += content.length;
    messages.push({ role: raw.role, content });
  }
  if (total > MAX_TOTAL_CHARS) throw new HttpError(400, `一次对话总长度最多 ${MAX_TOTAL_CHARS} 字符，请新建对话或缩短内容`);
  const last = messages[messages.length - 1];
  if (last.role !== 'user') throw new HttpError(400, '最后一条消息必须来自用户');
  if (!messages.some((m) => m.role === 'user')) throw new HttpError(400, '至少需要一条用户消息');
  return messages;
}

function sanitizeCachedModels(rows) {
  if (!Array.isArray(rows)) return [];
  const out = sortAndNormalizeModels(rows.filter((row) => row && typeof row === 'object' && typeof row.id === 'string'));
  return out
    .slice(0, MAX_MODELS_PER_PROVIDER)
    .map((m) => ({
      id: m.id,
      name: typeof m.name === 'string' ? m.name.slice(0, 180) : m.id,
      created: typeof m.created === 'number' && Number.isFinite(m.created) ? m.created : null,
      kind: VALID_MODEL_KINDS.has(m.kind) ? m.kind : 'chat',
      contextLength: typeof m.contextLength === 'number' && Number.isFinite(m.contextLength) && m.contextLength > 0
        ? Math.round(Math.min(m.contextLength, 100_000_000))
        : null,
    }));
}

function emptyConfig() {
  return {
    version: 1,
    activeProvider: '',
    activeModel: '',
    providers: {},
    assistant: { ...DEFAULT_ASSISTANT_SETTINGS },
  };
}

function emptyCache() {
  return { version: 1, providers: {} };
}

function readStatic(name) {
  return readFileSync(join(__dirname, name));
}

function writeAtomic(path, text) {
  const temp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  return (async () => {
    try {
      await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 });
      await rename(temp, path);
      try { await chmod(path, 0o600); } catch { /* Windows ignores POSIX modes. */ }
    } catch (err) {
      try { await rm(temp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  })();
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    ...STATIC_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, extraHeaders = {}) {
  sendJson(res, status, { ok: false, error: message }, extraHeaders);
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      rejectBody(new HttpError(413, '请求体过大'));
      return;
    }
    const chunks = [];
    let size = 0;
    let finished = false;
    const fail = (err) => {
      if (finished) return;
      finished = true;
      rejectBody(err);
    };
    req.on('data', (chunk) => {
      if (finished) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        fail(new HttpError(413, '请求体过大'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (finished) return;
      finished = true;
      if (!size) { resolveBody({}); return; }
      const type = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!type.startsWith('application/json')) {
        rejectBody(new HttpError(415, '请求必须使用 application/json'));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          rejectBody(new HttpError(400, '请求体必须是 JSON 对象'));
          return;
        }
        resolveBody(parsed);
      } catch {
        rejectBody(new HttpError(400, '请求体不是有效的 JSON'));
      }
    });
    req.on('error', () => fail(new HttpError(400, '读取请求体失败')));
    req.on('aborted', () => fail(new HttpError(400, '请求已中断')));
  });
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header === 'string' && /^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return '';
}

function providedToken(req) {
  const direct = req.headers['x-clt-ai-token'];
  if (typeof direct === 'string' && direct) return direct;
  return bearerToken(req);
}

function sendNdjson(res, payload) {
  if (res.destroyed || res.writableEnded) return false;
  try {
    res.write(`${JSON.stringify(payload)}\n`);
    return true;
  } catch {
    return false;
  }
}

class AiBridge {
  constructor(options = {}) {
    const token = String(options.token ?? '');
    if (!token) throw new Error('AI Bridge requires a non-empty token');
    const port = options.port === undefined ? 17891 : Number(options.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid AI Bridge port');
    this.token = token;
    this.requestedPort = port;
    this.port = port;
    this.host = '127.0.0.1';
    this.env = options.env ?? process.env;
    this.verbose = options.verbose === true;
    this.log = options.log ?? ((...args) => console.log(...args));
    this.warn = options.warn ?? ((...args) => console.error(...args));
    this.now = options.now ?? Date.now;
    this.assistantRequested = options.assistant === true || Boolean(options.assistantVoice);
    this.assistantVoiceOption = options.assistantVoice ?? null;
    this.getDesktopSnapshot = typeof options.getDesktopSnapshot === 'function' ? options.getDesktopSnapshot : null;
    this.dataDir = options.dataDir ? resolve(String(options.dataDir)) : defaultAiDataDir(this.env);
    this.configPath = join(this.dataDir, 'ai-config.json');
    this.cachePath = join(this.dataDir, 'ai-models.json');
    this.refreshIntervalMs = options.refreshIntervalMs !== undefined
      ? resolveExplicitInterval(options.refreshIntervalMs)
      : resolveRefreshInterval(this.env.CLT_AI_MODEL_REFRESH_MS);
    this.idleAfterDoneMs = Number.isFinite(options.idleAfterDoneMs) && options.idleAfterDoneMs >= 0
      ? Math.min(Number(options.idleAfterDoneMs), 10 * 60 * 1000)
      : AI_HUD_IDLE_AFTER_DONE_MS;
    this.config = emptyConfig();
    this.state = { phase: 'idle', provider: '', model: '', userText: '', assistantText: '', error: '' };
    this.providers = new Map();
    for (const def of PROVIDER_DEFS) {
      this.providers.set(def.id, {
        def,
        models: [],
        updatedAt: null,
        lastAttemptAt: null,
        error: '',
        refreshing: false,
        refreshPromise: null,
      });
    }
    this.clients = new Set();
    this.httpServer = null;
    this.wss = null;
    this.wsHeartbeat = null;
    this.refreshTimer = null;
    this.idleTimer = null;
    this.activeChat = null;
    this.assistant = {
      voice: null,
      voiceReady: false,
      hotkey: '',
      hotkeyRegistered: false,
      culture: '',
      recognizers: 0,
      voices: 0,
      voiceError: '',
      listening: false,
      speaking: false,
      pendingTurn: null,
      pendingSpeech: null,
      speechTest: null,
      lastSpeech: null,
      edgeTtsAvailable: null,
      transcribeController: null,
      history: [],
      turn: null,
      speakToken: 0,
    };
    this.closing = false;
    this.persistChain = Promise.resolve();
    this.persistSeq = 0;
    this.initialRefresh = Promise.resolve();
    this.lastPersistError = null;
    const adminBody = Buffer.from(
      readStatic('admin.html').toString('utf8').split('__CLT_VERSION__').join(AI_BRIDGE_VERSION),
      'utf8',
    );
    this.assets = {
      '/': { body: adminBody, type: 'text/html; charset=utf-8' },
      '/index.html': { body: adminBody, type: 'text/html; charset=utf-8' },
      '/admin.html': { body: adminBody, type: 'text/html; charset=utf-8' },
      '/admin.css': { body: readStatic('admin.css'), type: 'text/css; charset=utf-8' },
      '/admin.js': { body: readStatic('admin.js'), type: 'text/javascript; charset=utf-8' },
      ...Object.fromEntries(CONSOLE_FONT_FILES.map((name) => [
        `/assets/fonts/${name}`,
        { body: readStatic(`assets/fonts/${name}`), type: 'font/woff2' },
      ])),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */

  async readJsonFile(path) {
    let text;
    try {
      text = await readFile(path, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      this.warn(`[ai] cannot read ${path === this.configPath ? 'config' : 'model cache'}; using an empty state (${err.code ?? 'error'})`);
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      // Keep the unreadable file for manual recovery instead of silently erasing it.
      try { await copyFile(path, `${path}.corrupt-${this.now()}.bak`); } catch { /* ignore */ }
      this.warn(`[ai] ${path === this.configPath ? 'config' : 'model cache'} is not valid JSON; kept as a .corrupt backup and using an empty state`);
      return null;
    }
  }

  async loadState() {
    const rawConfig = await this.readJsonFile(this.configPath);
    this.config = emptyConfig();
    if (rawConfig && rawConfig.version === 1 && typeof rawConfig === 'object') {
      const activeProvider = typeof rawConfig.activeProvider === 'string' && getProviderDef(rawConfig.activeProvider)
        ? rawConfig.activeProvider
        : '';
      this.config.activeProvider = activeProvider;
      this.config.activeModel = typeof rawConfig.activeModel === 'string' && rawConfig.activeModel
        ? rawConfig.activeModel.trim().slice(0, 200)
        : '';
      if (!activeProvider) this.config.activeModel = '';
      const storedProviders = rawConfig.providers && typeof rawConfig.providers === 'object' && !Array.isArray(rawConfig.providers)
        ? rawConfig.providers
        : {};
      for (const def of PROVIDER_DEFS) {
        const raw = storedProviders[def.id];
        if (!raw || typeof raw !== 'object') continue;
        const entry = {};
        if (typeof raw.apiKey === 'string' && raw.apiKey.trim() && raw.apiKey.trim().length <= 512 && !/[\u0000-\u001f\u007f]/.test(raw.apiKey.trim())) {
          entry.apiKey = raw.apiKey.trim();
        }
        if (def.editableBaseUrl && typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) {
          try { entry.baseUrl = validateBaseUrl(raw.baseUrl); } catch { /* ignore an invalid persisted override */ }
        }
        if (entry.apiKey || entry.baseUrl) this.config.providers[def.id] = entry;
      }
      const storedAssistant = rawConfig.assistant && typeof rawConfig.assistant === 'object' && !Array.isArray(rawConfig.assistant)
        ? rawConfig.assistant
        : {};
      this.config.assistant.desktopContext = storedAssistant.desktopContext === true;
      this.config.assistant.speech = storedAssistant.speech !== false;
      if (ASSISTANT_VOICES.some((voice) => voice.id === storedAssistant.voice)) this.config.assistant.voice = storedAssistant.voice;
      if (ASSISTANT_PERSONAS.some((persona) => persona.id === storedAssistant.persona)) this.config.assistant.persona = storedAssistant.persona;
      if (storedAssistant.sttEngine === 'local' || storedAssistant.sttEngine === 'cloud') this.config.assistant.sttEngine = storedAssistant.sttEngine;
      if (storedAssistant.sttProvider === '' || (typeof storedAssistant.sttProvider === 'string' && getProviderDef(storedAssistant.sttProvider))) {
        this.config.assistant.sttProvider = storedAssistant.sttProvider ?? '';
      }
      if (typeof storedAssistant.sttModel === 'string' && storedAssistant.sttModel.trim()) {
        this.config.assistant.sttModel = storedAssistant.sttModel.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
      }
      if (ASSISTANT_STT_LANGUAGES.includes(storedAssistant.sttLanguage)) this.config.assistant.sttLanguage = storedAssistant.sttLanguage;
    }

    const rawCache = await this.readJsonFile(this.cachePath);
    for (const runtime of this.providers.values()) {
      runtime.models = [];
      runtime.updatedAt = null;
      runtime.lastAttemptAt = null;
      runtime.error = '';
    }
    if (rawCache && rawCache.version === 1 && rawCache.providers && typeof rawCache.providers === 'object') {
      for (const [id, runtime] of this.providers) {
        const raw = rawCache.providers[id];
        if (!raw || typeof raw !== 'object') continue;
        runtime.models = sanitizeCachedModels(raw.models);
        runtime.updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : null;
        runtime.lastAttemptAt = Number.isFinite(raw.lastAttemptAt) ? raw.lastAttemptAt : null;
        runtime.error = typeof raw.error === 'string' ? redactText(raw.error) : '';
      }
    }
    // Hydrate the HUD identity from the persisted selection, then fill only what is empty.
    this.state.provider = this.config.activeProvider;
    this.state.model = this.config.activeModel;
    this.ensureActiveSelection({ persist: true, broadcast: false });
  }

  cacheSnapshot() {
    const providers = {};
    for (const [id, runtime] of this.providers) {
      providers[id] = {
        models: runtime.models,
        updatedAt: runtime.updatedAt,
        lastAttemptAt: runtime.lastAttemptAt,
        error: runtime.error,
      };
    }
    return { version: 1, providers };
  }

  /**
   * Queue one atomic snapshot write. Capturing JSON now makes concurrent
   * provider refreshes deterministic without letting them clobber each other.
   */
  persistState() {
    const configText = JSON.stringify(this.config, null, 2);
    const cacheText = JSON.stringify(this.cacheSnapshot(), null, 2);
    this.persistChain = this.persistChain.catch(() => {}).then(async () => {
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      await writeAtomic(this.configPath, configText);
      await writeAtomic(this.cachePath, cacheText);
    });
    this.persistChain.catch((err) => {
      this.lastPersistError = err;
      if (this.verbose) this.warn(`[ai] could not write local AI state (${err.code ?? 'error'})`);
    });
    return this.persistChain;
  }

  /* ------------------------------------------------------------------ */
  /* Provider metadata & configuration                                   */
  /* ------------------------------------------------------------------ */

  resolveProvider(def) {
    const stored = this.config.providers[def.id] ?? {};
    let key = typeof stored.apiKey === 'string' ? stored.apiKey : '';
    let keySource = key ? 'stored' : 'none';
    let envKeyName = '';
    if (!key) {
      for (const name of def.envKeys) {
        const value = typeof this.env[name] === 'string' ? this.env[name].trim() : '';
        if (value) { key = value; keySource = 'env'; envKeyName = name; break; }
      }
    }
    let envBaseValue = '';
    let envBaseName = '';
    for (const name of def.envBase) {
      const value = typeof this.env[name] === 'string' ? this.env[name].trim() : '';
      if (value) { envBaseValue = value.replace(/\/+$/, ''); envBaseName = name; break; }
    }
    let baseUrl = stored.baseUrl || envBaseValue || def.baseUrl || '';
    let baseUrlSource = stored.baseUrl ? 'stored' : envBaseValue ? 'env' : def.baseUrl ? 'default' : 'none';
    return { key, keySource, envKeyName, baseUrl, baseUrlSource, envBaseName, storedBaseUrl: stored.baseUrl ?? '', hasStoredKey: Boolean(stored.apiKey) };
  }

  canCallProvider(def, resolved = this.resolveProvider(def)) {
    if (def.id === 'ollama') return Boolean(resolved.baseUrl);
    if (def.allowNoKey) return Boolean(resolved.baseUrl);
    return Boolean(resolved.key && resolved.baseUrl);
  }

  autoRefreshTargets() {
    const out = [];
    for (const def of PROVIDER_DEFS) {
      const resolved = this.resolveProvider(def);
      if (!resolved.baseUrl) continue;
      if (def.id === 'ollama') out.push(def.id);
      else if (resolved.key) out.push(def.id);
      else if (def.allowNoKey && (resolved.storedBaseUrl || resolved.baseUrlSource === 'env')) out.push(def.id);
    }
    return out;
  }

  chatModels(runtime) {
    return runtime.models.filter((m) => m.kind === 'chat');
  }

  candidateScore(def, resolved) {
    if (resolved.keySource === 'stored' || resolved.keySource === 'env') return 0;
    if (def.allowNoKey) return 1;
    if (def.id === 'ollama') return 2;
    return 3;
  }

  /**
   * Pick a current model only when there is no explicit selection (or the model
   * slot is empty after a credential/list reset). Never silently replace an
   * explicit model that disappears from a provider's catalogue.
   */
  ensureActiveSelection({ persist = true, broadcast = true } = {}) {
    let changed = false;
    const configured = this.providers.get(this.config.activeProvider);
    if (this.config.activeProvider && !configured) {
      this.config.activeProvider = '';
      this.config.activeModel = '';
      changed = true;
    }
    if (!this.config.activeProvider) {
      const candidates = [];
      for (const runtime of this.providers.values()) {
        const resolved = this.resolveProvider(runtime.def);
        if (!this.canCallProvider(runtime.def, resolved)) continue;
        const models = this.chatModels(runtime);
        if (!models.length) continue;
        candidates.push({ runtime, models, score: this.candidateScore(runtime.def, resolved) });
      }
      candidates.sort((a, b) => a.score - b.score);
      if (candidates.length) {
        const winner = candidates[0];
        this.config.activeProvider = winner.runtime.def.id;
        this.config.activeModel = winner.models[0].id;
        changed = true;
      }
    } else if (configured && !this.config.activeModel) {
      const resolved = this.resolveProvider(configured.def);
      if (this.canCallProvider(configured.def, resolved)) {
        const first = this.chatModels(configured)[0];
        if (first) {
          this.config.activeModel = first.id;
          changed = true;
        }
      }
    }
    if (!changed) return false;
    if (!this.activeChat) {
      this.state.provider = this.config.activeProvider;
      this.state.model = this.config.activeModel;
    }
    if (persist) {
      this.persistState().catch(() => { /* surfaced through lastPersistError */ });
    }
    if (broadcast) {
      this.broadcastEnvelope(this.helloEnvelope());
      this.broadcastEnvelope(this.stateEnvelope());
    }
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Public snapshots (never include credentials)                        */
  /* ------------------------------------------------------------------ */

  providerSnapshot(runtime) {
    const def = runtime.def;
    const resolved = this.resolveProvider(def);
    return {
      id: def.id,
      name: def.name,
      region: def.region,
      protocol: def.protocol,
      modelListKind: def.modelListKind,
      note: def.note,
      docsUrl: def.docsUrl,
      editableBaseUrl: def.editableBaseUrl !== false,
      allowNoKey: Boolean(def.allowNoKey || def.id === 'ollama'),
      sttKind: assistantSttKind(def),
      envKeys: def.envKeys.slice(),
      envBaseNames: def.envBase.slice(),
      baseUrl: resolved.baseUrl,
      baseUrlSource: resolved.baseUrlSource,
      storedBaseUrl: resolved.storedBaseUrl,
      keySource: resolved.keySource,
      keyPresent: Boolean(resolved.key),
      keyMask: maskSecret(resolved.key),
      storedKeyPresent: resolved.hasStoredKey,
      envKeyName: resolved.envKeyName,
      envBaseName: resolved.envBaseName,
      models: runtime.models,
      modelCount: runtime.models.length,
      updatedAt: runtime.updatedAt,
      lastAttemptAt: runtime.lastAttemptAt,
      error: runtime.error,
      refreshing: runtime.refreshing,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Desktop assistant: voice, read-only context and local session       */
  /* ------------------------------------------------------------------ */

  assistantPayload() {
    const stt = this.resolveAssistantSttTarget();
    const last = this.assistant.lastSpeech;
    return {
      enabled: this.assistantRequested,
      voiceReady: this.assistant.voiceReady,
      hotkey: this.assistant.hotkey,
      hotkeyRegistered: this.assistant.hotkeyRegistered,
      culture: this.assistant.culture,
      recognizers: this.assistant.recognizers,
      voices: this.assistant.voices,
      listening: this.assistant.listening,
      speaking: this.assistant.speaking,
      testingSpeech: Boolean(this.assistant.speechTest),
      busy: Boolean(
        this.activeChat
        || this.assistant.turn
        || this.assistant.listening
        || this.assistant.speaking
        || this.assistant.speechTest
      ),
      desktopContext: this.config.assistant.desktopContext,
      speech: this.config.assistant.speech,
      voice: this.config.assistant.voice,
      persona: this.config.assistant.persona,
      sttEngine: this.config.assistant.sttEngine,
      sttProvider: this.config.assistant.sttProvider,
      sttModel: this.config.assistant.sttModel,
      sttLanguage: this.config.assistant.sttLanguage,
      sttReady: stt.ok === true,
      sttMessage: stt.ok ? '' : String(stt.message || '').slice(0, 240),
      edgeTtsAvailable: this.assistant.edgeTtsAvailable,
      lastSpeech: last
        ? {
          requestedVoice: String(last.requestedVoice || 'windows').slice(0, 80),
          engine: last.engine === 'edge' ? 'edge' : 'windows',
          fallback: last.fallback === true,
          fallbackReason: String(last.fallbackReason || '').slice(0, 40),
          ok: last.ok === true ? true : last.ok === false ? false : null,
          interrupted: last.interrupted === true,
          at: Number.isFinite(last.at) ? last.at : null,
        }
        : null,
      historyMessages: this.assistant.history.length,
      error: this.assistant.voiceError,
    };
  }

  startAssistantVoice() {
    if (this.assistant.voice || this.closing || !this.assistantRequested) return;
    const voice = this.assistantVoiceOption ?? new DesktopVoice({
      verbose: this.verbose,
      log: this.log,
      warn: this.warn,
    });
    this.assistant.voice = voice;
    voice.on('ready', (info) => this.onAssistantVoiceReady(info));
    voice.on('hotkey', () => this.toggleAssistantListening());
    voice.on('transcript', (payload) => void this.onAssistantTranscript(payload));
    voice.on('recorded', (payload) => void this.onAssistantRecorded(payload));
    voice.on('voice-error', (payload) => this.onAssistantVoiceError(payload));
    voice.on('speak-start', (payload) => this.onAssistantSpeakStart(payload));
    voice.on('speak-end', (payload) => this.onAssistantSpeakEnd(payload));
    if (typeof voice.start === 'function') voice.start();
  }

  onAssistantVoiceReady(info = {}) {
    if (this.closing) return;
    this.assistant.voiceReady = true;
    this.assistant.hotkey = typeof info.hotkey === 'string' ? info.hotkey.slice(0, 80) : '';
    this.assistant.hotkeyRegistered = info.hotkeyRegistered !== false;
    this.assistant.culture = typeof info.culture === 'string' ? info.culture.slice(0, 32) : '';
    this.assistant.recognizers = Number.isFinite(info.recognizers) ? info.recognizers : 0;
    this.assistant.voices = Number.isFinite(info.voices) ? info.voices : 0;
    this.assistant.voiceError = '';
    if (this.verbose) {
      const hotkey = this.assistant.hotkeyRegistered ? this.assistant.hotkey : 'tray only';
      this.log(`[ai] desktop voice ready${hotkey ? ` · ${hotkey}` : ''}${this.assistant.culture ? ` · ${this.assistant.culture}` : ''}`);
    }
    this.broadcastEnvelope(this.helloEnvelope());
    this.broadcastEnvelope(this.stateEnvelope());
  }

  onAssistantVoiceError(payload = {}) {
    if (this.closing) return;
    const source = String(payload.source || '');
    const reason = String(payload.reason || '');
    const message = assistantVoiceErrorMessage(reason);
    if (source === 'hotkey') {
      this.cancelAssistantSpeechTest('语音组件已断开，试听已中止');
      this.assistant.voiceReady = false;
      this.assistant.voiceError = message;
      if (this.assistant.listening) {
        this.assistant.listening = false;
        if (this.assistant.transcribeController) {
          try { this.assistant.transcribeController.abort(); } catch { /* ignore */ }
          this.assistant.transcribeController = null;
        }
        this.assistant.pendingTurn = null;
        try { this.assistant.voice?.cancelListening?.(); } catch { /* ignore */ }
      }
      if (this.assistant.speaking) {
        this.stopAssistantSpeech();
        this.setPhase('done', { userText: this.state.userText, assistantText: this.state.assistantText, error: '' }, { broadcast: true, scheduleIdle: true });
      }
      this.broadcastEnvelope(this.helloEnvelope());
      this.broadcastEnvelope(this.stateEnvelope());
      if (this.verbose) this.warn(`[ai] desktop voice unavailable: ${reason}`);
      return;
    }
    if (source === 'listen' && this.assistant.listening) {
      this.assistant.listening = false;
      if (this.assistant.transcribeController) {
        try { this.assistant.transcribeController.abort(); } catch { /* ignore */ }
        this.assistant.transcribeController = null;
      }
      this.assistant.pendingTurn = null;
      this.setPhase('error', {
        userText: '',
        assistantText: '',
        error: message,
      }, { broadcast: true, scheduleIdle: true });
      return;
    }
    if (source === 'speak' && this.assistant.speaking) {
      this.assistant.speaking = false;
      this.setPhase('done', { userText: this.state.userText, assistantText: this.state.assistantText, error: '' }, { broadcast: true, scheduleIdle: true });
      return;
    }
    if (this.verbose) this.warn(`[ai] desktop voice error (${source || 'unknown'}): ${reason}`);
  }

  canStartAssistantVoice() {
    if (!this.assistant.voiceReady) {
      return { ok: false, message: assistantVoiceErrorMessage('voice-not-ready') };
    }
    if (this.activeChat || this.assistant.turn) {
      return { ok: false, message: '另一条对话正在生成，请稍候或先停止当前回答。' };
    }
    const def = getProviderDef(this.config.activeProvider);
    const runtime = def ? this.providers.get(def.id) : null;
    const model = this.config.activeModel;
    if (!def || !runtime || !model) {
      return { ok: false, message: '请先在 AI 控制台选择厂商和文本模型。' };
    }
    const selected = runtime.models.find((m) => m.id === model);
    if (!selected || selected.kind !== 'chat') {
      return { ok: false, message: '当前模型不可用，请在 AI 控制台刷新模型列表。' };
    }
    const resolved = this.resolveProvider(def);
    if (!this.canCallProvider(def, resolved)) {
      return { ok: false, message: '当前厂商尚未配置可用的 API Key 或 Base URL。' };
    }
    const stt = this.resolveAssistantSttTarget();
    if (!stt.ok) return { ok: false, message: stt.message };
    return { ok: true, message: '', stt };
  }

  resolveAssistantSttTarget() {
    const source = this.config.assistant;
    const engine = source.sttEngine === 'cloud' ? 'cloud' : 'local';
    if (engine !== 'cloud') return { ok: true, engine: 'local' };
    const providerId = typeof source.sttProvider === 'string' && source.sttProvider
      ? source.sttProvider
      : this.config.activeProvider;
    if (!providerId) {
      return { ok: false, message: '云端语音识别尚未选择转写厂商；请在「语音设置」中选择 DeepSeek 或支持 /audio/transcriptions 的 OpenAI 兼容厂商。' };
    }
    const def = getProviderDef(providerId);
    if (!def) return { ok: false, message: '云端语音识别所选转写厂商不存在，请重新选择。' };
    const kind = assistantSttKind(def);
    if (!kind) {
      return { ok: false, message: '云端语音识别仅支持 DeepSeek 或提供 /audio/transcriptions 的 OpenAI 兼容厂商；请重新选择转写厂商。' };
    }
    const runtime = this.providers.get(def.id);
    const resolved = this.resolveProvider(def);
    if (!runtime || !this.canCallProvider(def, resolved)) {
      const requirement = kind === 'deepseek'
        ? 'DeepSeek 官方 ASR'
        : '支持 /audio/transcriptions 的 OpenAI 兼容厂商';
      return { ok: false, message: `转写厂商「${def.name}」尚未配置可用的 API Key 或 Base URL；云端识别需要${requirement}。` };
    }
    const base = String(resolved.baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return { ok: false, message: `转写厂商「${def.name}」缺少 Base URL。` };
    if (kind === 'deepseek') {
      return {
        ok: true,
        engine: 'cloud',
        kind,
        provider: def,
        resolved,
        model: '',
        endpoint: deepseekAsrEndpoint(base),
        language: 'auto',
      };
    }
    const model = typeof source.sttModel === 'string' ? source.sttModel.trim() : '';
    if (!model) return { ok: false, message: '请在控制台「语音设置」中填写转写模型，例如 whisper-1 或 whisper-large-v3-turbo。' };
    const endpoint = /\/audio\/transcriptions$/i.test(base) ? base : `${base}/audio/transcriptions`;
    return {
      ok: true,
      engine: 'cloud',
      kind,
      provider: def,
      resolved,
      model,
      endpoint,
      language: ASSISTANT_STT_LANGUAGES.includes(source.sttLanguage) ? source.sttLanguage : 'auto',
    };
  }

  assistantPromptForRequest() {
    let context = '';
    if (this.config.assistant.desktopContext) {
      let snapshot = null;
      if (this.getDesktopSnapshot) {
        try { snapshot = this.getDesktopSnapshot(); } catch { snapshot = null; }
      }
      context = buildDesktopAssistantContext(snapshot, this.now());
    }
    const persona = this.assistant.turn?.style?.persona ?? this.config.assistant.persona;
    return buildAssistantSystemPrompt(context, persona);
  }

  markSpeechInterrupted() {
    const last = this.assistant.lastSpeech;
    if (last && last.ok === null && last.interrupted !== true) {
      this.assistant.lastSpeech = { ...last, interrupted: true };
    }
  }

  rejectSpeechTest(status, message) {
    const test = this.assistant.speechTest;
    if (!test) return false;
    this.assistant.speechTest = null;
    clearTimeout(test.timer);
    try { test.reject(new HttpError(status, message)); } catch { /* request already gone */ }
    return true;
  }

  cancelAssistantSpeechTest(message = '语音试听已取消。') {
    if (!this.rejectSpeechTest(409, message)) return false;
    this.assistant.pendingSpeech = null;
    this.markSpeechInterrupted();
    try { this.assistant.voice?.stopSpeaking?.(); } catch { /* ignore */ }
    return true;
  }

  finishSpeechTest(payload = {}) {
    const test = this.assistant.speechTest;
    if (!test) return;
    this.assistant.speechTest = null;
    clearTimeout(test.timer);
    if (payload.ok === false) test.reject(new HttpError(502, '试听失败，请检查音频输出设备与语音组件。'));
    else test.resolve(true);
  }

  beginSpeechTracking(voiceId) {
    const voice = typeof voiceId === 'string' && voiceId ? voiceId.slice(0, 80) : 'windows';
    const engine = voice.startsWith('edge:') ? 'edge' : 'windows';
    this.assistant.pendingSpeech = { requestedVoice: voice, requestedEngine: engine };
    this.assistant.lastSpeech = {
      requestedVoice: voice,
      engine,
      fallback: false,
      fallbackReason: '',
      ok: null,
      interrupted: false,
      at: this.now(),
    };
  }

  onAssistantSpeakStart(payload = {}) {
    if (this.closing) return;
    const pending = this.assistant.pendingSpeech;
    const requestedVoice = String(
      pending?.requestedVoice || payload.voice || this.config.assistant.voice || 'windows',
    ).slice(0, 80);
    this.assistant.lastSpeech = {
      requestedVoice,
      engine: payload.engine === 'edge' ? 'edge' : 'windows',
      fallback: payload.fallback === true,
      fallbackReason: String(payload.fallbackReason || '').slice(0, 40),
      ok: null,
      interrupted: false,
      at: this.now(),
    };
  }

  stopAssistantSpeech() {
    this.cancelAssistantSpeechTest('语音试听已中止。');
    this.assistant.speakToken += 1;
    const wasSpeaking = this.assistant.speaking;
    this.assistant.speaking = false;
    this.assistant.pendingSpeech = null;
    if (wasSpeaking) this.markSpeechInterrupted();
    try { this.assistant.voice?.stopSpeaking?.(); } catch { /* ignore */ }
  }

  stopAssistantActivity() {
    if (this.assistant.transcribeController) {
      try { this.assistant.transcribeController.abort(); } catch { /* ignore */ }
      this.assistant.transcribeController = null;
    }
    this.assistant.pendingTurn = null;
    if (this.assistant.listening) {
      this.assistant.listening = false;
      try { this.assistant.voice?.cancelListening?.(); } catch { /* ignore */ }
    }
    this.stopAssistantSpeech();
    if (this.assistant.turn) {
      try { this.assistant.turn.controller?.abort(); } catch { /* ignore */ }
      this.assistant.turn = null;
      const chat = this.activeChat;
      if (chat?.assistant === true) chat.clientGone = true;
      this.stopChat();
    }
    if (!this.activeChat) this.setPhase('idle', { userText: '', assistantText: '', error: '' });
  }

  toggleAssistantListening() {
    if (!this.assistant.voiceReady || this.closing) return false;
    if (this.assistant.listening) {
      this.assistant.listening = false;
      if (this.assistant.transcribeController) {
        try { this.assistant.transcribeController.abort(); } catch { /* ignore */ }
        this.assistant.transcribeController = null;
      }
      this.assistant.pendingTurn = null;
      try { this.assistant.voice?.cancelListening?.(); } catch { /* ignore */ }
      this.setPhase('idle', { userText: '', assistantText: '', error: '' });
      return true;
    }
    // A second press while the assistant is thinking or answering cancels that
    // voice turn. The next press starts a fresh capture. A console-initiated
    // chat is left alone: the desktop hotkey never interrupts that conversation.
    if (this.assistant.turn) {
      this.stopAssistantActivity();
      return true;
    }
    // Do not turn a console-initiated chat into a desktop voice error.
    if (this.activeChat) return false;
    // A hotkey during a local voice audition stops it and starts a real turn,
    // mirroring the existing interrupt behavior for normal spoken replies.
    if (this.assistant.speaking || this.assistant.speechTest) this.stopAssistantSpeech();
    const check = this.canStartAssistantVoice();
    if (!check.ok) {
      this.setPhase('error', { userText: '', assistantText: '', error: check.message }, { broadcast: true, scheduleIdle: true });
      return false;
    }
    const recordingPath = check.stt.engine === 'cloud' ? assistantTempRecordingPath() : '';
    this.assistant.pendingTurn = {
      voice: this.config.assistant.voice,
      persona: this.config.assistant.persona,
      sttTarget: check.stt,
      recordingPath,
    };
    this.assistant.listening = true;
    this.clearIdleTimer();
    this.setPhase('listening', { userText: '', assistantText: '', error: '' });
    let started = false;
    try {
      started = this.assistant.voice.startListening({
        engine: check.stt.engine,
        ...(recordingPath ? { outputFile: recordingPath } : {}),
      }) !== false;
    } catch { started = false; }
    if (!started) {
      this.assistant.listening = false;
      this.assistant.pendingTurn = null;
      if (recordingPath) void rm(recordingPath, { force: true }).catch(() => {});
      this.setPhase('error', {
        userText: '',
        assistantText: '',
        error: assistantVoiceErrorMessage('voice-not-ready'),
      }, { broadcast: true, scheduleIdle: true });
    }
    return started;
  }

  async onAssistantTranscript(payload = {}) {
    if (!this.assistant.listening) return;
    const pending = this.assistant.pendingTurn;
    this.assistant.listening = false;
    this.assistant.pendingTurn = null;
    const text = typeof payload.text === 'string' ? payload.text.replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
    if (!text) {
      this.setPhase('error', { userText: '', assistantText: '', error: assistantVoiceErrorMessage('no-match') }, { broadcast: true, scheduleIdle: true });
      return;
    }
    await this.runAssistantTurn(text, pending ? { voice: pending.voice, persona: pending.persona } : null);
  }

  async onAssistantRecorded(payload = {}) {
    const pending = this.assistant.pendingTurn;
    const plannedPath = pending && isAssistantTempRecordingPath(pending.recordingPath) ? pending.recordingPath : '';
    // Bridge owns the path it handed to the helper. A helper-reported path is
    // only used for late cleanup after the pending turn was already cleared.
    const reportedPath = isAssistantTempRecordingPath(payload.path) ? resolve(payload.path) : '';
    const file = plannedPath || reportedPath;
    let controller = null;
    try {
      if (!file) {
        if (this.assistant.listening) {
          this.assistant.listening = false;
          this.assistant.pendingTurn = null;
          this.setPhase('error', {
            userText: '',
            assistantText: '',
            error: assistantVoiceErrorMessage('audio-error'),
          }, { broadcast: true, scheduleIdle: true });
        }
        return;
      }
      if (this.closing || !this.assistant.listening) return;
      const target = pending?.sttTarget;
      if (!target || target.ok !== true || target.engine !== 'cloud') {
        this.assistant.listening = false;
        this.assistant.pendingTurn = null;
        if (!this.activeChat) {
          this.setPhase('error', {
            userText: '',
            assistantText: '',
            error: '本轮语音识别设置已失效，请重新开始一次语音提问。',
          }, { broadcast: true, scheduleIdle: true });
        }
        return;
      }
      controller = new AbortController();
      this.assistant.transcribeController = controller;
      // Keep `listening` true while the upload runs: a second hotkey/HUD press
      // can abort the upload, and reset stays blocked until it settles.
      this.setPhase('thinking', { userText: '', assistantText: '', error: '' }, { broadcast: true });
      const text = await this.transcribeAssistantAudio(file, target, controller);
      if (this.closing || controller.signal.aborted) return;
      this.assistant.listening = false;
      if (this.assistant.transcribeController === controller) this.assistant.transcribeController = null;
      this.assistant.pendingTurn = null;
      if (!text) {
        this.setPhase('error', {
          userText: '',
          assistantText: '',
          error: '没有识别到语音内容，请再说一次。',
        }, { broadcast: true, scheduleIdle: true });
        return;
      }
      await this.runAssistantTurn(text, { voice: pending.voice, persona: pending.persona });
    } catch (err) {
      if (this.closing || controller?.signal.aborted) return;
      this.assistant.listening = false;
      if (this.assistant.transcribeController === controller) this.assistant.transcribeController = null;
      this.assistant.pendingTurn = null;
      if (!this.activeChat) {
        const message = String(cleanError(err, '') || '云端语音识别失败，请检查转写设置后重试。').slice(0, 340);
        this.setPhase('error', { userText: '', assistantText: '', error: message }, { broadcast: true, scheduleIdle: true });
      }
    } finally {
      if (file) await rm(file, { force: true }).catch(() => {});
    }
  }

  async transcribeAssistantAudio(file, target, controller) {
    if (!target || target.ok !== true || target.engine !== 'cloud') {
      throw new Error('云端语音识别失败：云端转写目标无效，请重新开始一次语音提问。');
    }
    let info;
    try {
      info = await lstat(file);
    } catch {
      throw new Error('云端语音识别失败：录音文件不存在或已被清理，请重新说一次。');
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error('云端语音识别失败：录音文件类型无效，请重新尝试。');
    }
    if (info.size <= 0) throw new Error('云端语音识别失败：录音为空，请再试一次。');
    if (info.size > MAX_ASSISTANT_AUDIO_BYTES) throw new Error('云端语音识别失败：录音过长，请缩短后重试。');
    const wav = await readFile(file);
    if (!wav.length) throw new Error('云端语音识别失败：录音为空，请再试一次。');
    if (wav.length > MAX_ASSISTANT_AUDIO_BYTES) throw new Error('云端语音识别失败：录音过长，请缩短后重试。');
    if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('云端语音识别失败：录音文件不是有效的 WAV，请重新尝试。');
    }
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
    // DeepSeek's standalone ASR tool accepts only the audio file and detects
    // the language automatically. OpenAI-compatible Whisper endpoints still
    // require a model (and accept an optional language hint).
    if (target.kind !== 'deepseek') {
      form.append('model', target.model);
      if (target.language === 'zh' || target.language === 'en') form.append('language', target.language);
    }
    const local = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { local.abort(); } catch { /* ignore */ }
    }, 60000);
    const onAbort = () => {
      try { local.abort(); } catch { /* ignore */ }
    };
    if (controller) controller.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetch(target.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${target.resolved.key}` },
        body: form,
        signal: local.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        const status = response.status;
        let detail = '';
        try {
          const data = JSON.parse(text);
          detail = data?.error?.message || data?.message || '';
        } catch {
          detail = text.slice(0, 200);
        }
        const safe = cleanError(new Error(detail || `HTTP ${status}`), target.resolved.key);
        let hint = '请检查转写设置后重试。';
        if (status === 401 || status === 403) hint = '请检查 API Key、权限或地区限制。';
        else if (status === 404) {
          hint = target.kind === 'deepseek'
            ? '识别端点不存在；请确认 DeepSeek Base URL 正确（官方示例 https://api.deepseek.com/v1）。'
            : '端点或模型不存在；请确认厂商与 Base URL 支持 OpenAI 兼容的 /audio/transcriptions，并检查转写模型名。';
        } else if (status === 405) hint = '请求方法被拒绝；该厂商可能不支持当前识别接口，请更换转写厂商。';
        else if (status === 408 || status === 504) hint = '识别超时，请缩短说话内容或稍后重试。';
        else if (status === 413) hint = '录音文件过大，请缩短说话内容后重试。';
        else if (status === 400 || status === 422) {
          hint = target.kind === 'deepseek'
            ? '请求被拒绝；请确认录音是 16 位 PCM WAV 且不超过接口大小限制。'
            : '请求被拒绝；请检查转写模型、识别语言与音频格式。';
        }
        else if (status === 429) hint = '请求过于频繁或额度不足，请稍后重试。';
        else if (status === 503) hint = '转写服务繁忙，请稍后重试。';
        else if (status >= 500) hint = '厂商服务暂时不可用，请稍后重试。';
        const vendor = safe && safe !== `HTTP ${status}` ? ` 厂商信息：${safe}` : '';
        throw new Error(`云端语音识别失败（HTTP ${status}）：${hint}${vendor}`.slice(0, 900));
      }
      let data = null;
      try { data = JSON.parse(text); } catch { data = null; }
      let recognized = '';
      if (data && typeof data === 'object') {
        if (typeof data.text === 'string') recognized = data.text;
        else if (typeof data.transcript === 'string') recognized = data.transcript;
        else if (typeof data.result === 'string') recognized = data.result;
      } else if ((response.headers.get('content-type') || '').includes('text/plain')) {
        recognized = text;
      }
      if (!recognized) {
        throw new Error(target.kind === 'deepseek'
          ? '云端语音识别没有返回文本，请检查 DeepSeek 服务返回与网络。'
          : '云端语音识别没有返回文本，请检查转写模型与服务地址。');
      }
      recognized = recognized.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
      if (!recognized) throw new Error('云端语音识别返回了空文本，请再说一次。');
      return recognized;
    } catch (err) {
      if (controller?.signal.aborted) throw err;
      if (timedOut) throw new Error('云端语音识别请求超时，请稍后重试。');
      if (err?.message) {
        const safe = cleanError(err, target.resolved.key);
        throw new Error(safe.startsWith('云端语音识别') ? safe : `云端语音识别失败：${safe}`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (controller) controller.signal.removeEventListener('abort', onAbort);
    }
  }

  assistantHistoryMessages() {
    return this.assistant.history.map((m) => ({ role: m.role, content: m.content }));
  }

  appendAssistantHistory(userText, assistantText) {
    const user = clipDialogue(userText, MAX_MESSAGE_CHARS);
    const assistant = clipDialogue(assistantText, MAX_MESSAGE_CHARS);
    if (!user || !assistant) return;
    const next = [...this.assistant.history, { role: 'user', content: user }, { role: 'assistant', content: assistant }];
    let out = next.slice(-MAX_ASSISTANT_HISTORY_MESSAGES);
    if (out.length && out[0].role !== 'user') out = out.slice(1);
    while (out.length && out.reduce((sum, m) => sum + m.content.length, 0) > MAX_ASSISTANT_HISTORY_CHARS) {
      out = out.slice(2);
    }
    this.assistant.history = out;
  }

  async runAssistantTurn(text, style = null) {
    if (this.assistant.turn || this.activeChat) {
      this.setPhase('error', {
        userText: text,
        assistantText: '',
        error: '另一条对话正在生成，请稍候。',
      }, { broadcast: true, scheduleIdle: true });
      return;
    }
    const userText = clipDialogue(text, 4000);
    const messages = [...this.assistantHistoryMessages(), { role: 'user', content: userText }];
    const controller = new AbortController();
    const turnStyle = {
      voice: typeof style?.voice === 'string' && style.voice ? style.voice : this.config.assistant.voice,
      persona: typeof style?.persona === 'string' && style.persona ? style.persona : this.config.assistant.persona,
    };
    this.assistant.turn = { controller, style: turnStyle };
    let terminal = null;
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}/api/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-clt-ai-token': this.token,
        },
        body: JSON.stringify({ messages, assistant: true }),
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = '助手请求失败';
        try {
          const data = await response.json();
          if (data && typeof data.error === 'string') message = data.error;
        } catch { /* ignore non-JSON error */ }
        throw new Error(message);
      }
      const raw = await response.text();
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed && (parsed.type === 'done' || parsed.type === 'error')) terminal = parsed;
        } catch { /* ignore progress lines we cannot parse */ }
      }
    } catch (err) {
      if (controller.signal.aborted || this.closing) return;
      if (!this.activeChat) {
        this.setPhase('error', {
          provider: this.config.activeProvider,
          model: this.config.activeModel,
          userText,
          assistantText: '',
          error: err?.message || '助手请求失败',
        }, { broadcast: true, scheduleIdle: true });
      }
      return;
    } finally {
      if (this.assistant.turn?.controller === controller) this.assistant.turn = null;
    }
    if (!terminal) {
      if (!this.activeChat) {
        this.setPhase('error', { userText, assistantText: '', error: '助手回答没有正常结束' }, { broadcast: true, scheduleIdle: true });
      }
      return;
    }
    if (terminal.type !== 'done') return; // /api/chat already published the error state
    const assistantText = typeof terminal.text === 'string' ? terminal.text : '';
    if (!terminal.stopped || assistantText) this.appendAssistantHistory(userText, assistantText);
    if (terminal.stopped) return;
    const speechText = prepareAssistantSpeech(assistantText);
    if (this.config.assistant.speech && speechText) this.speakAssistant(speechText, turnStyle);
  }

  speakAssistant(text, style = null) {
    if (this.closing || !this.assistant.voiceReady || !this.assistant.voice || !text) return false;
    this.clearIdleTimer();
    const voiceId = typeof style?.voice === 'string' ? style.voice : this.config.assistant.voice;
    const persona = typeof style?.persona === 'string' ? style.persona : this.config.assistant.persona;
    this.beginSpeechTracking(voiceId);
    this.assistant.speaking = true;
    this.assistant.speakToken += 1;
    let started = false;
    try {
      started = this.assistant.voice.speak(text, {
        voice: voiceId,
        persona,
      }) !== false;
    } catch { started = false; }
    if (!started) {
      this.assistant.speaking = false;
      this.assistant.pendingSpeech = null;
      if (this.assistant.lastSpeech && this.assistant.lastSpeech.ok === null) {
        this.assistant.lastSpeech = { ...this.assistant.lastSpeech, ok: false };
      }
      this.setPhase('done', { userText: this.state.userText, assistantText: this.state.assistantText, error: '' }, { broadcast: true, scheduleIdle: true });
      return false;
    }
    this.setPhase('speaking', { userText: this.state.userText, assistantText: this.state.assistantText, error: '' });
    return true;
  }

  async testAssistantSpeech() {
    if (this.closing || !this.assistantRequested || !this.assistant.voiceReady || !this.assistant.voice) {
      throw new HttpError(409, '桌面语音尚未就绪，请先重启 03 完整功能启动器。');
    }
    if (this.activeChat || this.assistant.turn || this.assistant.listening || this.assistant.speaking || this.assistant.speechTest) {
      throw new HttpError(409, '当前有语音或对话正在进行，请稍后再试听。');
    }
    const voiceId = this.config.assistant.voice;
    const persona = this.config.assistant.persona;
    this.beginSpeechTracking(voiceId);
    let timer = null;
    let test = null;
    const done = new Promise((resolvePromise, rejectPromise) => {
      test = { resolve: resolvePromise, reject: rejectPromise, timer: null };
      this.assistant.speechTest = test;
    });
    timer = setTimeout(() => {
      if (this.assistant.speechTest !== test) return;
      this.assistant.speechTest = null;
      this.assistant.pendingSpeech = null;
      this.markSpeechInterrupted();
      try { this.assistant.voice?.stopSpeaking?.(); } catch { /* ignore */ }
      test.reject(new HttpError(504, '试听超时，请检查网络与音频输出设备。'));
    }, 75000);
    timer.unref?.();
    test.timer = timer;
    let started = false;
    try {
      started = this.assistant.voice.speak(ASSISTANT_VOICE_TEST_TEXT, {
        voice: voiceId,
        persona,
        bypassCooldown: true,
      }) !== false;
    } catch { started = false; }
    if (!started) {
      this.assistant.speechTest = null;
      clearTimeout(timer);
      this.assistant.pendingSpeech = null;
      if (this.assistant.lastSpeech && this.assistant.lastSpeech.ok === null) {
        this.assistant.lastSpeech = { ...this.assistant.lastSpeech, ok: false };
      }
      throw new HttpError(502, '试听启动失败，请检查本机语音组件与音频输出设备。');
    }
    await done;
    return { ok: true, assistant: this.assistantPayload() };
  }

  onAssistantSpeakEnd(payload = {}) {
    const prior = this.assistant.lastSpeech;
    const pending = this.assistant.pendingSpeech;
    if (prior || pending) {
      const requestedVoice = String(
        prior?.requestedVoice || pending?.requestedVoice || this.config.assistant.voice || 'windows',
      ).slice(0, 80);
      const engine = payload.engine === 'edge'
        ? 'edge'
        : payload.engine === 'windows'
          ? 'windows'
          : prior?.engine === 'edge'
            ? 'edge'
            : requestedVoice.startsWith('edge:') ? 'edge' : 'windows';
      let fallback = prior?.fallback === true;
      if (payload.fallback === true) fallback = true;
      else if (payload.fallback === false) fallback = false;
      this.assistant.lastSpeech = {
        requestedVoice,
        engine,
        fallback,
        fallbackReason: payload.fallbackReason !== undefined
          ? String(payload.fallbackReason || '').slice(0, 40)
          : String(prior?.fallbackReason || ''),
        ok: payload.ok !== false,
        interrupted: false,
        at: Number.isFinite(prior?.at) ? prior.at : this.now(),
      };
    }
    this.assistant.pendingSpeech = null;
    this.finishSpeechTest(payload);
    if (this.closing || !this.assistant.speaking) return;
    this.assistant.speaking = false;
    if (payload.ok === false && this.verbose) this.warn(`[ai] desktop speech failed: ${String(payload.reason || 'speech-failed')}`);
    this.setPhase('done', { userText: this.state.userText, assistantText: this.state.assistantText, error: '' }, { broadcast: true, scheduleIdle: true });
  }

  async updateAssistantSettings(body) {
    const hasContext = Object.prototype.hasOwnProperty.call(body, 'desktopContext');
    const hasSpeech = Object.prototype.hasOwnProperty.call(body, 'speech');
    const hasVoice = Object.prototype.hasOwnProperty.call(body, 'voice');
    const hasPersona = Object.prototype.hasOwnProperty.call(body, 'persona');
    const hasSttEngine = Object.prototype.hasOwnProperty.call(body, 'sttEngine');
    const hasSttProvider = Object.prototype.hasOwnProperty.call(body, 'sttProvider');
    const hasSttModel = Object.prototype.hasOwnProperty.call(body, 'sttModel');
    const hasSttLanguage = Object.prototype.hasOwnProperty.call(body, 'sttLanguage');
    if (!hasContext && !hasSpeech && !hasVoice && !hasPersona && !hasSttEngine && !hasSttProvider && !hasSttModel && !hasSttLanguage) {
      throw new HttpError(400, '没有可更新的助手设置');
    }
    if (hasContext && typeof body.desktopContext !== 'boolean') throw new HttpError(400, 'desktopContext 必须是布尔值');
    if (hasSpeech && typeof body.speech !== 'boolean') throw new HttpError(400, 'speech 必须是布尔值');
    if (hasVoice && (typeof body.voice !== 'string' || !ASSISTANT_VOICES.some((voice) => voice.id === body.voice))) {
      throw new HttpError(400, '未知的朗读音色');
    }
    if (hasPersona && (typeof body.persona !== 'string' || !ASSISTANT_PERSONAS.some((persona) => persona.id === body.persona))) {
      throw new HttpError(400, '未知的回答语气');
    }
    if (hasSttEngine && body.sttEngine !== 'local' && body.sttEngine !== 'cloud') {
      throw new HttpError(400, 'sttEngine 必须是 local 或 cloud');
    }
    let nextSttProvider = '';
    if (hasSttProvider) {
      if (typeof body.sttProvider !== 'string') throw new HttpError(400, 'sttProvider 必须是字符串');
      nextSttProvider = body.sttProvider.trim();
      if (nextSttProvider) {
        const provider = getProviderDef(nextSttProvider);
        if (!provider) throw new HttpError(400, '未知的语音识别厂商');
        if (!assistantSttKind(provider)) throw new HttpError(400, '云端语音识别仅支持 DeepSeek 或 OpenAI 兼容协议厂商');
      }
    }
    let nextSttModel = '';
    if (hasSttModel) {
      if (typeof body.sttModel !== 'string') throw new HttpError(400, 'sttModel 必须是字符串');
      nextSttModel = body.sttModel.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      if (!nextSttModel || nextSttModel.length > 120) throw new HttpError(400, '转写模型名称需为 1–120 个字符');
    }
    if (hasSttLanguage && !ASSISTANT_STT_LANGUAGES.includes(body.sttLanguage)) {
      throw new HttpError(400, '未知的语音识别语言');
    }
    if (hasContext) this.config.assistant.desktopContext = body.desktopContext;
    if (hasSpeech) {
      this.config.assistant.speech = body.speech;
      if (!body.speech && (this.assistant.speaking || this.assistant.speechTest)) {
        const wasSpeaking = this.assistant.speaking;
        this.stopAssistantSpeech();
        if (wasSpeaking) {
          this.setPhase('done', { userText: this.state.userText, assistantText: this.state.assistantText, error: '' }, { broadcast: true, scheduleIdle: true });
        }
      }
    }
    if (hasVoice) this.config.assistant.voice = body.voice;
    if (hasPersona) this.config.assistant.persona = body.persona;
    if (hasSttEngine) this.config.assistant.sttEngine = body.sttEngine;
    if (hasSttProvider) this.config.assistant.sttProvider = nextSttProvider;
    if (hasSttModel) this.config.assistant.sttModel = nextSttModel;
    if (hasSttLanguage) this.config.assistant.sttLanguage = body.sttLanguage;
    try { await this.persistState(); } catch { /* reported through lastPersistError */ }
    return this.assistantPayload();
  }

  resetAssistantConversation() {
    if (
      this.activeChat
      || this.assistant.listening
      || this.assistant.speaking
      || this.assistant.turn
      || this.assistant.transcribeController
      || this.assistant.speechTest
    ) {
      throw new HttpError(409, '请等待当前语音对话或朗读结束，再清空助手上下文');
    }
    this.assistant.history = [];
    this.assistant.voiceError = '';
    return this.assistantPayload();
  }

  stopAssistantVoice() {
    this.stopAssistantSpeech();
    if (this.assistant.transcribeController) {
      try { this.assistant.transcribeController.abort(); } catch { /* ignore */ }
      this.assistant.transcribeController = null;
    }
    this.assistant.pendingTurn = null;
    if (this.assistant.listening) {
      this.assistant.listening = false;
      try { this.assistant.voice?.cancelListening?.(); } catch { /* ignore */ }
    }
    if (this.assistant.turn) {
      try { this.assistant.turn.controller?.abort(); } catch { /* ignore */ }
      this.assistant.turn = null;
    }
    const voice = this.assistant.voice;
    this.assistant.voice = null;
    this.assistant.voiceReady = false;
    try { voice?.dispose?.(); } catch { /* ignore */ }
  }

  providersPayload() {
    const list = [];
    for (const runtime of this.providers.values()) list.push(this.providerSnapshot(runtime));
    const activeDef = getProviderDef(this.config.activeProvider);
    return {
      ok: true,
      server: { name: AI_BRIDGE_SERVER, version: AI_BRIDGE_VERSION },
      activeProvider: this.config.activeProvider,
      activeModel: this.config.activeModel,
      activeProviderName: activeDef?.name ?? '',
      phase: this.state.phase,
      busy: Boolean(this.activeChat),
      providers: list,
      refreshIntervalMs: this.refreshIntervalMs,
      updatedAt: this.now(),
      assistant: this.assistantPayload(),
    };
  }

  statusPayload() {
    return {
      ok: true,
      server: AI_BRIDGE_SERVER,
      version: AI_BRIDGE_VERSION,
      activeProvider: this.config.activeProvider,
      activeModel: this.config.activeModel,
      phase: this.state.phase,
      busy: Boolean(this.activeChat),
      refreshIntervalMs: this.refreshIntervalMs,
      capabilities: this.capabilities(),
      assistant: this.assistantPayload(),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Model catalogue refresh                                             */
  /* ------------------------------------------------------------------ */

  async refreshConfigured(reason = 'scheduled') {
    const ids = this.autoRefreshTargets();
    await Promise.allSettled(ids.map((id) => this.refreshProvider(id, { reason })));
    this.ensureActiveSelection({ persist: true, broadcast: true });
  }

  /**
   * Refresh one provider using its resolved credentials. Errors are retained on
   * the provider state (and the last successful list is preserved), so a
   * transient network or key failure never wipes a usable catalogue.
   */
  refreshProvider(id, { reason = 'manual' } = {}) {
    const runtime = this.providers.get(id);
    if (!runtime) throw new HttpError(404, '未知的模型厂商');
    if (runtime.refreshPromise) return runtime.refreshPromise;
    if (this.closing) return Promise.resolve(this.providerSnapshot(runtime));
    const def = runtime.def;

    runtime.refreshing = true;
    runtime.lastAttemptAt = this.now();
    const work = (async () => {
      const resolved = this.resolveProvider(def);
      const key = resolved.key;
      try {
        if (!resolved.baseUrl) throw new ProviderError('尚未配置 Base URL');
        if (!key && !def.allowNoKey && def.id !== 'custom' && def.id !== 'ollama') {
          throw new ProviderError('尚未配置 API Key');
        }
        const models = await listProviderModels(def, {
          key,
          baseUrl: resolved.baseUrl,
          timeoutMs: MODEL_TIMEOUT_MS,
        });
        runtime.models = sanitizeCachedModels(models);
        runtime.updatedAt = this.now();
        runtime.error = '';
        if (this.verbose) this.log(`[ai] ${id}: ${runtime.models.length} models refreshed (${reason})`);
      } catch (err) {
        runtime.error = cleanError(err, key);
        if (this.verbose) this.warn(`[ai] ${id}: refresh failed (${runtime.error})`);
      } finally {
        runtime.refreshing = false;
      }
      if (!this.closing) {
        this.ensureActiveSelection({ persist: false, broadcast: false });
        try { await this.persistState(); } catch { /* lastPersistError already recorded */ }
        if (!this.closing) {
          // Ensure auto-selection made above is announced after the catalogue is ready.
          if (!this.activeChat) {
            this.state.provider = this.config.activeProvider;
            this.state.model = this.config.activeModel;
          }
        }
      }
      return this.providerSnapshot(runtime);
    })();
    // Do not clear refreshPromise inside `work`'s finally: a missing-key/base
    // error can complete before the outer assignment, which would leave a
    // permanently resolved promise in the slot and block all later refreshes.
    const tracked = work.then((snapshot) => {
      if (runtime.refreshPromise === tracked) runtime.refreshPromise = null;
      if (!this.closing) this.ensureActiveSelection({ persist: true, broadcast: true });
      return snapshot;
    }, (err) => {
      if (runtime.refreshPromise === tracked) runtime.refreshPromise = null;
      runtime.refreshing = false;
      throw err;
    });
    runtime.refreshPromise = tracked;
    return tracked;
  }

  /* ------------------------------------------------------------------ */
  /* WebSocket HUD protocol                                              */
  /* ------------------------------------------------------------------ */

  capabilities() {
    const out = ['chat', 'models', 'voice-browser'];
    if (this.assistant.voiceReady) out.push('desktop-voice');
    return out;
  }

  helloEnvelope() {
    const def = getProviderDef(this.config.activeProvider);
    return {
      protocol: 'clt-ai',
      v: 1,
      type: 'hello',
      ts: this.now(),
      data: {
        server: AI_BRIDGE_SERVER,
        version: AI_BRIDGE_VERSION,
        capabilities: this.capabilities(),
        activeProvider: this.config.activeProvider,
        activeModel: this.config.activeModel,
        providerName: def?.name ?? '',
      },
    };
  }

  stateEnvelope() {
    return {
      protocol: 'clt-ai',
      v: 1,
      type: 'state',
      ts: this.now(),
      data: {
        phase: this.state.phase,
        provider: this.state.provider || this.config.activeProvider,
        model: this.state.model || this.config.activeModel,
        userText: this.state.userText,
        assistantText: this.state.assistantText,
      error: this.state.error,
      assistantAvailable: this.assistant.voiceReady,
      assistantActive: Boolean(this.assistant.listening || this.assistant.speaking || this.assistant.turn),
    },
    };
  }

  broadcastEnvelope(envelope) {
    let text;
    try { text = JSON.stringify(envelope); } catch { return; }
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 300_000) {
        try { ws.send(text); } catch { /* close handler cleans up */ }
      }
    }
  }

  handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      this.rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== '/ws') {
      this.rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      this.rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (!tokenMatches(url.searchParams.get('token') ?? '', this.token)) {
      this.rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  rejectUpgrade(socket, status, text) {
    try {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    } catch { /* ignore */ }
  }

  attachWebSocketClient(ws) {
    this.clients.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      if (raw.length > 4096) return;
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.protocol === 'clt-ai' && msg.type === 'ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ protocol: 'clt-ai', v: 1, type: 'pong', ts: this.now() }));
          }
        } else if (msg?.protocol === 'clt-ai' && msg.type === 'assistant-command') {
          if (msg.action === 'toggle') this.toggleAssistantListening();
          else if (msg.action === 'stop') this.stopAssistantActivity();
        }
      } catch { /* ignore non-JSON chatter */ }
    });
    ws.on('close', () => this.clients.delete(ws));
    ws.on('error', () => this.clients.delete(ws));
    try {
      ws.send(JSON.stringify(this.helloEnvelope()));
      ws.send(JSON.stringify(this.stateEnvelope()));
    } catch { /* close handler cleans up */ }
  }

  /* ------------------------------------------------------------------ */
  /* HUD state helpers                                                   */
  /* ------------------------------------------------------------------ */

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleIdle() {
    this.clearIdleTimer();
    if (this.closing) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeChat || this.closing) return;
      this.state = {
        phase: 'idle',
        provider: this.config.activeProvider,
        model: this.config.activeModel,
        userText: '',
        assistantText: '',
        error: '',
      };
      this.broadcastEnvelope(this.stateEnvelope());
    }, this.idleAfterDoneMs);
    this.idleTimer.unref?.();
  }

  identity() {
    return { provider: this.config.activeProvider, model: this.config.activeModel };
  }

  setPhase(phase, patch = {}, { broadcast = true, scheduleIdle = false } = {}) {
    const next = {
      phase,
      provider: patch.provider ?? this.state.provider ?? this.config.activeProvider,
      model: patch.model ?? this.state.model ?? this.config.activeModel,
      userText: patch.userText !== undefined ? clipDialogue(patch.userText, MAX_HUD_USER_CHARS) : this.state.userText,
      assistantText: patch.assistantText !== undefined ? clipDialogue(patch.assistantText, MAX_HUD_ASSISTANT_CHARS) : this.state.assistantText,
      error: patch.error !== undefined ? redactText(patch.error).slice(0, MAX_ERROR_CHARS) : this.state.error,
    };
    this.state = next;
    if (scheduleIdle) this.scheduleIdle(); else if (phase === 'idle' || phase === 'listening' || phase === 'speaking' || phase === 'thinking' || phase === 'answering') this.clearIdleTimer();
    if (broadcast) this.broadcastEnvelope(this.stateEnvelope());
  }

  applyPresence(body) {
    const phase = body.phase;
    if (typeof phase !== 'string' || !PRESENCE_PHASES.has(phase)) {
      throw new HttpError(400, '不支持的语音状态');
    }
    if (this.activeChat) return { ok: true, ignored: true, busy: true };
    const id = this.identity();
    const providedText = body.assistantText !== undefined ? clipDialogue(body.assistantText, MAX_HUD_ASSISTANT_CHARS) : undefined;
    const providedUser = body.userText !== undefined ? clipDialogue(body.userText, MAX_HUD_USER_CHARS) : undefined;
    if (phase === 'idle') {
      this.state = { phase: 'idle', ...id, userText: '', assistantText: '', error: '' };
      this.clearIdleTimer();
      this.broadcastEnvelope(this.stateEnvelope());
    } else if (phase === 'listening') {
      this.setPhase('listening', { ...id, userText: '', assistantText: '', error: '' });
    } else if (phase === 'speaking') {
      this.setPhase('speaking', {
        ...id,
        userText: providedUser ?? this.state.userText,
        assistantText: providedText ?? this.state.assistantText,
        error: '',
      });
    } else if (phase === 'done') {
      const error = typeof body.error === 'string' ? body.error : '';
      this.setPhase('done', {
        ...id,
        userText: providedUser ?? this.state.userText,
        assistantText: providedText ?? this.state.assistantText,
        error,
      }, { scheduleIdle: true });
    } else {
      this.setPhase('error', {
        ...id,
        userText: providedUser ?? this.state.userText,
        assistantText: providedText ?? this.state.assistantText,
        error: typeof body.error === 'string' && body.error.trim() ? body.error : '语音服务不可用',
      }, { scheduleIdle: true });
    }
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* Active selection & provider configuration                          */
  /* ------------------------------------------------------------------ */

  async setActive(body) {
    if (this.activeChat) throw new HttpError(409, '请先停止当前回答，再切换厂商或模型');
    if (typeof body.provider !== 'string' || typeof body.model !== 'string') throw new HttpError(400, '需要 provider 和 model');
    const def = getProviderDef(body.provider);
    const runtime = def ? this.providers.get(def.id) : null;
    const model = runtime?.models.find((m) => m.id === body.model);
    if (!def || !runtime || !model) throw new HttpError(400, '该模型不在厂商当前可用列表中，请先刷新模型列表');
    if (model.kind !== 'chat') throw new HttpError(400, '只能选择文本对话（chat）模型');
    const resolved = this.resolveProvider(def);
    if (!this.canCallProvider(def, resolved)) throw new HttpError(409, '该厂商尚未配置可用的 API Key 或 Base URL');
    if (this.config.activeProvider !== def.id || this.config.activeModel !== model.id) {
      this.config.activeProvider = def.id;
      this.config.activeModel = model.id;
      try { await this.persistState(); } catch {
        throw new HttpError(500, '无法写入本地 AI 配置，请检查数据目录权限');
      }
      this.clearIdleTimer();
      this.state = { phase: 'idle', provider: def.id, model: model.id, userText: '', assistantText: '', error: '' };
      this.broadcastEnvelope(this.helloEnvelope());
      this.broadcastEnvelope(this.stateEnvelope());
    }
    return this.providersPayload();
  }

  async updateProvider(id, body) {
    const def = getProviderDef(id);
    const runtime = def ? this.providers.get(id) : null;
    if (!def || !runtime) throw new HttpError(404, '未知的模型厂商');
    if (this.activeChat) throw new HttpError(409, '请先停止当前回答，再修改厂商配置');

    const current = this.config.providers[id] ?? {};
    let nextKey = current.apiKey ?? '';
    let nextBase = current.baseUrl ?? '';
    let changed = false;

    if (body.clearKey === true) {
      if (nextKey) { nextKey = ''; changed = true; }
    } else if (Object.prototype.hasOwnProperty.call(body, 'apiKey')) {
      const value = validateKey(body.apiKey);
      if (value !== nextKey) { nextKey = value; changed = true; }
    }
    if (body.clearBaseUrl === true) {
      if (nextBase) { nextBase = ''; changed = true; }
    } else if (Object.prototype.hasOwnProperty.call(body, 'baseUrl')) {
      if (typeof body.baseUrl !== 'string') throw new HttpError(400, 'Base URL 必须是字符串');
      const value = validateBaseUrl(body.baseUrl);
      if (value !== nextBase) { nextBase = value; changed = true; }
    }
    if (!changed) return this.providerSnapshot(runtime);

    const next = { ...current };
    if (nextKey) next.apiKey = nextKey; else delete next.apiKey;
    if (nextBase) next.baseUrl = nextBase; else delete next.baseUrl;
    if (next.apiKey || next.baseUrl) this.config.providers[id] = next;
    else delete this.config.providers[id];

    // The old catalogue may belong to another account or endpoint. Clear it
    // whenever credentials/base change so stale models are never shown as new.
    runtime.models = [];
    runtime.updatedAt = null;
    runtime.error = '';
    runtime.lastAttemptAt = null;
    const activeProviderChanged = this.config.activeProvider === id;
    if (activeProviderChanged) this.config.activeModel = '';
    if (!this.activeChat) {
      this.state.provider = this.config.activeProvider;
      this.state.model = this.config.activeModel;
    }
    try {
      await this.persistState();
    } catch {
      throw new HttpError(500, '无法写入本地 AI 配置，请检查数据目录权限');
    }
    this.broadcastEnvelope(this.helloEnvelope());
    this.broadcastEnvelope(this.stateEnvelope());

    const resolved = this.resolveProvider(def);
    const shouldRefresh = Boolean(resolved.baseUrl) && (def.id === 'ollama'
      || def.allowNoKey
      || Boolean(resolved.key));
    if (shouldRefresh) {
      await this.refreshProvider(id, { reason: 'configuration' });
      this.ensureActiveSelection({ persist: false, broadcast: false });
      try { await this.persistState(); } catch { /* refresh already logged */ }
      this.ensureActiveSelection({ persist: true, broadcast: true });
    } else {
      this.ensureActiveSelection({ persist: true, broadcast: true });
    }
    return this.providerSnapshot(runtime);
  }

  /* ------------------------------------------------------------------ */
  /* Chat streaming                                                      */
  /* ------------------------------------------------------------------ */

  async handleChat(req, res, body) {
    if (this.activeChat) throw new HttpError(409, '已有回答正在生成，请先停止或等待完成');
    if (this.assistant.listening) throw new HttpError(409, '桌面语音正在识别，请稍候或先取消。');
    const messages = normalizeMessages(body.messages);
    const assistantMode = body.assistant === true;
    const def = getProviderDef(this.config.activeProvider);
    const runtime = def ? this.providers.get(def.id) : null;
    const model = this.config.activeModel;
    if (!def || !runtime || !model) throw new HttpError(409, '请先在控制台选择厂商和模型');
    const selected = runtime.models.find((m) => m.id === model);
    if (!selected || selected.kind !== 'chat') throw new HttpError(409, '当前模型不在该厂商的最新可用列表中，请刷新后重新选择');
    const resolved = this.resolveProvider(def);
    if (!this.canCallProvider(def, resolved)) throw new HttpError(409, '当前厂商尚未配置可用的 API Key 或 Base URL');

    const userText = messages[messages.length - 1].content;
    const controller = new AbortController();
    const chat = {
      controller,
      stopRequested: false,
      clientGone: false,
      assistant: assistantMode,
      provider: def.id,
      model,
      key: resolved.key,
    };
    this.activeChat = chat;
    this.clearIdleTimer();
    this.state = {
      phase: 'thinking',
      provider: def.id,
      model,
      userText: clipDialogue(userText, MAX_HUD_USER_CHARS),
      assistantText: '',
      error: '',
    };
    this.broadcastEnvelope(this.stateEnvelope());

    res.writeHead(200, {
      ...STATIC_HEADERS,
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    const onClose = () => {
      if (!res.writableEnded && this.activeChat === chat) {
        chat.clientGone = true;
        try { controller.abort(); } catch { /* ignore */ }
      }
    };
    res.on('close', onClose);
    sendNdjson(res, { type: 'start', protocol: 'clt-ai', v: 1, phase: 'thinking', provider: def.id, model });

    let assistant = '';
    let phase = 'thinking';
    let stopped = false;
    let truncated = false;
    let streamError = null;
    let firstDelta = true;

    try {
      for await (const rawDelta of streamChat(def, {
        key: resolved.key,
        baseUrl: resolved.baseUrl,
        model,
        messages,
        systemPrompt: assistantMode ? this.assistantPromptForRequest() : DEFAULT_SYSTEM_PROMPT,
        signal: controller.signal,
        timeoutMs: CHAT_TIMEOUT_MS,
      })) {
        if (chat.stopRequested || chat.clientGone) { stopped = true; break; }
        if (typeof rawDelta !== 'string' || !rawDelta) continue;
        const remaining = MAX_ASSISTANT_CHARS - assistant.length;
        if (remaining <= 0) { truncated = true; break; }
        const piece = rawDelta.slice(0, remaining);
        if (rawDelta.length > remaining) truncated = true;
        let becameAnswering = false;
        if (firstDelta) {
          firstDelta = false;
          phase = 'answering';
          becameAnswering = true;
        }
        assistant += piece;
        sendNdjson(res, { type: 'delta', text: piece });
        if (becameAnswering) {
          this.setPhase('answering', { provider: def.id, model, userText, assistantText: assistant, error: '' });
        } else {
          this.state = { ...this.state, phase: 'answering', assistantText: clipDialogue(assistant, MAX_HUD_ASSISTANT_CHARS) };
          this.broadcastEnvelope(this.stateEnvelope());
        }
        if (truncated) break;
      }
      if (truncated) {
        try { controller.abort(); } catch { /* ignore */ }
      }
    } catch (err) {
      if (chat.stopRequested || chat.clientGone) stopped = true;
      else streamError = err;
    }

    // The chat slot must be free before the terminal NDJSON event is sent: the
    // console may start browser TTS immediately after receiving `done`.
    if (this.activeChat === chat) this.activeChat = null;
    res.removeListener('close', onClose);

    if (chat.clientGone) {
      this.state = { phase: 'idle', provider: this.config.activeProvider, model: this.config.activeModel, userText: '', assistantText: '', error: '' };
      this.broadcastEnvelope(this.stateEnvelope());
      return;
    }

    let terminal;
    if (streamError) {
      const message = cleanError(streamError, chat.key);
      this.setPhase('error', {
        provider: def.id,
        model,
        userText,
        assistantText: assistant,
        error: message,
      }, { broadcast: true, scheduleIdle: false });
      this.scheduleIdle();
      terminal = { type: 'error', error: message, text: assistant, provider: def.id, model };
    } else if (stopped) {
      const message = assistant ? '' : '已停止生成';
      this.setPhase('done', {
        provider: def.id,
        model,
        userText,
        assistantText: assistant,
        error: message,
      }, { broadcast: true, scheduleIdle: false });
      this.scheduleIdle();
      terminal = { type: 'done', stopped: true, text: assistant, provider: def.id, model };
    } else if (!assistant) {
      const message = '模型没有返回文本';
      this.setPhase('error', { provider: def.id, model, userText, assistantText: '', error: message }, { broadcast: true, scheduleIdle: false });
      this.scheduleIdle();
      terminal = { type: 'error', error: message, text: '', provider: def.id, model };
    } else {
      this.setPhase('done', {
        provider: def.id,
        model,
        userText,
        assistantText: assistant,
        error: '',
      }, { broadcast: true, scheduleIdle: false });
      this.scheduleIdle();
      terminal = {
        type: 'done',
        text: assistant,
        provider: def.id,
        model,
        ...(truncated ? { truncated: true } : {}),
      };
    }
    sendNdjson(res, terminal);
    if (!res.writableEnded) res.end();
    if (phase === 'thinking' && !streamError && !stopped) {
      // Defensive: a stream that immediately ends without text is handled above.
    }
  }

  stopChat() {
    const chat = this.activeChat;
    if (!chat) return { ok: true, stopped: false };
    chat.stopRequested = true;
    try { chat.controller.abort(); } catch { /* ignore */ }
    return { ok: true, stopped: true };
  }

  /* ------------------------------------------------------------------ */
  /* HTTP routing                                                        */
  /* ------------------------------------------------------------------ */

  async handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendError(res, 400, '无效路径');
      return;
    }

    if (!isAllowedOrigin(req.headers.origin)) {
      sendError(res, 403, '来源不允许');
      return;
    }

    if (!url.pathname.startsWith('/api/')) {
      this.handleStatic(req, res, url.pathname);
      return;
    }

    if (!tokenMatches(providedToken(req), this.token)) {
      sendError(res, 401, '需要有效的本地 AI Bridge 令牌');
      return;
    }

    const method = req.method ?? 'GET';
    try {
      if (url.pathname === '/api/status' && method === 'GET') {
        sendJson(res, 200, this.statusPayload());
      } else if (url.pathname === '/api/actions' && method === 'GET') {
        // v3.0.0 native actions exist only in the Rust backend. Report that
        // honestly so the console can show its "unsupported" state without a
        // browser-visible 404 error on every unlock.
        sendJson(res, 200, { ok: true, enabled: false, unsupported: true, backend: 'node-legacy' });
      } else if (url.pathname === '/api/providers' && method === 'GET') {
        sendJson(res, 200, this.providersPayload());
      } else if (url.pathname === '/api/refresh' && method === 'POST') {
        const body = await readJsonBody(req);
        if (body.provider !== undefined && typeof body.provider !== 'string') throw new HttpError(400, 'provider 必须是字符串');
        if (body.provider) {
          if (!this.providers.has(body.provider)) throw new HttpError(404, '未知的模型厂商');
          await this.refreshProvider(body.provider, { reason: 'manual' });
          this.ensureActiveSelection({ persist: true, broadcast: true });
        } else {
          await this.refreshConfigured('manual');
        }
        sendJson(res, 200, this.providersPayload());
      } else if (url.pathname === '/api/active' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await this.setActive(body));
      } else if (url.pathname === '/api/stop' && method === 'POST') {
        sendJson(res, 200, this.stopChat());
      } else if (url.pathname === '/api/presence' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, this.applyPresence(body));
      } else if (url.pathname === '/api/assistant' && method === 'GET') {
        sendJson(res, 200, { ok: true, assistant: this.assistantPayload() });
      } else if (url.pathname === '/api/assistant/settings' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, assistant: await this.updateAssistantSettings(body) });
      } else if (url.pathname === '/api/assistant/reset' && method === 'POST') {
        sendJson(res, 200, { ok: true, assistant: this.resetAssistantConversation() });
      } else if (url.pathname === '/api/assistant/test-speech' && method === 'POST') {
        sendJson(res, 200, await this.testAssistantSpeech());
      } else if (url.pathname === '/api/chat' && method === 'POST') {
        const body = await readJsonBody(req);
        await this.handleChat(req, res, body);
      } else if (url.pathname.startsWith('/api/providers/') && method === 'POST') {
        let id;
        try { id = decodeURIComponent(url.pathname.slice('/api/providers/'.length)); } catch { throw new HttpError(400, '无效的厂商 ID'); }
        if (!id || id.includes('/')) throw new HttpError(404, '未知的模型厂商');
        const body = await readJsonBody(req);
        const provider = await this.updateProvider(id, body);
        sendJson(res, 200, { ok: true, provider, ...this.providersPayload() });
      } else {
        const known = [
          '/api/status', '/api/actions', '/api/providers', '/api/refresh', '/api/active', '/api/stop',
          '/api/presence', '/api/assistant', '/api/assistant/settings', '/api/assistant/reset',
          '/api/assistant/test-speech', '/api/chat',
        ];
        if (known.includes(url.pathname)) {
          const isGet = url.pathname === '/api/status' || url.pathname === '/api/actions' || url.pathname === '/api/providers' || url.pathname === '/api/assistant';
          sendError(res, 405, '不支持的请求方法', { allow: isGet ? 'GET' : 'POST' });
        } else {
          sendError(res, 404, '未找到该本地 AI 接口');
        }
      }
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) {
          try { res.end(); } catch { /* ignore */ }
        }
        if (!(err instanceof HttpError)) this.warn(`[ai] request failed after headers (${err?.name ?? 'Error'})`);
        return;
      }
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message);
      } else {
        this.warn(`[ai] request failed (${err?.name ?? 'Error'})`);
        sendError(res, 500, '本地 AI Bridge 内部错误');
      }
    }
  }

  handleStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' });
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204, { ...STATIC_HEADERS, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const asset = this.assets[pathname];
    if (!asset) {
      const body = Buffer.from('Not found', 'utf8');
      res.writeHead(404, { ...STATIC_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    res.writeHead(200, {
      ...STATIC_HEADERS,
      'content-type': asset.type,
      'content-length': asset.body.length,
      'cache-control': 'no-store',
      'content-security-policy': ADMIN_CSP,
    });
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  async start() {
    try {
      const cleaned = await cleanupStaleAssistantTempArtifacts();
      if (cleaned.removed > 0 && this.verbose) {
        this.log(`[ai] removed ${cleaned.removed} stale assistant temp artifact(s) older than 24h`);
      }
    } catch {
      /* temp cleanup is best-effort and must never block AI startup */
    }
    if (this.assistantRequested) {
      this.assistant.edgeTtsAvailable = await probeNeuralTts();
    }
    await this.loadState();
    try {
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    } catch (err) {
      this.warn(`[ai] cannot create local AI data directory (${err.code ?? 'error'}); settings will not persist`);
    }

    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.wss.on('connection', (ws) => this.attachWebSocketClient(ws));

    this.httpServer = createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) sendError(res, 500, '本地 AI Bridge 内部错误');
        else if (!res.writableEnded) { try { res.end(); } catch { /* ignore */ } }
        if (this.verbose) this.warn(`[ai] unhandled request error (${err?.name ?? 'Error'})`);
      });
    });
    this.httpServer.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
    this.httpServer.on('error', (err) => {
      if (!this.closing && this.verbose) this.warn(`[ai] HTTP server error (${err.code ?? 'error'})`);
    });
    this.httpServer.requestTimeout = 0; // Streaming chat responses may legitimately last minutes.
    this.httpServer.headersTimeout = 20000;
    this.httpServer.keepAliveTimeout = 5000;

    await new Promise((resolveListen, rejectListen) => {
      const onError = (err) => {
        this.httpServer.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE') rejectListen(new Error(`AI Bridge port ${this.requestedPort} is already in use`));
        else rejectListen(err);
      };
      const onListening = () => {
        this.httpServer.removeListener('error', onError);
        resolveListen();
      };
      this.httpServer.once('error', onError);
      this.httpServer.once('listening', onListening);
      this.httpServer.listen(this.requestedPort, this.host);
    });
    const address = this.httpServer.address();
    this.port = typeof address === 'object' && address ? address.port : this.requestedPort;

    this.wsHeartbeat = setInterval(() => {
      for (const ws of this.clients) {
        if (ws.isAlive === false) {
          try { ws.terminate(); } catch { /* ignore */ }
          this.clients.delete(ws);
          continue;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch { /* ignore */ }
      }
    }, HEARTBEAT_MS);
    this.wsHeartbeat.unref?.();
    this.wss.on('close', () => { if (this.wsHeartbeat) clearInterval(this.wsHeartbeat); });

    this.log(`[ai] CLT // ORBITAL AI Bridge ${AI_BRIDGE_VERSION}`);
    this.log(`[ai] console: http://127.0.0.1:${this.port}/  (local shared token required)`);
    this.log(`[ai] HUD: ws://127.0.0.1:${this.port}/ws  ·  model refresh every ${Math.round(this.refreshIntervalMs / 60000)} min`);

    this.refreshTimer = setInterval(() => {
      if (this.closing || this.activeChat) return;
      void this.refreshConfigured('scheduled').catch(() => {});
    }, this.refreshIntervalMs);
    this.refreshTimer.unref?.();

    // Start non-blocking model discovery immediately. Only providers with
    // usable credentials / local endpoints are contacted automatically.
    this.initialRefresh = this.refreshConfigured('startup').catch((err) => {
      if (this.verbose) this.warn(`[ai] startup refresh failed (${err?.name ?? 'Error'})`);
    });
    this.startAssistantVoice();
    return this;
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    this.clearIdleTimer();
    if (this.refreshTimer) { clearInterval(this.refreshTimer); this.refreshTimer = null; }
    if (this.wsHeartbeat) { clearInterval(this.wsHeartbeat); this.wsHeartbeat = null; }
    try { this.stopChat(); } catch { /* ignore */ }
    try { this.stopAssistantVoice(); } catch { /* ignore */ }
    for (const ws of this.clients) {
      try { ws.close(1001, 'ai bridge stopping'); } catch { /* ignore */ }
      try { ws.terminate(); } catch { /* ignore */ }
    }
    this.clients.clear();
    await new Promise((resolveServer) => {
      if (!this.httpServer) { resolveServer(); return; }
      let done = false;
      const finish = () => { if (!done) { done = true; resolveServer(); } };
      try {
        this.httpServer.close(finish);
        this.httpServer.closeAllConnections?.();
      } catch { finish(); }
      setTimeout(finish, 500).unref?.();
    });
    try { this.wss?.close(); } catch { /* ignore */ }
    this.httpServer = null;
    this.wss = null;
  }
}

/**
 * Start the loopback AI Bridge. Resolves after the HTTP server is listening;
 * model catalogue refresh continues in the background (`bridge.initialRefresh`).
 */
export async function startAiBridge(options = {}) {
  const bridge = new AiBridge(options);
  await bridge.start();
  return bridge;
}

export const AI_PROVIDER_IDS = PROVIDER_DEFS.map((p) => p.id);

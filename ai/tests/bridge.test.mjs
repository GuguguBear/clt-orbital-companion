import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import { AI_BRIDGE_VERSION, defaultAiDataDir, startAiBridge } from '../bridge.mjs';
import { ASSISTANT_VOICE_TEST_TEXT } from '../assistant.mjs';

const TOKEN = 'integration-test-token-0123456789abcdef';
const KEY = 'sk-integration-secret-key-ABCDEFG';

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function silentWav() {
  const data = Buffer.alloc(3200);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function sendJson(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function createMockAi(t, { models, modelsV2 } = {}) {
  const state = {
    models: models ?? [
      { id: 'text-embedding-3-large', created: 5000 },
      { id: 'gpt-latest', created: 3000 },
      { id: 'gpt-older', created: 1000 },
    ],
    modelsV2: modelsV2 ?? [{ id: 'gpt-v2-newest', created: 9000, context_length: 200000 }],
    modelRequests: 0,
    modelBases: [],
    modelAuth: [],
    chatBodies: [],
    chatDelayMs: 0,
    chatChunks: ['Hel', 'lo'],
    chatStatus: 0,
    transcriptions: [],
    transcriptionText: '你好，请介绍一下你自己。',
    transcriptionStatus: 0,
    transcriptionDelayMs: 0,
    failModels: null,
    lastChatAuth: '',
  };
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      const version = pathname.split('/')[1] || 'v1';
      if (req.method === 'GET' && /^\/v\d+\/models$/.test(pathname)) {
        state.modelRequests += 1;
        state.modelBases.push(version);
        state.modelAuth.push(req.headers.authorization || '');
        if (state.failModels) {
          sendJson(res, state.failModels.status, { error: { message: state.failModels.message } });
          return;
        }
        sendJson(res, 200, { object: 'list', data: version === 'v2' ? state.modelsV2 : state.models });
        return;
      }
      if (req.method === 'POST' && /^\/v\d+\/chat\/completions$/.test(pathname)) {
        const raw = await readBody(req);
        let parsed = {};
        try { parsed = JSON.parse(raw); } catch { /* keep empty for assertion */ }
        state.chatBodies.push(parsed);
        state.lastChatAuth = req.headers.authorization || '';
        state.chatPath = pathname;
        if (state.chatStatus) {
          sendJson(res, state.chatStatus, { error: { message: 'mock chat failure' } });
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (content) => {
          if (res.destroyed || res.writableEnded) return;
          try {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
          } catch { /* client went away */ }
        };
        send(state.chatChunks[0] ?? '');
        const finish = () => {
          for (const chunk of state.chatChunks.slice(1)) send(chunk);
          if (!res.destroyed && !res.writableEnded) {
            try { res.end('data: [DONE]\n\n'); } catch { /* ignore */ }
          }
        };
        if (state.chatDelayMs > 0) {
          const timer = setTimeout(finish, state.chatDelayMs);
          res.on('close', () => clearTimeout(timer));
        } else {
          finish();
        }
        return;
      }
      if (req.method === 'POST' && /^\/v\d+\/audio\/transcriptions$/.test(pathname)) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        state.transcriptions.push({ pathname, raw, headers: req.headers });
        if (state.transcriptionDelayMs > 0) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, state.transcriptionDelayMs));
        }
        if (state.transcriptionStatus) {
          sendJson(res, state.transcriptionStatus, { error: { message: 'mock transcription failure' } });
          return;
        }
        sendJson(res, 200, { text: state.transcriptionText });
        return;
      }
      if (req.method === 'POST' && /^\/v\d+\/tools\/asr$/.test(pathname)) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        state.transcriptions.push({ pathname, raw, headers: req.headers });
        if (state.transcriptionDelayMs > 0) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, state.transcriptionDelayMs));
        }
        if (state.transcriptionStatus) {
          sendJson(res, state.transcriptionStatus, { error: { message: 'mock transcription failure' } });
          return;
        }
        sendJson(res, 200, { text: state.transcriptionText, duration_ms: 1200, request_id: 'mock-asr' });
        return;
      }
      sendJson(res, 404, { error: { message: 'not found' } });
    } catch (err) {
      sendJson(res, 500, { error: { message: err.message } });
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${port}`, state };
}

async function launchBridge(t, options = {}) {
  const { dataDir: suppliedDir, env: extraEnv, ...rest } = options;
  const dataDir = suppliedDir ?? await mkdtemp(join(tmpdir(), 'clt-ai-bridge-'));
  const bridge = await startAiBridge({
    port: 0,
    token: TOKEN,
    dataDir,
    env: {
      OLLAMA_BASE_URL: 'http://127.0.0.1:1',
      OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
      ...(extraEnv ?? {}),
    },
    refreshIntervalMs: 60 * 60 * 1000,
    idleAfterDoneMs: 10000,
    log() {},
    warn() {},
    ...rest,
  });
  t.after(async () => {
    try { await bridge.close(); } catch { /* ignore */ }
    if (!suppliedDir) await rm(dataDir, { recursive: true, force: true });
  });
  return { bridge, dataDir, base: `http://127.0.0.1:${bridge.port}` };
}

async function apiCall(bridge, path, { method = 'GET', body, token = TOKEN, origin, headers = {}, rawBody } = {}) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders['X-CLT-AI-Token'] = token;
  if (origin) requestHeaders.origin = origin;
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${bridge.port}${path}`, {
    method,
    headers: requestHeaders,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON */ }
  return { response, status: response.status, data, text };
}

function openHudSocket(t, bridge, { token = TOKEN, origin } = {}) {
  const url = `ws://127.0.0.1:${bridge.port}/ws?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(url, origin ? { headers: { origin } } : undefined);
  const messages = [];
  const waiters = new Set();
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    messages.push(msg);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(msg)) waiter.resolve(msg);
    }
  });
  ws.on('error', () => {});
  const client = {
    ws,
    messages,
    waitFor(predicate, { timeout = 4000, since = 0 } = {}) {
      for (let i = since; i < messages.length; i += 1) {
        if (predicate(messages[i])) return Promise.resolve(messages[i]);
      }
      return new Promise((resolve, reject) => {
        const waiter = {
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            waiters.delete(waiter);
            resolve(msg);
          },
        };
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error('Timed out waiting for HUD WebSocket message'));
        }, timeout);
        waiters.add(waiter);
      });
    },
    opened: new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    }),
  };
  t.after(() => {
    for (const waiter of waiters) clearTimeout(waiter.timer);
    try { ws.terminate(); } catch { /* ignore */ }
  });
  return client;
}

function assertNoSecret(value, secret = KEY) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.ok(!text.includes(secret), 'API key must never appear in API/WS output');
}

class FakeAssistantVoice extends EventEmitter {
  constructor() {
    super();
    this.calls = [];
    this.spoken = [];
    this.listenOptions = null;
    this.speakOptions = null;
    this.autoEndSpeech = false;
    this.autoSpeechOk = true;
  }

  start() {
    this.calls.push('start');
    this.emit('ready', {
      hotkey: 'Ctrl+Alt+Space',
      hotkeyRegistered: true,
      culture: 'zh-CN',
      recognizers: 1,
      voices: 2,
    });
  }

  startListening(options = {}) {
    this.calls.push('listen');
    this.listenOptions = options;
    return true;
  }

  cancelListening() {
    this.calls.push('cancel-listen');
  }

  speak(text, options = {}) {
    this.calls.push('speak');
    this.spoken.push(text);
    this.speakOptions = options;
    if (this.autoEndSpeech) {
      const engine = typeof options.voice === 'string' && options.voice.startsWith('edge:') ? 'edge' : 'windows';
      const info = { voice: options.voice, engine, fallback: false, fallbackReason: '' };
      setImmediate(() => {
        this.emit('speak-start', info);
        this.emit('speak-end', { ok: this.autoSpeechOk !== false, ...info });
      });
    }
    return true;
  }

  stopSpeaking() {
    this.calls.push('stop-speak');
  }

  dispose() {
    this.calls.push('dispose');
  }
}

test('HTTP and WebSocket access control: local token, origin, CSP and static console', { timeout: 15000 }, async (t) => {
  const { bridge, base, dataDir } = await launchBridge(t);
  await bridge.initialRefresh;

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await page.text();
  assert.match(html, /AI BRIDGE/);
  assert.ok(html.includes(`v${AI_BRIDGE_VERSION}`), 'the console displays the package version');
  assert.ok(!html.includes('__CLT_VERSION__'), 'no unreplaced version placeholder is served');
  for (const url of ['https://buymeacoffee.com/gugugubear', 'https://ko-fi.com/gugugubear']) {
    assert.ok(
      html.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`),
      `console exposes the optional support link ${url} safely`,
    );
  }
  assert.ok(!html.includes(TOKEN), 'console HTML must not include the shared token');
  assert.ok(!html.includes(dataDir), 'console HTML must not expose local paths');

  const js = await fetch(`${base}/admin.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /text\/javascript/);
  const css = await fetch(`${base}/admin.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  let res = await apiCall(bridge, '/api/providers', { token: null });
  assert.equal(res.status, 401);
  res = await apiCall(bridge, '/api/providers', { token: 'wrong-token' });
  assert.equal(res.status, 401);
  res = await apiCall(bridge, '/api/providers', { token: null, headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.server.name, 'clt-ai-bridge');
  assert.equal(res.data.server.version, AI_BRIDGE_VERSION);
  assert.equal(res.data.providers.length >= 15, true);
  const statusRes = await apiCall(bridge, '/api/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.data.version, AI_BRIDGE_VERSION);

  res = await apiCall(bridge, '/api/providers', { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  res = await apiCall(bridge, '/api/providers', { origin: 'null' });
  assert.equal(res.status, 200);
  res = await apiCall(bridge, '/api/providers', { origin: 'http://localhost:3123' });
  assert.equal(res.status, 200);

  res = await apiCall(bridge, '/api/stopped', { origin: 'https://evil.example' });
  assert.equal(res.status, 403);

  const client = openHudSocket(t, bridge);
  await client.opened;
  const hello = await client.waitFor((msg) => msg.type === 'hello');
  assert.equal(hello.protocol, 'clt-ai');
  assert.equal(hello.v, 1);
  assert.equal(hello.data.server, 'clt-ai-bridge');
  assert.equal(hello.data.version, AI_BRIDGE_VERSION);
  assert.deepEqual(hello.data.capabilities, ['chat', 'models', 'voice-browser']);
  const idle = await client.waitFor((msg) => msg.type === 'state');
  assert.equal(idle.data.phase, 'idle');
  assertNoSecret(client.messages, TOKEN);
  client.ws.close();

  const rejected = (extraQuery, origin) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/ws?token=${extraQuery}`, origin ? { headers: { origin } } : undefined);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; ws.terminate(); reject(new Error('expected WebSocket rejection')); }
    }, 2000);
    ws.on('unexpected-response', (request, response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const status = response.statusCode;
      response.resume();
      ws.terminate();
      resolve(status);
    });
    ws.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      reject(new Error('WebSocket unexpectedly opened'));
    });
    ws.on('error', () => {});
  });
  assert.equal(await rejected('wrong', undefined), 401);
  assert.equal(await rejected(TOKEN, 'https://evil.example'), 403);
});

test('console loads the HUD visual system from local, CSP-safe assets', { timeout: 15000 }, async (t) => {
  const { base } = await launchBridge(t);
  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('content-security-policy') ?? '', /font-src 'self'/);
  const html = await htmlRes.text();
  assert.match(html, /class="ambient"/, 'the orbital field layer is part of the console shell');
  assert.match(html, /class="brand-mark"[\s\S]*<svg/, 'the top bar uses the silver/ice orbit mark');

  const cssRes = await fetch(`${base}/admin.css`);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get('content-security-policy') ?? '', /font-src 'self'/);
  const css = await cssRes.text();
  for (const family of ['Rajdhani', 'Orbitron', 'JetBrains Mono']) {
    assert.ok(css.includes(`font-family: "${family}"`), `console declares the local ${family} family`);
  }
  assert.match(css, /--primary:\s*#edf1f5/i, 'primary ink matches the HUD silver');
  assert.match(css, /--accent:\s*#9bcfeb/i, 'accent matches the HUD ice blue');
  assert.match(css, /--danger:\s*#ff6b57/i, 'alerts match the HUD coral');
  assert.ok(!/@import\b/i.test(css), 'the console stylesheet never imports another stylesheet');
  assert.ok(!/url\(\s*["']?https?:/i.test(css), 'the console stylesheet never fetches remote visual assets');

  const fonts = [
    'Rajdhani-Regular.woff2',
    'Rajdhani-SemiBold.woff2',
    'Rajdhani-Bold.woff2',
    'Orbitron-Medium.woff2',
    'JetBrainsMono-Regular.woff2',
    'JetBrainsMono-Medium.woff2',
    'JetBrainsMono-SemiBold.woff2',
  ];
  for (const name of fonts) {
    assert.ok(css.includes(`/assets/fonts/${name}`), `the stylesheet references ${name}`);
    const fontRes = await fetch(`${base}/assets/fonts/${name}`);
    assert.equal(fontRes.status, 200, `${name} is served from the loopback bridge`);
    assert.match(fontRes.headers.get('content-type') ?? '', /^font\/woff2/);
    assert.match(fontRes.headers.get('content-security-policy') ?? '', /font-src 'self'/);
    assert.equal(fontRes.headers.get('cache-control'), 'no-store');
    const body = Buffer.from(await fontRes.arrayBuffer());
    assert.equal(body.subarray(0, 4).toString('latin1'), 'wOF2', `${name} is a real WOFF2 font`);
    assert.ok(body.length > 1000, `${name} is not an empty placeholder`);
  }
});

test('startup model discovery uses environment credentials, sorts models and auto-selects only from returned data', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t, {
    models: [
      { id: 'text-embedding-3-large', created: 5000 },
      { id: 'gpt-latest', created: 3000, context_length: 400000 },
      { id: 'gpt-older', created: 1000 },
    ],
  });
  const envKey = 'sk-env-integration-secret-123456';
  const { bridge, dataDir } = await launchBridge(t, {
    env: { OPENAI_API_KEY: envKey, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
  });
  await bridge.initialRefresh;
  const res = await apiCall(bridge, '/api/providers');
  assert.equal(res.status, 200);
  const openai = res.data.providers.find((p) => p.id === 'openai');
  assert.equal(openai.keySource, 'env');
  assert.equal(openai.envKeyName, 'OPENAI_API_KEY');
  assert.equal(openai.keyPresent, true);
  assert.equal(openai.storedKeyPresent, false);
  assert.equal(openai.keyMask.endsWith(envKey.slice(-4)), true);
  assert.ok(!openai.keyMask.includes(envKey.slice(0, 8)));
  assert.equal(openai.baseUrl, `${mock.base}/v1`);
  assert.equal(openai.baseUrlSource, 'env');
  assert.deepEqual(openai.models.map((m) => m.id), ['text-embedding-3-large', 'gpt-latest', 'gpt-older']);
  assert.equal(openai.models[0].kind, 'embedding');
  assert.equal(openai.models[1].contextLength, 400000);
  assert.equal(openai.error, '');
  assert.equal(typeof openai.updatedAt, 'number');
  assert.equal(res.data.activeProvider, 'openai');
  assert.equal(res.data.activeModel, 'gpt-latest');
  assert.equal(mock.state.modelAuth[0], `Bearer ${envKey}`);
  assertNoSecret(res.data, envKey);
  const configText = await readFile(join(dataDir, 'ai-config.json'), 'utf8');
  assert.ok(!configText.includes(envKey), 'environment keys must not be copied into the config file');
});

test('saving a key refreshes the vendor list, keeps old models on failure, masks credentials and persists across restart', { timeout: 20000 }, async (t) => {
  const mock = await createMockAi(t);
  const { bridge, dataDir } = await launchBridge(t, {
    env: { OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
  });
  await bridge.initialRefresh;
  assert.equal(mock.state.modelRequests, 0);

  let res = await apiCall(bridge, '/api/refresh', { method: 'POST', body: { provider: 'openai' } });
  assert.equal(res.status, 200);
  let openai = res.data.providers.find((p) => p.id === 'openai');
  assert.match(openai.error, /API Key/);
  assert.equal(openai.keyPresent, false);
  assert.equal(mock.state.modelRequests, 0, 'manual refresh without a key must not perform a network request');

  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: KEY } });
  assert.equal(res.status, 200);
  openai = res.data.providers.find((p) => p.id === 'openai');
  assert.equal(openai.keySource, 'stored');
  assert.equal(openai.keyPresent, true);
  assert.equal(openai.storedKeyPresent, true);
  assert.equal(openai.keyMask, `••••••••${KEY.slice(-4)}`);
  assert.deepEqual(openai.models.map((m) => m.id), ['text-embedding-3-large', 'gpt-latest', 'gpt-older']);
  assert.equal(res.data.activeProvider, 'openai');
  assert.equal(res.data.activeModel, 'gpt-latest');
  assert.equal(mock.state.modelAuth[0], `Bearer ${KEY}`);
  assertNoSecret(res.data);
  const configText = await readFile(join(dataDir, 'ai-config.json'), 'utf8');
  assert.ok(configText.includes(KEY), 'the local config file should contain the stored key');
  assert.ok(!res.text.includes('"apiKey"'), 'the sanitized response must not contain an apiKey field');

  // A failed refresh must not erase the last successful catalogue and must not leak the key.
  mock.state.failModels = { status: 401, message: `Incorrect API key provided: ${KEY}` };
  res = await apiCall(bridge, '/api/refresh', { method: 'POST', body: { provider: 'openai' } });
  assert.equal(res.status, 200);
  openai = res.data.providers.find((p) => p.id === 'openai');
  assert.match(openai.error, /^401 /);
  assert.ok(!openai.error.includes(KEY));
  assert.match(openai.error, /\[redacted\]/);
  assert.deepEqual(openai.models.map((m) => m.id), ['text-embedding-3-large', 'gpt-latest', 'gpt-older']);
  assert.equal(res.data.activeModel, 'gpt-latest');
  assertNoSecret(res.data);

  mock.state.failModels = null;
  mock.state.models = [
    ...mock.state.models,
    { id: 'gpt-newest', created: 8000, context_length: 1000000 },
  ];
  res = await apiCall(bridge, '/api/refresh', { method: 'POST', body: { provider: 'openai' } });
  openai = res.data.providers.find((p) => p.id === 'openai');
  assert.equal(openai.error, '');
  assert.equal(openai.models[0].id, 'gpt-newest');
  assert.equal(res.data.activeModel, 'gpt-latest', 'a refresh does not silently replace an explicit selection');

  res = await apiCall(bridge, '/api/active', { method: 'POST', body: { provider: 'openai', model: 'text-embedding-3-large' } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/active', { method: 'POST', body: { provider: 'openai', model: 'not-in-the-list' } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/active', { method: 'POST', body: { provider: 'openai', model: 'gpt-newest' } });
  assert.equal(res.status, 200);
  assert.equal(res.data.activeModel, 'gpt-newest');

  const before = openai.updatedAt;
  mock.state.failModels = { status: 500, message: 'upstream exploded' };
  const configSaved = await readFile(join(dataDir, 'ai-config.json'), 'utf8');
  assert.ok(configSaved.includes('"activeModel": "gpt-newest"'));
  assert.equal(before, openai.updatedAt);

  // Restart with the same local data directory: key, cache and selection survive.
  await bridge.close();
  mock.state.failModels = null;
  const second = await startAiBridge({
    port: 0,
    token: TOKEN,
    dataDir,
    env: { OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    refreshIntervalMs: 60 * 60 * 1000,
    idleAfterDoneMs: 10000,
    log() {},
    warn() {},
  });
  t.after(() => second.close());
  await second.initialRefresh;
  const snap = await apiCall(second, '/api/providers');
  const restored = snap.data.providers.find((p) => p.id === 'openai');
  assert.equal(restored.keySource, 'stored');
  assert.equal(restored.keyPresent, true);
  assert.equal(restored.modelCount, 4);
  assert.equal(snap.data.activeProvider, 'openai');
  assert.equal(snap.data.activeModel, 'gpt-newest');
  assertNoSecret(snap.data);
});

test('changing credentials clears the old catalogue and refresh picks matching models for the new endpoint', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t);
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
  });
  await bridge.initialRefresh;
  let res = await apiCall(bridge, '/api/providers');
  assert.equal(res.data.activeModel, 'gpt-latest');

  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { baseUrl: `${mock.base}/v2` } });
  assert.equal(res.status, 200);
  const openai = res.data.providers.find((p) => p.id === 'openai');
  assert.equal(openai.baseUrlSource, 'stored');
  assert.deepEqual(openai.models.map((m) => m.id), ['gpt-v2-newest']);
  assert.equal(res.data.activeModel, 'gpt-v2-newest');
  assert.equal(mock.state.modelBases.includes('v2'), true);

  const calls = mock.state.modelRequests;
  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { clearBaseUrl: true } });
  assert.equal(res.status, 200);
  const restored = res.data.providers.find((p) => p.id === 'openai');
  assert.equal(restored.baseUrlSource, 'env');
  assert.equal(restored.baseUrl, `${mock.base}/v1`);
  assert.deepEqual(restored.models.map((m) => m.id), ['text-embedding-3-large', 'gpt-latest', 'gpt-older']);
  assert.equal(res.data.activeModel, 'gpt-latest');
});

test('chat streams NDJSON, drives HUD state over WebSocket, rejects a second stream, and accepts voice presence', { timeout: 20000 }, async (t) => {
  const mock = await createMockAi(t);
  mock.state.chatDelayMs = 1000;
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
  });
  await bridge.initialRefresh;
  let res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: KEY } });
  assert.equal(res.status, 200);
  assert.equal(res.data.activeModel, 'gpt-latest');

  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'hello' && msg.data.activeModel === 'gpt-latest');

  const before = hud.messages.length;
  const messages = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'Previous answer' },
    { role: 'user', content: 'Say hello' },
  ];
  const chatPromise = fetch(`http://127.0.0.1:${bridge.port}/api/chat`, {
    method: 'POST',
    headers: { 'X-CLT-AI-Token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
  const thinking = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'thinking', { since: before });
  assert.equal(thinking.data.provider, 'openai');
  assert.equal(thinking.data.model, 'gpt-latest');
  assert.equal(thinking.data.userText, 'Say hello');
  const answering = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'answering', { since: before });
  assert.match(answering.data.assistantText, /Hel/);

  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages } });
  assert.equal(res.status, 409);
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'speaking', assistantText: 'should be ignored while busy' } });
  assert.equal(res.status, 200);
  assert.equal(res.data.ignored, true);
  assert.equal(res.data.busy, true);
  res = await apiCall(bridge, '/api/stop', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.data.stopped, true);

  const response = await chatPromise;
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform');
  const ndjson = (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(ndjson[0].type, 'start');
  assert.equal(ndjson[0].phase, 'thinking');
  const deltas = ndjson.filter((event) => event.type === 'delta').map((event) => event.text).join('');
  assert.equal(deltas, 'Hel');
  const done = ndjson.find((event) => event.type === 'done');
  assert.equal(done.text, 'Hel');
  assert.equal(done.stopped, true);
  assert.equal(ndjson.some((event) => event.type === 'error'), false);

  const doneState = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done' && msg.data.assistantText === 'Hel', { since: before });
  assert.equal(doneState.data.userText, 'Say hello');
  assert.equal(doneState.data.error, '');
  assert.ok(hud.messages.some((msg) => msg.type === 'state' && msg.data.phase === 'answering' && msg.data.assistantText === 'Hel'));
  assert.ok(mock.state.chatBodies.length >= 1);
  assert.equal(mock.state.chatBodies[0].model, 'gpt-latest');
  assert.equal(mock.state.chatBodies[0].messages[0].role, 'system');
  assert.match(mock.state.chatBodies[0].messages[0].content, /CLT \/\/ ORBITAL/);
  assert.deepEqual(mock.state.chatBodies[0].messages.slice(1), messages);
  assert.equal(mock.state.lastChatAuth, `Bearer ${KEY}`);
  assertNoSecret(hud.messages, KEY);
  assertNoSecret(await readFile(join(bridge.dataDir, 'ai-models.json'), 'utf8'), KEY);

  res = await apiCall(bridge, '/api/status');
  assert.equal(res.data.busy, false);
  res = await apiCall(bridge, '/api/stop', { method: 'POST', body: {} });
  assert.equal(res.data.stopped, false);

  const beforeVoice = hud.messages.length;
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'speaking', assistantText: 'Hel', userText: 'Say hello' } });
  assert.equal(res.status, 200);
  const speaking = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'speaking', { since: beforeVoice });
  assert.equal(speaking.data.assistantText, 'Hel');
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'done', assistantText: 'Hel', userText: 'Say hello' } });
  assert.equal(res.status, 200);
  const voiceDone = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done', { since: beforeVoice });
  assert.equal(voiceDone.data.assistantText, 'Hel');
});

test('the first streamed answer is delivered without stop and completes normally', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t);
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
  });
  await bridge.initialRefresh;
  let res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: KEY } });
  assert.equal(res.status, 200);
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle');
  const before = hud.messages.length;
  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'Hi' }] } });
  assert.equal(res.status, 200);
  const events = res.text.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(events.find((e) => e.type === 'done').text, 'Hello');
  assert.equal(events.some((e) => e.type === 'error'), false);
  const done = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done', { since: before });
  assert.equal(done.data.assistantText, 'Hello');
  assert.equal(mock.state.chatBodies.at(-1).stream, true);
});

test('invalid chat input, unknown routes, origin denial, size limits and validation errors are handled', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t);
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
  });
  await bridge.initialRefresh;
  let res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'no model' }] } });
  assert.equal(res.status, 409);
  res = await apiCall(bridge, '/api/active', { method: 'POST', body: { provider: 'openai', model: 'gpt-latest' } });
  assert.equal(res.status, 400);

  res = await apiCall(bridge, '/api/refresh', { method: 'POST', body: { provider: 'does-not-exist' } });
  assert.equal(res.status, 404);
  res = await apiCall(bridge, '/api/not-a-route');
  assert.equal(res.status, 404);
  res = await apiCall(bridge, '/api/stop', { method: 'GET' });
  assert.equal(res.status, 405);
  assert.equal(res.response.headers.get('allow'), 'POST');
  res = await apiCall(bridge, '/api/refresh', { method: 'POST', rawBody: '{bad json', headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/refresh', { method: 'POST', rawBody: 'x'.repeat(600 * 1024), headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 413);

  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: 123 } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: 'x'.repeat(600) } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { baseUrl: 'ftp://example.test/v1' } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { baseUrl: 'https://user:password@example.test/v1' } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/providers/unknown', { method: 'POST', body: { apiKey: 'x' } });
  assert.equal(res.status, 404);
  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: KEY } });
  assert.equal(res.status, 200);

  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: [] } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: [{ role: 'assistant', content: 'not a user turn' }] } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'x'.repeat(12001) }] } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: Array.from({ length: 25 }, () => ({ role: 'user', content: 'x' })) } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'thinking' } });
  assert.equal(res.status, 400);

  mock.state.chatStatus = 502;
  mock.state.chatChunks = ['ignored'];
  res = await apiCall(bridge, '/api/providers/openai', { method: 'POST', body: { apiKey: KEY } });
  assert.equal(res.status, 200);
  res = await apiCall(bridge, '/api/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'cause upstream error' }] } });
  assert.equal(res.status, 200);
  const events = res.text.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'error');
  assert.match(events.at(-1).error, /502/);
  assertNoSecret(res.data);
});

test('presence is clipped, keeps voice phases independent from chat and returns to idle after the configured delay', { timeout: 15000 }, async (t) => {
  const { bridge } = await launchBridge(t, { idleAfterDoneMs: 90 });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle');
  const since = hud.messages.length;
  let res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'listening' } });
  assert.equal(res.status, 200);
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since });
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'speaking', assistantText: 'x'.repeat(8000), userText: 'Q' } });
  assert.equal(res.status, 200);
  const speaking = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'speaking', { since });
  assert.equal(speaking.data.assistantText.length, 6000);
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'done' } });
  assert.equal(res.status, 200);
  const done = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done', { since });
  assert.equal(done.data.assistantText.length, 6000);
  const idle = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle', { since });
  assert.equal(idle.data.assistantText, '');
  assert.equal(idle.data.userText, '');

  const sinceError = hud.messages.length;
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'error', error: 'microphone unavailable' } });
  assert.equal(res.status, 200);
  const errorState = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'error', { since: sinceError });
  assert.equal(errorState.data.error, 'microphone unavailable');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle', { since: sinceError });
  res = await apiCall(bridge, '/api/presence', { method: 'POST', body: { phase: 'idle' } });
  assert.equal(res.status, 200);
});

test('the model list timer refreshes configured vendors automatically and keeps the active selection', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t);
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    refreshIntervalMs: 70,
  });
  await bridge.initialRefresh;
  const initial = mock.state.modelRequests;
  assert.ok(initial >= 1);
  const deadline = Date.now() + 3000;
  while (mock.state.modelRequests <= initial && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.ok(mock.state.modelRequests > initial, 'the scheduled timer must refresh the configured provider list');
  const snap = await apiCall(bridge, '/api/providers');
  assert.equal(snap.data.activeProvider, 'openai');
  assert.equal(snap.data.activeModel, 'gpt-latest');
  assert.equal(snap.data.providers.find((p) => p.id === 'openai').error, '');
  assert.ok(snap.data.refreshIntervalMs >= 50);
});

test('a bridge requires a non-empty token and reports startup validation errors', async () => {
  await assert.rejects(() => startAiBridge({ port: 0, token: '', dataDir: join(tmpdir(), 'unused-clt-ai') }), /token/i);
  await assert.rejects(() => startAiBridge({ port: 70000, token: TOKEN, dataDir: join(tmpdir(), 'unused-clt-ai') }), /port/i);
});

test('CLT_AI_DATA_DIR overrides the Windows profile directory for isolated testing and custom storage', () => {
  const custom = join(tmpdir(), 'clt-ai-custom-data-dir');
  assert.equal(
    defaultAiDataDir({ CLT_AI_DATA_DIR: custom, APPDATA: 'C:\\Users\\example\\AppData\\Roaming' }),
    custom,
    'the explicit override must win over APPDATA',
  );
  assert.equal(
    defaultAiDataDir({ APPDATA: 'C:\\Users\\example\\AppData\\Roaming' }),
    join('C:\\Users\\example\\AppData\\Roaming', 'CLT-ORBITAL'),
    'without an override the per-user profile directory is used',
  );
});

test('desktop assistant is opt-in and its context, speech, voice and STT settings are authenticated, validated and persisted', { timeout: 15000 }, async (t) => {
  const { bridge, dataDir } = await launchBridge(t);
  await bridge.initialRefresh;

  let res = await apiCall(bridge, '/api/assistant', { token: null });
  assert.equal(res.status, 401);
  res = await apiCall(bridge, '/api/assistant');
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.enabled, false, 'desktop voice is opt-in');
  assert.equal(res.data.assistant.voiceReady, false);
  assert.equal(res.data.assistant.desktopContext, false, 'read-only desktop context is off by default');
  assert.equal(res.data.assistant.speech, true);
  assert.equal(res.data.assistant.voice, 'edge:zh-CN-XiaoxiaoNeural');
  assert.equal(res.data.assistant.persona, 'warm');
  assert.equal(res.data.assistant.sttEngine, 'local');
  assert.equal(res.data.assistant.sttProvider, '');
  assert.equal(res.data.assistant.sttModel, 'whisper-1');
  assert.equal(res.data.assistant.sttLanguage, 'auto');
  const status = await apiCall(bridge, '/api/status');
  assert.equal(status.data.assistant.desktopContext, false);
  assert.equal(status.data.capabilities.includes('desktop-voice'), false);

  res = await apiCall(bridge, '/api/assistant/settings', { token: null, method: 'POST', body: { desktopContext: true } });
  assert.equal(res.status, 401);
  res = await apiCall(bridge, '/api/assistant/settings', { method: 'GET' });
  assert.equal(res.status, 405);
  res = await apiCall(bridge, '/api/assistant/settings', { method: 'POST', body: {} });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/assistant/settings', { method: 'POST', body: { desktopContext: 'yes' } });
  assert.equal(res.status, 400);
  res = await apiCall(bridge, '/api/assistant/settings', { method: 'POST', body: { speech: 'loud' } });
  assert.equal(res.status, 400);
  for (const body of [
    { voice: 'edge:no-such-voice' },
    { persona: 'angry' },
    { sttEngine: 'remote' },
    { sttProvider: 'nonexistent' },
    { sttProvider: 'anthropic' },
    { sttModel: '   ' },
    { sttModel: 'x'.repeat(121) },
    { sttModel: 42 },
    { sttLanguage: 'fr' },
  ]) {
    const bad = await apiCall(bridge, '/api/assistant/settings', { method: 'POST', body });
    assert.equal(bad.status, 400, `invalid assistant setting rejected: ${JSON.stringify(body)}`);
  }

  res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: {
      desktopContext: true,
      speech: false,
      voice: 'edge:zh-CN-YunxiNeural',
      persona: 'cheerful',
      sttEngine: 'cloud',
      sttProvider: 'openai',
      sttModel: 'whisper-large-v3-turbo',
      sttLanguage: 'zh',
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.desktopContext, true);
  assert.equal(res.data.assistant.speech, false);
  assert.equal(res.data.assistant.voice, 'edge:zh-CN-YunxiNeural');
  assert.equal(res.data.assistant.persona, 'cheerful');
  assert.equal(res.data.assistant.sttEngine, 'cloud');
  assert.equal(res.data.assistant.sttProvider, 'openai');
  assert.equal(res.data.assistant.sttModel, 'whisper-large-v3-turbo');
  assert.equal(res.data.assistant.sttLanguage, 'zh');
  const config = JSON.parse(await readFile(join(dataDir, 'ai-config.json'), 'utf8'));
  assert.deepEqual(config.assistant, {
    desktopContext: true,
    speech: false,
    voice: 'edge:zh-CN-YunxiNeural',
    persona: 'cheerful',
    sttEngine: 'cloud',
    sttProvider: 'openai',
    sttModel: 'whisper-large-v3-turbo',
    sttLanguage: 'zh',
  });
  res = await apiCall(bridge, '/api/assistant/reset', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.historyMessages, 0);

  const second = await startAiBridge({
    port: 0,
    token: TOKEN,
    dataDir,
    env: { OLLAMA_BASE_URL: 'http://127.0.0.1:1', OPENAI_BASE_URL: 'http://127.0.0.1:1/v1' },
    refreshIntervalMs: 60 * 60 * 1000,
    log() {},
    warn() {},
  });
  t.after(() => second.close());
  await second.initialRefresh;
  const reloaded = await apiCall(second, '/api/assistant');
  assert.equal(reloaded.data.assistant.desktopContext, true, 'settings survive a bridge restart');
  assert.equal(reloaded.data.assistant.speech, false);
  assert.equal(reloaded.data.assistant.voice, 'edge:zh-CN-YunxiNeural');
  assert.equal(reloaded.data.assistant.persona, 'cheerful');
  assert.equal(reloaded.data.assistant.sttEngine, 'cloud');
  assert.equal(reloaded.data.assistant.sttProvider, 'openai');
  assert.equal(reloaded.data.assistant.sttModel, 'whisper-large-v3-turbo');
  assert.equal(reloaded.data.assistant.sttLanguage, 'zh');
});

test('desktop voice runs a spoken, context-aware assistant turn with memory and HUD phases', { timeout: 20000 }, async (t) => {
  const mock = await createMockAi(t);
  const answer = '桌面运行正常，CPU 负载 12.5%。';
  mock.state.chatChunks = [answer];
  const fake = new FakeAssistantVoice();
  const GiB = 1024 ** 3;
  const snapshot = {
    ts: Date.now(),
    source: 'live',
    host: {
      hostname: 'private-host',
      os: 'Windows 11 Pro',
      arch: 'x64',
      uptimeSec: 3720,
      cpuModel: 'private-cpu-model',
      cores: 8,
      threads: 16,
      totalMemBytes: 32 * GiB,
      gpuModel: 'private-gpu-model',
      gpuMemBytes: null,
      diskLabel: 'C:',
      account: 'private-account',
      ip: '10.77.88.99',
    },
    metrics: {
      cpuLoad: 12.5,
      cpuTemp: 45.7,
      cpuFreqGhz: 4.1,
      gpuLoad: null,
      gpuTemp: null,
      gpuVramUsedPct: null,
      memUsedPct: 25,
      memUsedBytes: 8 * GiB,
      memTotalBytes: 32 * GiB,
      diskUsedPct: 44.4,
      diskUsedBytes: null,
      diskTotalBytes: null,
      diskReadBps: 0,
      diskWriteBps: 0,
      netDownBps: 1234567,
      netUpBps: 234567,
      netLatencyMs: 18.2,
      netJitterMs: 2.1,
      batteryPct: 83,
      processCount: 123,
      portCount: 7,
    },
    processes: [],
    network: {
      iface: 'private-interface',
      mode: 'direct',
      detail: 'private-gateway-detail',
      ports: [],
      adapter: 'private-adapter',
      ipv4: '10.77.88.99',
      prefixLength: 24,
      gateway: '10.77.88.1',
      dns: ['10.77.88.2'],
      linkSpeedMbps: 2500,
      linkStatus: 'Up',
      lossPct: 0.4,
      tcpConnections: 431,
      udpEndpoints: 16,
    },
    activeWindow: null,
  };
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    assistant: true,
    assistantVoice: fake,
    getDesktopSnapshot: () => snapshot,
  });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  const hello = await hud.waitFor((msg) => msg.type === 'hello');
  assert.deepEqual(hello.data.capabilities, ['chat', 'models', 'voice-browser', 'desktop-voice']);
  const initial = await hud.waitFor((msg) => msg.type === 'state');
  assert.equal(initial.data.assistantAvailable, true);
  assert.equal(initial.data.assistantActive, false);
  assert.equal(initial.data.phase, 'idle');

  let res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: {
      desktopContext: true,
      speech: true,
      voice: 'edge:zh-CN-XiaoyiNeural',
      persona: 'cheerful',
    },
  });
  assert.equal(res.status, 200);
  const beforeListen = hud.messages.length;
  fake.emit('hotkey');
  const listening = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeListen });
  assert.equal(listening.data.assistantActive, true, 'listening turns the desktop assistant entry on');
  assert.ok(fake.calls.includes('listen'));
  assert.equal(fake.listenOptions.engine, 'local');

  const beforeCancel = hud.messages.length;
  fake.emit('hotkey');
  const canceled = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle', { since: beforeCancel });
  assert.equal(canceled.data.assistantActive, false);
  assert.ok(fake.calls.includes('cancel-listen'));

  const beforeToggle = hud.messages.length;
  hud.ws.send(JSON.stringify({ protocol: 'clt-ai', v: 1, type: 'assistant-command', action: 'toggle' }));
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeToggle });

  const beforeSpeak = hud.messages.length;
  fake.emit('transcript', { text: '电脑现在怎么样？', confidence: 0.91 });
  const speaking = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'speaking' && msg.data.userText === '电脑现在怎么样？', { since: beforeSpeak, timeout: 6000 });
  assert.equal(speaking.data.assistantActive, true);
  assert.deepEqual(fake.spoken, [answer], 'the final reply is spoken through the desktop voice helper');
  assert.ok(fake.calls.includes('speak'));
  assert.deepEqual(fake.speakOptions, { voice: 'edge:zh-CN-XiaoyiNeural', persona: 'cheerful' });

  const firstBody = mock.state.chatBodies.at(-1);
  assert.equal(firstBody.messages[0].role, 'system');
  const system = firstBody.messages[0].content;
  assert.match(system, /READ-ONLY LOCAL DESKTOP CONTEXT/);
  assert.match(system, /CPU load 12\.5%/);
  assert.match(system, /RAM 8\.0 GB \/ 32\.0 GB \(25%\)/);
  assert.match(system, /down 1\.18 MB\/s/);
  assert.match(system, /latency 18\.2 ms/);
  assert.match(system, /明快、活泼、有朝气/, 'the selected reply persona is part of the assistant prompt');
  assert.match(system, /个别词明显是同音误识/, 'the assistant tolerates minor local ASR errors without inventing facts');
  assert.ok(!system.includes('private-host'), 'hostnames never enter the assistant context');
  assert.ok(!system.includes('10.77.88.99'), 'IP addresses never enter the assistant context');
  assert.ok(!system.includes('private-adapter'), 'adapter names never enter the assistant context');
  assert.ok(!system.includes('private-account'), 'account names never enter the assistant context');
  assert.ok(!system.includes('private-cpu-model'), 'hardware identifiers are not sent');
  assert.equal(firstBody.messages.at(-1).content, '电脑现在怎么样？');

  const beforeDone = hud.messages.length;
  fake.emit('speak-end', { ok: true });
  const spoken = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done', { since: beforeDone });
  assert.equal(spoken.data.assistantActive, false, 'the entry returns to idle after speech ends');

  const beforeSecond = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeSecond });
  fake.emit('transcript', { text: '那网络呢？', confidence: 0.9 });
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'speaking' && msg.data.userText === '那网络呢？', { since: beforeSecond, timeout: 6000 });
  const secondBody = mock.state.chatBodies.at(-1);
  assert.deepEqual(secondBody.messages.slice(1).map((msg) => msg.role), ['user', 'assistant', 'user']);
  assert.equal(secondBody.messages[1].content, '电脑现在怎么样？');
  assert.equal(secondBody.messages[2].content, answer);
  assert.equal(fake.spoken.length, 2);
  const resetBlocked = await apiCall(bridge, '/api/assistant/reset', { method: 'POST', body: {} });
  assert.equal(resetBlocked.status, 409, 'an active spoken turn cannot be reset underneath itself');
});

test('desktop assistant respects context and speech opt-outs and can reset its session', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t);
  mock.state.chatChunks = ['好的。'];
  const fake = new FakeAssistantVoice();
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    assistant: true,
    assistantVoice: fake,
    getDesktopSnapshot: () => ({ ts: Date.now(), source: 'live', host: { os: 'Windows 11' }, metrics: { cpuLoad: 99 }, network: {} }),
  });
  await bridge.initialRefresh;
  let res = await apiCall(bridge, '/api/assistant/settings', { method: 'POST', body: { desktopContext: false, speech: false } });
  assert.equal(res.status, 200);
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.assistantAvailable === true);
  const start = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: start });
  fake.emit('transcript', { text: '介绍一下你自己', confidence: 0.9 });
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done' && msg.data.userText === '介绍一下你自己', { since: start, timeout: 6000 });
  const system = mock.state.chatBodies.at(-1).messages[0].content;
  assert.doesNotMatch(system, /READ-ONLY LOCAL DESKTOP CONTEXT/);
  assert.match(system, /本轮没有提供桌面上下文/);
  assert.equal(fake.spoken.length, 0, 'speech opt-out is respected');
  res = await apiCall(bridge, '/api/assistant');
  assert.equal(res.data.assistant.historyMessages, 2);
  res = await apiCall(bridge, '/api/assistant/reset', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.historyMessages, 0);
});

test('a second desktop hotkey cancels an in-flight assistant turn and returns the HUD to idle', { timeout: 15000 }, async (t) => {
  const mock = await createMockAi(t);
  mock.state.chatChunks = ['正在', '处理'];
  mock.state.chatDelayMs = 500;
  const fake = new FakeAssistantVoice();
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    assistant: true,
    assistantVoice: fake,
  });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.assistantAvailable === true);
  const start = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: start });
  fake.emit('transcript', { text: '帮我想一个很长的计划', confidence: 0.9 });
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'answering', { since: start, timeout: 6000 });

  const beforeCancel = hud.messages.length;
  fake.emit('hotkey');
  const idle = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle', { since: beforeCancel, timeout: 6000 });
  assert.equal(idle.data.assistantActive, false);
  assert.equal(idle.data.error, '', 'canceling must not be reported as a voice error');
  assert.equal(fake.spoken.length, 0, 'a canceled reply is never spoken');
  const snapshot = await apiCall(bridge, '/api/assistant');
  assert.equal(snapshot.data.assistant.busy, false);
});

test('desktop assistant can use an explicit cloud transcription provider and deletes the temporary audio', { timeout: 20000 }, async (t) => {
  const mock = await createMockAi(t);
  mock.state.chatChunks = ['云端转写收到了。'];
  mock.state.transcriptionText = '帮我看看现在的电脑状态';
  const fake = new FakeAssistantVoice();
  const { bridge, dataDir } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    assistant: true,
    assistantVoice: fake,
    getDesktopSnapshot: () => ({ ts: Date.now(), source: 'live', host: {}, metrics: { cpuLoad: 22 }, network: {} }),
  });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.assistantAvailable === true);

  // A cloud provider without credentials is rejected before the microphone is touched.
  let res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: { speech: false, sttEngine: 'cloud', sttProvider: 'groq', sttModel: 'whisper-large-v3-turbo', sttLanguage: 'zh' },
  });
  assert.equal(res.status, 200);
  const beforeUnready = hud.messages.length;
  const listenCallsBefore = fake.calls.filter((call) => call === 'listen').length;
  fake.emit('hotkey');
  const unready = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'error', { since: beforeUnready, timeout: 4000 });
  assert.match(unready.data.error, /Groq.*尚未配置可用的 API Key/);
  assert.equal(fake.calls.filter((call) => call === 'listen').length, listenCallsBefore, 'preflight failure never opens the microphone');

  res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: { speech: false, sttEngine: 'cloud', sttProvider: 'openai', sttModel: 'whisper-test', sttLanguage: 'zh' },
  });
  assert.equal(res.status, 200);
  const wav = silentWav();
  const beforeListen = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeListen });
  assert.equal(fake.listenOptions.engine, 'cloud');
  const wavPath = fake.listenOptions.outputFile;
  t.after(async () => { await rm(wavPath, { force: true }).catch(() => {}); });
  assert.match(wavPath, /clt-assistant-[0-9a-f-]{36}\.wav$/i, 'Bridge generated the recording path in the OS temp directory');
  await writeFile(wavPath, wav);
  // A buggy/compromised helper must not be able to choose another local file
  // for upload or deletion. Bridge keeps using the path it generated itself.
  const decoyPath = join(dataDir, 'helper-reported-decoy.wav');
  await writeFile(decoyPath, wav);
  const beforeChat = mock.state.chatBodies.length;
  fake.emit('recorded', { path: decoyPath, durationMs: 1200, rate: 16000, bytes: wav.length });
  await hud.waitFor(
    (msg) => msg.type === 'state' && msg.data.phase === 'done' && msg.data.userText === mock.state.transcriptionText,
    { since: beforeListen, timeout: 6000 },
  );
  assert.equal(mock.state.chatBodies.length, beforeChat + 1);
  assert.equal(mock.state.chatBodies.at(-1).messages.at(-1).content, mock.state.transcriptionText);
  assert.ok(!JSON.stringify(mock.state.chatBodies.at(-1)).includes('RIFF'), 'audio bytes never enter the chat request');
  assert.equal(mock.state.transcriptions.length, 1);
  const upload = mock.state.transcriptions[0];
  assert.equal(upload.headers.authorization, `Bearer ${KEY}`);
  assert.match(String(upload.headers['content-type'] || ''), /^multipart\/form-data; boundary=/);
  assert.ok(upload.raw.includes(Buffer.from('RIFF')));
  assert.ok(upload.raw.includes(Buffer.from('speech.wav')));
  assert.ok(upload.raw.includes(Buffer.from('whisper-test')));
  assert.ok(upload.raw.includes(Buffer.from('name="language"')) && upload.raw.includes(Buffer.from('\r\n\r\nzh\r\n')));
  const deadline = Date.now() + 2000;
  while (existsSync(wavPath) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(existsSync(wavPath), false, 'the Bridge-owned temporary WAV is deleted after transcription');
  assert.equal(existsSync(decoyPath), true, 'a helper-supplied path is never uploaded or deleted');

  // A second hotkey during the upload aborts it, removes the temporary audio
  // and never sends the transcript to the chat model.
  mock.state.transcriptionDelayMs = 500;
  mock.state.transcriptionText = '这次不应进入模型';
  const chatCount = mock.state.chatBodies.length;
  const transcriptionCount = mock.state.transcriptions.length;
  const beforeCancelListen = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeCancelListen });
  const canceledWav = fake.listenOptions.outputFile;
  t.after(async () => { await rm(canceledWav, { force: true }).catch(() => {}); });
  await writeFile(canceledWav, wav);
  fake.emit('recorded', { path: canceledWav, durationMs: 1200, rate: 16000, bytes: wav.length });
  const uploadDeadline = Date.now() + 2000;
  while (mock.state.transcriptions.length === transcriptionCount && Date.now() < uploadDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(mock.state.transcriptions.length, transcriptionCount + 1, 'the upload started before it was canceled');
  const beforeCancel = hud.messages.length;
  fake.emit('hotkey');
  const canceled = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'idle', { since: beforeCancel, timeout: 4000 });
  assert.equal(canceled.data.assistantActive, false);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(mock.state.chatBodies.length, chatCount, 'a canceled transcription never reaches the model');
  assert.equal(existsSync(canceledWav), false, 'a canceled upload also removes its temporary WAV');
});

test('desktop assistant uses DeepSeek ASR with the active provider without a separate model or key', { timeout: 20000 }, async (t) => {
  const mock = await createMockAi(t);
  mock.state.chatChunks = ['听到了。'];
  mock.state.transcriptionText = '你好，你叫什么名字？';
  const fake = new FakeAssistantVoice();
  const { bridge } = await launchBridge(t, {
    env: { DEEPSEEK_API_KEY: KEY, DEEPSEEK_BASE_URL: `${mock.base}/v1` },
    assistant: true,
    assistantVoice: fake,
  });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.assistantAvailable === true);

  let res = await apiCall(bridge, '/api/assistant');
  assert.equal(res.data.assistant.sttEngine, 'local', 'DeepSeek ASR remains opt-in; local recognition stays the default');
  const providers = await apiCall(bridge, '/api/providers');
  assert.equal(providers.data.activeProvider, 'deepseek');
  assert.equal(providers.data.providers.find((provider) => provider.id === 'deepseek')?.sttKind, 'deepseek');

  res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: { speech: false, sttEngine: 'cloud' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.sttProvider, '', 'an empty sttProvider follows the active provider');
  assert.equal(res.data.assistant.sttReady, true, 'DeepSeek is ready without entering a separate transcription model');
  assert.equal(res.data.assistant.sttModel, 'whisper-1', 'the legacy OpenAI model value is retained but ignored for DeepSeek');

  const wav = silentWav();
  const beforeListen = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeListen });
  assert.equal(fake.listenOptions.engine, 'cloud');
  const wavPath = fake.listenOptions.outputFile;
  t.after(async () => { await rm(wavPath, { force: true }).catch(() => {}); });
  await writeFile(wavPath, wav);
  const beforeUpload = mock.state.transcriptions.length;
  const beforeChat = mock.state.chatBodies.length;
  fake.emit('recorded', { path: wavPath, durationMs: 1200, rate: 16000, bytes: wav.length });
  await hud.waitFor(
    (msg) => msg.type === 'state' && msg.data.phase === 'done' && msg.data.userText === mock.state.transcriptionText,
    { since: beforeListen, timeout: 6000 },
  );
  assert.equal(mock.state.transcriptions.length, beforeUpload + 1);
  const upload = mock.state.transcriptions.at(-1);
  assert.equal(upload.pathname, '/v1/tools/asr', 'DeepSeek uses its official standalone ASR endpoint');
  assert.equal(upload.headers.authorization, `Bearer ${KEY}`);
  assert.match(String(upload.headers['content-type'] || ''), /^multipart\/form-data; boundary=/);
  assert.ok(upload.raw.includes(Buffer.from('RIFF')));
  assert.ok(upload.raw.includes(Buffer.from('name="file"')) && upload.raw.includes(Buffer.from('speech.wav')));
  assert.ok(!upload.raw.includes(Buffer.from('name="model"')), 'DeepSeek ASR has no model field');
  assert.ok(!upload.raw.includes(Buffer.from('name="language"')), 'DeepSeek ASR detects the language itself');
  assert.equal(mock.state.chatBodies.length, beforeChat + 1);
  assert.equal(mock.state.chatBodies.at(-1).messages.at(-1).content, mock.state.transcriptionText);
  const deadline = Date.now() + 2000;
  while (existsSync(wavPath) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(existsSync(wavPath), false, 'the temporary WAV is deleted after DeepSeek transcription');
});

test('desktop voice diagnostics expose neural TTS availability and can audition without a chat turn', { timeout: 15000 }, async (t) => {
  const fake = new FakeAssistantVoice();
  fake.autoEndSpeech = true;
  const mock = await createMockAi(t);
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, OLLAMA_BASE_URL: 'http://127.0.0.1:1' },
    assistant: true,
    assistantVoice: fake,
  });
  await bridge.initialRefresh;

  let res = await apiCall(bridge, '/api/assistant');
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.edgeTtsAvailable, true, 'the msedge-tts runtime dependency is detectable');
  assert.equal(res.data.assistant.sttReady, true);
  assert.equal(res.data.assistant.sttMessage, '');
  assert.equal(res.data.assistant.testingSpeech, false);

  res = await apiCall(bridge, '/api/assistant/test-speech', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.deepEqual(fake.spoken, [ASSISTANT_VOICE_TEST_TEXT], 'audition uses a fixed local sample, not a chat request');
  assert.deepEqual(fake.speakOptions, {
    voice: 'edge:zh-CN-XiaoxiaoNeural',
    persona: 'warm',
    bypassCooldown: true,
  }, 'audition retries neural synthesis even while automatic replies are cooling down');
  assert.equal(res.data.assistant.historyMessages, 0, 'audition never creates dialogue history');
  assert.equal(res.data.assistant.testingSpeech, false);
  assert.equal(res.data.assistant.lastSpeech.engine, 'edge');
  assert.equal(res.data.assistant.lastSpeech.fallback, false);
  assert.equal(res.data.assistant.lastSpeech.ok, true);
  assert.equal(bridge.state.phase, 'idle', 'audition does not change the HUD phase');

  fake.autoSpeechOk = false;
  res = await apiCall(bridge, '/api/assistant/test-speech', { method: 'POST', body: {} });
  assert.equal(res.status, 502);
  assert.match(res.data.error, /试听失败/);
  res = await apiCall(bridge, '/api/assistant');
  assert.equal(res.data.assistant.testingSpeech, false);
  assert.equal(res.data.assistant.lastSpeech.ok, false);
  assert.equal(res.data.assistant.busy, false);

  res = await apiCall(bridge, '/api/assistant/test-speech', { method: 'GET' });
  assert.equal(res.status, 405);
  assert.match(res.response.headers.get('allow') || '', /POST/);
});

test('a desktop voice turn freezes voice, persona and the resolved STT provider at trigger time', { timeout: 20000 }, async (t) => {
  const GROQ_KEY = 'sk-groq-snapshot-secret-key-012345';
  const mock = await createMockAi(t);
  mock.state.chatChunks = ['当前回合完成。'];
  mock.state.transcriptionText = '快照转写测试';
  const fake = new FakeAssistantVoice();
  const { bridge } = await launchBridge(t, {
    env: {
      OPENAI_API_KEY: KEY,
      OPENAI_BASE_URL: `${mock.base}/v1`,
      GROQ_API_KEY: GROQ_KEY,
      GROQ_BASE_URL: `${mock.base}/v1`,
      OLLAMA_BASE_URL: 'http://127.0.0.1:1',
    },
    assistant: true,
    assistantVoice: fake,
  });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.assistantAvailable === true);

  let res = await apiCall(bridge, '/api/active', { method: 'POST', body: { provider: 'openai', model: 'gpt-latest' } });
  assert.equal(res.status, 200);
  res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: {
      speech: true,
      voice: 'edge:zh-CN-XiaoyiNeural',
      persona: 'cheerful',
      sttEngine: 'cloud',
      sttProvider: '',
      sttModel: 'whisper-snapshot',
      sttLanguage: 'zh',
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.assistant.sttProvider, '', 'cloud STT follows the active provider by default');

  const before = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: before });
  assert.equal(fake.listenOptions.engine, 'cloud');
  const audioPath = fake.listenOptions.outputFile;
  t.after(async () => { await rm(audioPath, { force: true }).catch(() => {}); });
  const wav = silentWav();
  await writeFile(audioPath, wav);

  // Change every voice-related setting and the active chat vendor while the
  // recording/upload turn is in flight. The current turn must stay frozen.
  res = await apiCall(bridge, '/api/active', { method: 'POST', body: { provider: 'groq', model: 'gpt-latest' } });
  assert.equal(res.status, 200);
  res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: { voice: 'edge:zh-CN-YunxiNeural', persona: 'calm' },
  });
  assert.equal(res.status, 200);
  assert.equal(bridge.config.assistant.voice, 'edge:zh-CN-YunxiNeural');

  fake.emit('recorded', { path: audioPath, durationMs: 1200, rate: 16000, bytes: wav.length });
  await hud.waitFor(
    (msg) => msg.type === 'state' && msg.data.phase === 'speaking' && msg.data.userText === mock.state.transcriptionText,
    { since: before, timeout: 6000 },
  );
  assert.equal(mock.state.transcriptions.length, 1);
  assert.equal(
    mock.state.transcriptions[0].headers.authorization,
    `Bearer ${KEY}`,
    'the resolved transcription provider is frozen even though sttProvider uses the active provider',
  );
  assert.notEqual(mock.state.transcriptions[0].headers.authorization, `Bearer ${GROQ_KEY}`);
  assert.ok(!mock.state.transcriptions[0].raw.includes(Buffer.from(GROQ_KEY)));

  const firstBody = mock.state.chatBodies.at(-1);
  assert.equal(mock.state.lastChatAuth, `Bearer ${GROQ_KEY}`, 'text chat still uses the model active when the chat request starts');
  assert.match(firstBody.messages[0].content, /明快、活泼、有朝气/, 'the trigger-time persona stays in the system prompt');
  assert.doesNotMatch(firstBody.messages[0].content, /平静、沉稳、从容/, 'a later persona change does not rewrite the current turn');
  assert.deepEqual(fake.speakOptions, {
    voice: 'edge:zh-CN-XiaoyiNeural',
    persona: 'cheerful',
  }, 'speech uses the trigger-time voice and persona');

  const beforeDone = hud.messages.length;
  fake.emit('speak-end', { ok: true, engine: 'edge', fallback: false });
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'done', { since: beforeDone });

  // The next turn picks up the newly selected settings.
  res = await apiCall(bridge, '/api/assistant/settings', { method: 'POST', body: { sttEngine: 'local' } });
  assert.equal(res.status, 200);
  const beforeSecond = hud.messages.length;
  fake.emit('hotkey');
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since: beforeSecond });
  fake.emit('transcript', { text: '第二回合', confidence: 0.9 });
  await hud.waitFor(
    (msg) => msg.type === 'state' && msg.data.phase === 'speaking' && msg.data.userText === '第二回合',
    { since: beforeSecond, timeout: 6000 },
  );
  assert.deepEqual(fake.speakOptions, {
    voice: 'edge:zh-CN-YunxiNeural',
    persona: 'calm',
  }, 'changed voice/persona apply to the next completed turn');
  assert.match(mock.state.chatBodies.at(-1).messages[0].content, /平静、沉稳、从容/);
});

test('cloud transcription rejects invalid or oversized recordings and explains unsupported endpoints', { timeout: 20000 }, async (t) => {
  const mock = await createMockAi(t);
  mock.state.chatChunks = ['不应在失败或无效文件时调用模型。'];
  const fake = new FakeAssistantVoice();
  const { bridge } = await launchBridge(t, {
    env: { OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${mock.base}/v1`, GROQ_BASE_URL: 'http://127.0.0.1:1' },
    assistant: true,
    assistantVoice: fake,
  });
  await bridge.initialRefresh;
  const hud = openHudSocket(t, bridge);
  await hud.opened;
  await hud.waitFor((msg) => msg.type === 'state' && msg.data.assistantAvailable === true);

  let res = await apiCall(bridge, '/api/assistant/settings', {
    method: 'POST',
    body: { speech: false, sttEngine: 'cloud', sttProvider: 'openai', sttModel: 'whisper-test', sttLanguage: 'zh' },
  });
  assert.equal(res.status, 200);

  async function startCloudRecording() {
    const since = hud.messages.length;
    fake.emit('hotkey');
    await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'listening', { since });
    const file = fake.listenOptions.outputFile;
    t.after(async () => { await rm(file, { force: true }).catch(() => {}); });
    return { since, file };
  }
  async function waitForAudioCleanup(file) {
    const deadline = Date.now() + 2000;
    while (existsSync(file) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(existsSync(file), false, 'the temporary recording is removed after the failure');
  }

  let recording = await startCloudRecording();
  await writeFile(recording.file, 'this is not a RIFF/WAVE file');
  fake.emit('recorded', { path: recording.file, durationMs: 500, rate: 16000, bytes: 28 });
  let failed = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'error', { since: recording.since });
  assert.match(failed.data.error, /不是有效的 WAV/);
  assert.equal(mock.state.transcriptions.length, 0, 'an invalid WAV is rejected before any upload');
  await waitForAudioCleanup(recording.file);

  recording = await startCloudRecording();
  await writeFile(recording.file, Buffer.alloc(4 * 1024 * 1024 + 1, 1));
  fake.emit('recorded', { path: recording.file, durationMs: 140000, rate: 16000, bytes: 4 * 1024 * 1024 + 1 });
  failed = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'error', { since: recording.since });
  assert.match(failed.data.error, /录音过长/);
  assert.equal(mock.state.transcriptions.length, 0, 'an oversized recording is rejected before any upload');
  await waitForAudioCleanup(recording.file);

  mock.state.transcriptionStatus = 404;
  recording = await startCloudRecording();
  const wav = silentWav();
  await writeFile(recording.file, wav);
  fake.emit('recorded', { path: recording.file, durationMs: 1200, rate: 16000, bytes: wav.length });
  failed = await hud.waitFor((msg) => msg.type === 'state' && msg.data.phase === 'error', { since: recording.since });
  assert.match(failed.data.error, /HTTP 404/);
  assert.match(failed.data.error, /\/audio\/transcriptions/);
  assert.match(failed.data.error, /不支持|端点或模型不存在/);
  assert.equal(mock.state.transcriptions.length, 1);
  assert.equal(mock.state.chatBodies.length, 0, 'a failed transcription never calls the text model');
  await waitForAudioCleanup(recording.file);
});

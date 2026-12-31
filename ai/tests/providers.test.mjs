import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import {
  PROVIDER_DEFS,
  classifyModel,
  getProviderDef,
  listProviderModels,
  sortAndNormalizeModels,
  streamChat,
} from '../providers.mjs';

async function mockServer(t, handler) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      Promise.resolve(handler(req, res, Buffer.concat(chunks).toString('utf8'))).catch((err) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err.message } }));
      });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${port}`;
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of chunks) res.write(chunk);
  res.end();
}

async function collect(iterable) {
  let out = '';
  for await (const chunk of iterable) out += chunk;
  return out;
}

test('provider registry covers major vendors with unique ids and valid defaults', () => {
  assert.ok(PROVIDER_DEFS.length >= 24);
  assert.equal(new Set(PROVIDER_DEFS.map((p) => p.id)).size, PROVIDER_DEFS.length);
  const protocols = new Set(['openai', 'anthropic', 'gemini', 'ollama']);
  const kinds = new Set(['openai', 'anthropic', 'gemini', 'dashscope', 'ollama']);
  for (const p of PROVIDER_DEFS) {
    assert.ok(p.id && p.name && p.region);
    if (p.id !== 'custom') assert.match(p.docsUrl, /^https:\/\//);
    assert.ok(protocols.has(p.protocol), `${p.id} protocol`);
    assert.ok(kinds.has(p.modelListKind), `${p.id} modelListKind`);
    assert.ok(Array.isArray(p.envKeys) && Array.isArray(p.envBase));
    assert.equal(typeof p.editableBaseUrl, 'boolean');
    if (p.protocol !== 'gemini') assert.ok(p.chatPath);
    assert.ok(p.modelsPath);
    if (!['ollama', 'custom'].includes(p.id)) assert.match(p.baseUrl, /^https:\/\//);
  }
  const ids = PROVIDER_DEFS.map((p) => p.id);
  for (const id of [
    'openai', 'anthropic', 'google', 'xai', 'cohere', 'cerebras', 'nvidia', 'deepseek', 'mistral',
    'groq', 'openrouter', 'together', 'siliconflow', 'siliconflow-cn', 'zhipu', 'zhipu-global',
    'minimax', 'minimax-cn', 'moonshot', 'moonshot-cn', 'dashscope-cn', 'dashscope-intl', 'ollama', 'custom',
  ]) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(getProviderDef('openai').protocol, 'openai');
  assert.equal(getProviderDef('anthropic').protocol, 'anthropic');
  assert.equal(getProviderDef('google').protocol, 'gemini');
  assert.equal(getProviderDef('nope'), null);
});

test('model classification and newest-first normalization are deterministic', () => {
  assert.equal(classifyModel('text-embedding-3-large'), 'embedding');
  assert.equal(classifyModel('whisper-1'), 'audio');
  assert.equal(classifyModel('gpt-image-1'), 'image');
  assert.equal(classifyModel('gpt-4o-mini'), 'chat');
  const rows = sortAndNormalizeModels([
    { id: 'old', created: 1700000000, context_length: 8000 },
    { id: 'new', created: 1700000300, context_length: 128000 },
    'no-date',
    { id: 'new', created: 1799999999, name: 'duplicate ignored' },
  ]);
  assert.deepEqual(rows.map((r) => r.id), ['new', 'old', 'no-date']);
  assert.equal(rows[0].contextLength, 128000);
  assert.equal(rows[0].name, 'new');
  assert.equal(rows[1].created, 1700000000000);
  assert.equal(rows[2].created, null);
});

test('OpenAI-compatible models endpoint: auth, metadata and ordering', async (t) => {
  const seen = {};
  const base = await mockServer(t, (req, res) => {
    seen.url = req.url;
    seen.auth = req.headers.authorization;
    json(res, 200, {
      object: 'list',
      data: [
        { id: 'gpt-old', object: 'model', created: 1000 },
        { id: 'text-embedding-3-large', object: 'model', created: 5000 },
        { id: 'gpt-new', object: 'model', created: 3000, context_length: 400000 },
      ],
    });
  });
  const models = await listProviderModels(getProviderDef('openai'), { key: 'sk-test-key', baseUrl: `${base}/v1` });
  assert.equal(seen.url, '/v1/models');
  assert.equal(seen.auth, 'Bearer sk-test-key');
  assert.deepEqual(models.map((m) => m.id), ['text-embedding-3-large', 'gpt-new', 'gpt-old']);
  assert.equal(models[0].kind, 'embedding');
  assert.equal(models[1].kind, 'chat');
  assert.equal(models[1].contextLength, 400000);
});

test('Anthropic model listing paginates with after_id and required headers', async (t) => {
  const requests = [];
  const base = await mockServer(t, (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    requests.push({ url: u, headers: req.headers });
    if (!u.searchParams.get('after_id')) {
      json(res, 200, {
        data: [
          { id: 'claude-new', display_name: 'Claude New', created_at: '2026-01-02T00:00:00Z' },
          { id: 'claude-mid', display_name: 'Claude Mid', created_at: '2025-09-01T00:00:00Z' },
        ],
        has_more: true,
        last_id: 'claude-mid',
      });
    } else {
      json(res, 200, {
        data: [{ id: 'claude-old', display_name: 'Claude Old', created_at: '2025-01-01T00:00:00Z' }],
        has_more: false,
        last_id: 'claude-old',
      });
    }
  });
  const models = await listProviderModels(getProviderDef('anthropic'), { key: 'anthropic-test-key', baseUrl: `${base}/v1` });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers['x-api-key'], 'anthropic-test-key');
  assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(requests[0].url.searchParams.get('limit'), '1000');
  assert.equal(requests[0].url.searchParams.get('after_id'), null);
  assert.equal(requests[1].url.searchParams.get('after_id'), 'claude-mid');
  assert.deepEqual(models.map((m) => m.id), ['claude-new', 'claude-mid', 'claude-old']);
  assert.equal(models[0].name, 'Claude New');
});

test('Gemini model listing filters by generateContent and supports pageToken', async (t) => {
  const requests = [];
  const base = await mockServer(t, (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    requests.push(u);
    assert.equal(req.headers['x-goog-api-key'], 'gemini-test-key');
    if (!u.searchParams.get('pageToken')) {
      json(res, 200, {
        models: [
          { name: 'models/gemini-chat', displayName: 'Gemini Chat', supportedGenerationMethods: ['generateContent', 'countTokens'], inputTokenLimit: 1048576 },
          { name: 'models/gemini-embed', displayName: 'Gemini Embed', supportedGenerationMethods: ['embedContent'] },
        ],
        nextPageToken: 'next-page',
      });
    } else {
      json(res, 200, {
        models: [
          { name: 'models/gemini-image', displayName: 'Gemini Image', supportedGenerationMethods: ['predict'] },
          { name: 'models/gemini-live', displayName: 'Gemini Live', supportedGenerationMethods: ['generateContent'] },
        ],
      });
    }
  });
  const models = await listProviderModels(getProviderDef('google'), { key: 'gemini-test-key', baseUrl: `${base}/v1beta` });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].pathname, '/v1beta/models');
  assert.equal(requests[0].searchParams.get('pageSize'), '1000');
  assert.deepEqual(models.map((m) => m.id), ['gemini-chat', 'gemini-live']);
  assert.equal(models[0].contextLength, 1048576);
  assert.equal(models[0].name, 'Gemini Chat');
});

test('DashScope model listing uses the account-level /api/v1/models endpoint', async (t) => {
  let seen;
  const base = await mockServer(t, (req, res) => {
    seen = { url: req.url, auth: req.headers.authorization };
    json(res, 200, {
      output: {
        models: [
          { model: 'qwen-max', name: 'qwen-max', created: 2000, context_length: 131072 },
          { model: 'qwen-old', name: 'qwen-old', created: 1000 },
        ],
      },
    });
  });
  const models = await listProviderModels(getProviderDef('dashscope-cn'), {
    key: 'dashscope-test-key',
    baseUrl: `${base}/compatible-mode/v1`,
  });
  assert.deepEqual(seen, { url: '/api/v1/models', auth: 'Bearer dashscope-test-key' });
  assert.deepEqual(models.map((m) => m.id), ['qwen-max', 'qwen-old']);
  assert.equal(models[0].contextLength, 131072);
});

test('Ollama local listing reads /api/tags without credentials', async (t) => {
  const base = await mockServer(t, (req, res) => {
    assert.equal(req.url, '/api/tags');
    assert.equal(req.headers.authorization, undefined);
    json(res, 200, {
      models: [
        { name: 'llama3.2:latest', model: 'llama3.2:latest', modified_at: '2026-02-01T10:00:00Z', size: 1234 },
        { name: 'qwen2.5:7b', model: 'qwen2.5:7b', modified_at: '2025-12-01T10:00:00Z', size: 4321 },
      ],
    });
  });
  const models = await listProviderModels(getProviderDef('ollama'), { baseUrl: base });
  assert.deepEqual(models.map((m) => m.id), ['llama3.2:latest', 'qwen2.5:7b']);
  assert.equal(models[0].name, 'llama3.2:latest');
  assert.ok(models[0].created > models[1].created);
});

test('OpenAI-compatible streaming parses split SSE frames and sends the system prompt', async (t) => {
  let check;
  const base = await mockServer(t, (req, res, raw) => {
    check = { url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const payload = [
      'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    // Deliberately split a frame across TCP writes.
    res.write(payload[0].slice(0, 14));
    setTimeout(() => {
      res.write(payload[0].slice(14) + payload[1] + payload[2]);
      res.end();
    }, 10);
  });
  const text = await collect(streamChat(getProviderDef('openai'), {
    key: 'sk-stream-key',
    baseUrl: `${base}/v1`,
    model: 'gpt-test',
    messages: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好！' },
      { role: 'user', content: '再说一次' },
    ],
    systemPrompt: 'test system prompt',
  }));
  assert.equal(text, '你好');
  assert.equal(check.url, '/v1/chat/completions');
  assert.equal(check.auth, 'Bearer sk-stream-key');
  assert.equal(check.body.model, 'gpt-test');
  assert.equal(check.body.stream, true);
  assert.deepEqual(check.body.messages[0], { role: 'system', content: 'test system prompt' });
  assert.equal(check.body.messages.at(-1).content, '再说一次');
});

test('Anthropic streaming maps Messages API SSE text deltas', async (t) => {
  let body;
  const base = await mockServer(t, (req, res, raw) => {
    body = JSON.parse(raw);
    assert.equal(req.url, '/v1/messages');
    assert.equal(req.headers['x-api-key'], 'anthropic-stream-key');
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    sse(res, [
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"回答"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]);
  });
  const text = await collect(streamChat(getProviderDef('anthropic'), {
    key: 'anthropic-stream-key',
    baseUrl: `${base}/v1`,
    model: 'claude-test',
    messages: [{ role: 'user', content: 'hello' }],
    systemPrompt: 'be brief',
  }));
  assert.equal(text, 'Claude 回答');
  assert.equal(body.model, 'claude-test');
  assert.equal(body.stream, true);
  assert.equal(body.system, 'be brief');
  assert.equal(body.max_tokens, 2048);
});

test('Gemini streaming uses streamGenerateContent SSE and maps roles', async (t) => {
  let body;
  let seenUrl;
  const base = await mockServer(t, (req, res, raw) => {
    seenUrl = new URL(req.url, 'http://localhost');
    body = JSON.parse(raw);
    assert.equal(req.headers['x-goog-api-key'], 'gemini-stream-key');
    sse(res, [
      'data: {"candidates":[{"content":{"parts":[{"text":"Gemini "}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"回答"}]}}]}\n\n',
    ]);
  });
  const text = await collect(streamChat(getProviderDef('google'), {
    key: 'gemini-stream-key',
    baseUrl: `${base}/v1beta`,
    model: 'gemini-test',
    messages: [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'previous answer' },
      { role: 'user', content: 'second' },
    ],
    systemPrompt: 'be brief',
  }));
  assert.equal(text, 'Gemini 回答');
  assert.equal(seenUrl.pathname, '/v1beta/models/gemini-test:streamGenerateContent');
  assert.equal(seenUrl.searchParams.get('alt'), 'sse');
  assert.deepEqual(body.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.equal(body.systemInstruction.parts[0].text, 'be brief');
});

test('Ollama streaming parses NDJSON and includes the system prompt', async (t) => {
  let body;
  const base = await mockServer(t, (req, res, raw) => {
    body = JSON.parse(raw);
    assert.equal(req.url, '/api/chat');
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write('{"message":{"content":"本地 "},"done":false}\n');
    res.write('{"message":{"content":"Ollama"},"done":false}\n');
    res.end('{"done":true}\n');
  });
  const text = await collect(streamChat(getProviderDef('ollama'), {
    baseUrl: base,
    model: 'llama-test',
    messages: [{ role: 'user', content: 'hi' }],
    systemPrompt: 'local system',
  }));
  assert.equal(text, '本地 Ollama');
  assert.equal(body.stream, true);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[0].content, 'local system');
});

test('credential material is redacted from provider HTTP errors', async (t) => {
  const key = 'sk-super-secret-key-123456789';
  const base = await mockServer(t, (req, res) => {
    json(res, 401, { error: { message: `Incorrect API key provided: ${key}. Bearer abcdefghijklmnop` } });
  });
  await assert.rejects(
    () => listProviderModels(getProviderDef('openai'), { key, baseUrl: `${base}/v1` }),
    (err) => {
      assert.match(err.message, /^401 /);
      assert.ok(!err.message.includes(key), 'the API key must be redacted');
      assert.ok(!err.message.includes('abcdefghijklmnop'), 'bearer material must be redacted');
      assert.match(err.message, /\[redacted\]/);
      return true;
    },
  );
});

test('missing credentials and missing base URL are rejected before any network call', async () => {
  await assert.rejects(
    () => listProviderModels(getProviderDef('openai'), { baseUrl: 'http://127.0.0.1:1/v1' }),
    /API Key/,
  );
  await assert.rejects(
    () => listProviderModels(getProviderDef('custom'), { baseUrl: '' }),
    /Base URL/,
  );
  await assert.rejects(
    async () => collect(streamChat(getProviderDef('custom'), { baseUrl: '', model: 'm', messages: [{ role: 'user', content: 'x' }] })),
    /Base URL/,
  );
});

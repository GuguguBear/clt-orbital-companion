#!/usr/bin/env node
/**
 * CLT // ORBITAL — AI Bridge end-to-end check.
 * Requires built wallpaper/ (npm run build), a local Chromium and Node.js 20+.
 * Uses only loopback mocks: no real vendor API or API key is contacted.
 *
 * Run: npm run test:e2e:ai
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const artifacts = resolve(here, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const nowLog = () => new Date().toISOString().slice(11, 19);
const runtimeUrl = pathToFileURL(join(root, 'wallpaper/index.html')).href;
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
// Optional compatibility mode: run the same console/HUD suite against the
// native Rust backend instead of Node. The caller passes an absolute binary
// path through CLT_RUST_E2E_BIN; all tests and loopback mocks stay identical.
const rustBackend = process.env.CLT_RUST_E2E_BIN ? resolve(process.env.CLT_RUST_E2E_BIN) : '';
if (rustBackend && !existsSync(rustBackend)) {
  throw new Error(`CLT_RUST_E2E_BIN does not point to a file: ${rustBackend}`);
}
// The desktop voice helper is Windows-only. Other platforms still exercise the
// opt-in (not enabled) state of the console and HUD.
const expectDesktopVoice = process.platform === 'win32';

function findBrowser() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '';
  if (base && existsSync(base)) {
    for (const d of readdirSync(base).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      const exe = join(base, d, 'chrome-win64', 'chrome.exe');
      if (existsSync(exe)) return exe;
    }
  }
  for (const p of ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']) {
    if (existsSync(p)) return p;
  }
  throw new Error('No Chromium found. Set CHROMIUM_PATH to a Chromium/Chrome executable.');
}

function newFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolvePort(p));
    });
  });
}

async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const ok = await check();
      if (ok) return ok;
    } catch (err) { lastError = err; }
    await sleep(70);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

function attachErrors(page, errors, warnings) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
    else if (msg.type() === 'warning') warnings.push(`[console.warn] ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
  page.on('requestfailed', (req) => {
    const failure = req.failure()?.errorText ?? 'failed';
    if (!/ERR_ABORTED/.test(failure)) errors.push(`[requestfailed] ${req.method()} ${req.url()} ${failure}`);
  });
}

const KEY = 'sk-ai-e2e-secret-value-123456789';
const TOKEN = 'ai-e2e-shared-token-0123456789abcdef';
const companionPort = await newFreePort();
let aiPort = await newFreePort();
while (aiPort === companionPort) aiPort = await newFreePort();
// Keep the bridge's throwaway data inside the workspace artifacts directory.
// Some managed Windows sessions deny writes under the user TEMP folder to
// spawned native processes; the real desktop data directory is unaffected.
const dataDir = await mkdtemp(join(artifacts, 'ai-data-'));
const browserPath = findBrowser();
const results = [];

async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`${nowLog()}  PASS  ${name}  (${Date.now() - started}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, error: err });
    console.error(`${nowLog()}  FAIL  ${name}  (${Date.now() - started}ms)\n        ${err?.stack ?? err}`);
  }
}

/* ------------------------------------------------------------------ */
/* Loopback-only OpenAI-compatible mock                                */
/* ------------------------------------------------------------------ */
const mockState = {
  modelVersion: 1,
  models: [
    { id: 'gpt-e2e-new', created: 1767200000000, context_length: 1000000 },
    { id: 'gpt-e2e-old', created: 1767100000000, context_length: 128000 },
    { id: 'text-embedding-e2e', created: 1767300000000 },
  ],
  chatBodies: [],
  modelAuth: [],
  modelCalls: 0,
};
function modelsForVersion() {
  if (mockState.modelVersion === 1) return mockState.models;
  return [...mockState.models, { id: 'gpt-e2e-latest', created: 1767600000000, context_length: 2000000 }];
}
const mock = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && pathname === '/v1/models') {
      mockState.modelCalls += 1;
      mockState.modelAuth.push(req.headers.authorization ?? '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: modelsForVersion() }));
      return;
    }
    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      mockState.chatBodies.push(body);
      const lastUser = body.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
      const syncTest = lastUser.includes('HUD 同步测试');
      const pieces = syncTest
        ? ['HUD ', '同步回答：', '核心正在显示这条内容。']
        : ['控制台 ', '流式回答已就绪。', '<img src=x onerror="window.__aiXss=1">'];
      const firstDelay = syncTest ? 500 : 120;
      const gap = syncTest ? 650 : 200;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const timers = [];
      const send = (index) => {
        if (res.destroyed || res.writableEnded) return;
        if (index >= pieces.length) {
          res.end('data: [DONE]\n\n');
          return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[index] } }] })}\n\n`);
        timers.push(setTimeout(() => send(index + 1), gap));
      };
      timers.push(setTimeout(() => send(0), firstDelay));
      res.on('close', () => { for (const timer of timers) clearTimeout(timer); });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: err.message } }));
  }
});
await new Promise((resolveListen) => mock.listen(0, '127.0.0.1', resolveListen));
const mockBase = `http://127.0.0.1:${mock.address().port}/v1`;

/* ------------------------------------------------------------------ */
/* Companion + AI Bridge + browser                                     */
/* ------------------------------------------------------------------ */
let companion = null;
let companionLogs = '';
let browser = null;
let adminContext = null;
let hudContext = null;
const browserErrors = [];

async function bridgeCall(path, { method = 'GET', body } = {}) {
  const response = await fetch(`http://127.0.0.1:${aiPort}${path}`, {
    method,
    headers: {
      'X-CLT-AI-Token': TOKEN,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* ignore */ }
  return { response, status: response.status, data, text };
}

try {
  const companionArgs = [
    '--port', String(companionPort),
    '--ai-port', String(aiPort),
    '--token', TOKEN,
    '--ai-bridge',
    ...(expectDesktopVoice ? ['--assistant'] : []),
    '--interval', '2000',
    '--dry-run-controls',
    ...(rustBackend ? ['--allow-actions'] : []),
    '--notifications-test',
    '--verbose',
  ];
  companion = rustBackend
    ? spawn(rustBackend, companionArgs, { cwd: root, env: { ...process.env, CLT_AI_DATA_DIR: dataDir, CLT_AI_MODEL_REFRESH_MS: '3600000', CLT_ACTIONS_CONFIG: join(dataDir, 'actions.json'), OPENAI_BASE_URL: mockBase, DEEPSEEK_API_KEY: '', DEEPSEEK_BASE_URL: '', OLLAMA_BASE_URL: 'http://127.0.0.1:1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.execPath, ['companion/server.mjs', ...companionArgs], {
    cwd: root,
    env: {
      ...process.env,
      CLT_AI_DATA_DIR: dataDir,
      CLT_AI_MODEL_REFRESH_MS: '3600000',
      OPENAI_BASE_URL: mockBase,
      DEEPSEEK_API_KEY: '',
      DEEPSEEK_BASE_URL: '',
      OLLAMA_BASE_URL: 'http://127.0.0.1:1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  companion.stdout.on('data', (chunk) => { companionLogs += chunk.toString('utf8'); });
  companion.stderr.on('data', (chunk) => { companionLogs += chunk.toString('utf8'); });
  await waitFor(async () => {
    const res = await bridgeCall('/api/status').catch(() => null);
    return res?.status === 200 && res.data?.server === 'clt-ai-bridge';
  }, 15000, 'AI Bridge loopback startup');
  if (!rustBackend) {
    await waitFor(() => companionLogs.includes('AI HUD WebSocket'), 5000, 'companion AI capability log');
  }
  if (expectDesktopVoice) {
    await waitFor(async () => {
      const res = await bridgeCall('/api/assistant').catch(() => null);
      return res?.status === 200 && res.data?.assistant?.voiceReady === true;
    }, 15000, 'desktop assistant voice helper readiness');
  }

  browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--disable-background-timer-throttling'] });

  let adminPage = null;
  let hudPage = null;

  await step('AI console: local token gate, provider credentials, live model refresh, streaming chat and safe rendering', async () => {
    adminContext = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, locale: 'zh-CN' });
    adminPage = await adminContext.newPage();
    const errors = [];
    const warnings = [];
    attachErrors(adminPage, errors, warnings);

    await adminPage.goto(`http://127.0.0.1:${aiPort}/`);
    await adminPage.locator('#gate').waitFor({ state: 'visible' });
    const loadedFonts = await adminPage.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => face.status === 'loaded')
        .map((face) => face.family.replace(/^["']|["']$/g, ''));
    });
    for (const family of ['Rajdhani', 'Orbitron', 'JetBrains Mono']) {
      assert.ok(loadedFonts.includes(family), `AI console loads the local ${family} webfont`);
    }
    await adminPage.screenshot({ path: join(artifacts, 'ai-06-console-gate.png') });
    const gateSupport = await adminPage.locator('#gate .support-actions a').evaluateAll((links) => links.map((link) => ({
      href: link.getAttribute('href'),
      target: link.getAttribute('target'),
      rel: link.getAttribute('rel'),
    })));
    assert.deepEqual(
      gateSupport.map((link) => link.href),
      ['https://buymeacoffee.com/gugugubear', 'https://ko-fi.com/gugugubear'],
      'AI gate exposes both optional support links',
    );
    for (const link of gateSupport) {
      assert.equal(link.target, '_blank');
      assert.match(link.rel ?? '', /noopener/);
    }
    await adminPage.locator('#tokenInput').fill('wrong-local-token');
    await adminPage.locator('#unlockButton').click();
    await adminPage.locator('#gateError').waitFor({ state: 'visible', timeout: 4000 });
    assert.match(await adminPage.locator('#gateError').innerText(), /令牌无效/);
    assert.equal(await adminPage.locator('#console').isVisible(), false, 'a wrong token never reveals the console');
    // Chromium logs the deliberately rejected 401 request as a resource error.
    assert.ok(errors.every((entry) => /401 \(Unauthorized\)/.test(entry)), `unexpected errors before unlock: ${errors.join('\n')}`);
    errors.length = 0;

    await adminPage.locator('#tokenInput').fill(TOKEN);
    await adminPage.locator('#unlockButton').click();
    await adminPage.locator('#console').waitFor({ state: 'visible', timeout: 5000 });
    const consoleWidth = await adminPage.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    assert.ok(consoleWidth.document <= consoleWidth.viewport, 'the 1440px console never overflows horizontally');
    assert.equal(await adminPage.locator('.brand-version').innerText(), `v${appVersion}`, 'AI console shows the shared app version');
    await adminPage.locator('.assistant-bar').waitFor({ state: 'visible' });
    assert.equal(
      await adminPage.locator('#assistantVoiceState').innerText(),
      expectDesktopVoice ? '语音待命' : '未启用',
      'the console reports the actual desktop voice state',
    );
    assert.match(
      await adminPage.locator('#assistantHint').innerText(),
      expectDesktopVoice ? /Ctrl\+Alt\+Space/ : /03 完整功能启动器/,
      'the console explains how to invoke the desktop assistant',
    );
    assert.equal(await adminPage.locator('#assistantSpeechToggle').isChecked(), true, 'spoken replies default on');
    assert.equal(await adminPage.locator('#assistantContextToggle').isChecked(), false, 'read-only desktop context defaults off');
    assert.equal(await adminPage.locator('#assistantResetButton').isDisabled(), true, 'there is no voice session to clear yet');
    assert.equal(await adminPage.locator('#assistantVoiceSelect').inputValue(), 'edge:zh-CN-XiaoxiaoNeural', 'natural neural Chinese voice is the default');
    assert.equal(await adminPage.locator('#assistantPersonaSelect').inputValue(), 'warm');
    assert.equal(await adminPage.locator('#assistantSttEngineSelect').inputValue(), 'local');
    assert.equal(await adminPage.locator('#assistantSttModelInput').inputValue(), 'whisper-1');
    assert.equal(await adminPage.locator('#assistantSttProviderSelect').inputValue(), '');
    assert.equal(await adminPage.locator('#assistantSettingsPanel').isVisible(), false, 'voice settings stay collapsed until requested');
    assert.equal(await adminPage.locator('#assistantVoiceTestButton').isEnabled(), true, 'the voice audition button is available once the helper is ready');
    assert.equal(await adminPage.locator('#assistantSpeechStatus').innerText(), '尚未朗读');
    if (expectDesktopVoice) {
      const assistantNow = await bridgeCall('/api/assistant');
      assert.equal(assistantNow.data.assistant.edgeTtsAvailable, true, 'the neural TTS dependency probe is reported to the console');
      assert.equal(assistantNow.data.assistant.sttReady, true, 'local STT is ready by default');
    }
    await adminPage.locator('#assistantSettingsToggle').click();
    await adminPage.locator('#assistantSettingsPanel').waitFor({ state: 'visible' });
    assert.equal(await adminPage.locator('.assistant-cloud-field').first().isVisible(), false, 'cloud transcription fields are hidden in local mode');
    await adminPage.locator('#assistantSettingsToggle').click();
    await adminPage.locator('#assistantSettingsPanel').waitFor({ state: 'hidden' });

    // Exercise the authenticated console wiring for both opt-in toggles. These
    // settings only affect the desktop voice session, not this browser chat.
    await adminPage.locator('#assistantContextToggle').check();
    await waitFor(async () => {
      const res = await bridgeCall('/api/assistant');
      return res.status === 200 && res.data?.assistant?.desktopContext === true;
    }, 4000, 'desktop context opt-in persisted');
    await waitFor(async () => adminPage.locator('#assistantContextToggle').isEnabled(), 4000, 'context toggle re-enabled');
    await adminPage.locator('#assistantContextToggle').uncheck();
    await waitFor(async () => {
      const res = await bridgeCall('/api/assistant');
      return res.status === 200 && res.data?.assistant?.desktopContext === false;
    }, 4000, 'desktop context opt-out persisted');
    await waitFor(async () => adminPage.locator('#assistantSpeechToggle').isEnabled(), 4000, 'speech toggle enabled');
    await adminPage.locator('#assistantSpeechToggle').uncheck();
    await waitFor(async () => {
      const res = await bridgeCall('/api/assistant');
      return res.status === 200 && res.data?.assistant?.speech === false;
    }, 4000, 'speech opt-out persisted');
    await waitFor(async () => adminPage.locator('#assistantSpeechToggle').isEnabled(), 4000, 'speech toggle re-enabled');
    await adminPage.locator('#assistantSpeechToggle').check();
    await waitFor(async () => {
      const res = await bridgeCall('/api/assistant');
      return res.status === 200 && res.data?.assistant?.speech === true;
    }, 4000, 'speech opt-in persisted');
    assert.deepEqual(
      await adminPage.locator('.support-mini a').evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
      ['https://buymeacoffee.com/gugugubear', 'https://ko-fi.com/gugugubear'],
      'AI sidebar exposes both optional support links after unlock',
    );
    assert.equal(new URL(adminPage.url()).searchParams.has('token'), false, 'token is not kept in the URL');
    assert.equal(await adminPage.evaluate((token) => sessionStorage.getItem('clt.ai.token') === token, TOKEN), true);
    const shellHtml = await adminPage.content();
    assert.ok(!shellHtml.includes(TOKEN), 'HTML never contains the local shared token');
    assert.ok(!shellHtml.includes(KEY), 'HTML never contains the provider key');
    await adminPage.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 7000 });
    await adminPage.screenshot({ path: join(artifacts, 'ai-07-console-empty.png') });

    if (rustBackend) {
      // v3.0.0 native action center: dry-run mode must never touch the real
      // system, and every action result must be visible in the audit panel.
      await adminPage.locator('#actionsToggle').click();
      await adminPage.locator('#actionsOverlay').waitFor({ state: 'visible' });
      await waitFor(async () => await adminPage.locator('#actionsBody').isVisible(), 5000, 'Rust action center body visible');
      await waitFor(async () => await adminPage.locator('#actionsMute').isEnabled(), 5000, 'Rust action controls enabled');
      assert.equal(await adminPage.locator('#actionsDryRun').isVisible(), true, 'action center labels the test dry-run mode');
      assert.match(await adminPage.locator('#actionsConfigPath').innerText(), /actions\.json$/);
      assert.match(await adminPage.locator('#actionsApps').innerText(), /记事本/, 'default allowlisted app is listed');
      assert.match(await adminPage.locator('#actionsRules').innerText(), /CPU 持续高于 85%/, 'disabled example rule is listed');
      assert.match(await adminPage.locator('#actionsCommands').innerText(), /把音量调到 35/);
      await adminPage.locator('#actionsMute').click();
      await waitFor(async () => {
        const audit = await adminPage.locator('#actionsAudit').innerText();
        return audit.includes('静音') && audit.includes('演练');
      }, 8000, 'dry-run action appears in the audit panel');
      assert.match(await adminPage.locator('#actionsNotice').innerText(), /演练模式/);
      const actionState = await bridgeCall('/api/actions');
      assert.equal(actionState.status, 200);
      assert.equal(actionState.data.dryRun, true);
      assert.equal(actionState.data.nativeConfirmation, false);
      assert.ok(actionState.data.audit.some((entry) => entry.kind === 'setMute'
        && entry.ok === true && entry.dryRun === true && entry.cancelled === false));
      await adminPage.screenshot({ path: join(artifacts, 'ai-12-actions-console.png') });
      await adminPage.keyboard.press('Escape');
      await adminPage.locator('#actionsOverlay').waitFor({ state: 'hidden' });
    }

    await adminPage.locator('button[data-provider="openai"]').click();
    await adminPage.locator('#keyInput').fill(KEY);
    await adminPage.locator('#saveKeyButton').click();
    await adminPage.locator('button[data-model="gpt-e2e-new"]').waitFor({ timeout: 8000 });
    await waitFor(async () => (await adminPage.locator('#providerError').isVisible()) === false
      && (await adminPage.locator('#keyState').innerText()).includes('本机保存'), 5000, 'OpenAI key save and model refresh');
    assert.match(await adminPage.locator('#keyState').innerText(), /••••••••6789/);
    assert.match(await adminPage.locator('#activeModelLabel').innerText(), /gpt-e2e-new/);
    assert.equal(mockState.modelAuth.at(-1), `Bearer ${KEY}`);
    const pageHtmlWithKey = await adminPage.content();
    assert.ok(!pageHtmlWithKey.includes(KEY), 'the provider key is not rendered back into the page');
    assert.ok(!pageHtmlWithKey.includes(TOKEN), 'the shared token is not rendered into the page');
    assert.match(await adminPage.locator('#baseHint').innerText(), /OPENAI_BASE_URL/);
    assert.match(await adminPage.locator('#modelMeta').innerText(), /3 个模型/);

    mockState.modelVersion = 2;
    await adminPage.locator('#refreshProviderButton').click();
    await adminPage.locator('button[data-model="gpt-e2e-latest"]').waitFor({ timeout: 8000 });
    const newest = adminPage.locator('button[data-model="gpt-e2e-latest"]');
    assert.match(await newest.innerText(), /最新/);
    assert.match(await adminPage.locator('#activeModelLabel').innerText(), /gpt-e2e-new/, 'refresh never silently switches an explicit selection');
    await newest.click();
    await waitFor(async () => (await adminPage.locator('#activeModelLabel').innerText()).includes('gpt-e2e-latest'), 5000, 'manual model selection');

    // Exercise the v1.7 voice/STT settings through the real console UI. No
    // microphone, TTS, or transcription endpoint is triggered here.
    await adminPage.locator('#assistantSettingsToggle').click();
    await adminPage.locator('#assistantSettingsPanel').waitFor({ state: 'visible' });
    await adminPage.locator('#assistantVoiceSelect').selectOption('edge:zh-CN-XiaoyiNeural');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.voice === 'edge:zh-CN-XiaoyiNeural', 4000, 'neural voice setting persisted');
    await waitFor(async () => adminPage.locator('#assistantPersonaSelect').isEnabled(), 4000, 'persona select re-enabled');
    await adminPage.locator('#assistantPersonaSelect').selectOption('cheerful');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.persona === 'cheerful', 4000, 'reply persona persisted');
    await waitFor(async () => adminPage.locator('#assistantSttEngineSelect').isEnabled(), 4000, 'STT engine select re-enabled');
    await adminPage.locator('#assistantSttEngineSelect').selectOption('cloud');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.sttEngine === 'cloud', 4000, 'cloud STT opt-in persisted');
    await adminPage.locator('#assistantSttProviderSelect').waitFor({ state: 'visible' });
    assert.equal(await adminPage.locator('#assistantSttProviderSelect option[value="openai"]').count(), 1, 'configured OpenAI-compatible provider is offered for transcription');
    await waitFor(async () => adminPage.locator('#assistantSttProviderSelect').isEnabled(), 4000, 'STT provider select re-enabled');
    await adminPage.locator('#assistantSttProviderSelect').selectOption('openai');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.sttProvider === 'openai', 4000, 'STT provider persisted');
    await waitFor(async () => adminPage.locator('#assistantSttModelInput').isEnabled(), 4000, 'STT model input re-enabled');
    await adminPage.locator('#assistantSttModelInput').fill('whisper-e2e-test');
    await adminPage.locator('#assistantSttModelInput').press('Tab');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.sttModel === 'whisper-e2e-test', 4000, 'STT model persisted');
    await waitFor(async () => adminPage.locator('#assistantSttLanguageSelect').isEnabled(), 4000, 'STT language select re-enabled');
    await adminPage.locator('#assistantSttLanguageSelect').selectOption('zh');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.sttLanguage === 'zh', 4000, 'STT language persisted');
    await adminPage.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 7000 });
    assert.match(await adminPage.locator('#assistantSettingsNote').innerText(), /OpenAI 兼容协议不等于支持转写/, 'cloud STT warns that protocol compatibility does not imply an audio endpoint');
    await adminPage.screenshot({ path: join(artifacts, 'ai-08-console-voice-settings.png') });
    await adminPage.locator('#assistantSettingsToggle').click();
    await adminPage.locator('#assistantSettingsPanel').waitFor({ state: 'hidden' });

    // Configure DeepSeek against the same loopback mock (base first, so no
    // request can reach the official endpoint) and verify the v1.11 ASR UI.
    await adminPage.locator('button[data-provider="deepseek"]').click();
    await adminPage.locator('#providerDetail').waitFor({ state: 'visible' });
    assert.match(await adminPage.locator('#providerName').innerText(), /DeepSeek/);
    await adminPage.locator('#baseInput').fill(mockBase);
    await adminPage.locator('#saveBaseButton').click();
    await waitFor(async () => (await bridgeCall('/api/providers')).data?.providers?.find((provider) => provider.id === 'deepseek')?.baseUrl === mockBase, 4000, 'DeepSeek mock base URL saved');
    await waitFor(async () => adminPage.locator('#keyInput').isEnabled(), 4000, 'DeepSeek key input enabled after base save');
    await adminPage.locator('#keyInput').fill(KEY);
    await adminPage.locator('#saveKeyButton').click();
    await waitFor(async () => (await bridgeCall('/api/providers')).data?.providers?.find((provider) => provider.id === 'deepseek')?.keyPresent === true, 4000, 'DeepSeek mock key saved');
    await adminPage.locator('button[data-model="gpt-e2e-new"]').waitFor({ timeout: 8000 });
    assert.equal((await bridgeCall('/api/providers')).data.activeProvider, 'openai', 'adding DeepSeek for STT does not switch the active chat provider');
    await adminPage.locator('#assistantSettingsToggle').click();
    await adminPage.locator('#assistantSettingsPanel').waitFor({ state: 'visible' });
    await adminPage.locator('#assistantSttProviderSelect option[value="deepseek"]').waitFor({ state: 'attached', timeout: 4000 });
    await adminPage.locator('#assistantSttProviderSelect').selectOption('deepseek');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.sttProvider === 'deepseek', 4000, 'DeepSeek STT provider persisted');
    await waitFor(async () => (await bridgeCall('/api/assistant')).data?.assistant?.sttReady === true, 4000, 'DeepSeek ASR preflight ready');
    await waitFor(async () => adminPage.locator('#assistantSttModelInput').isDisabled(), 4000, 'DeepSeek disables the model field');
    assert.equal(await adminPage.locator('#assistantSttLanguageSelect').isDisabled(), true, 'DeepSeek disables the language field');
    assert.equal(await adminPage.locator('#assistantSttModelInput').inputValue(), '', 'the legacy OpenAI model is not shown as a DeepSeek requirement');
    assert.match(await adminPage.locator('#assistantSttModelInput').getAttribute('placeholder') ?? '', /DeepSeek 自动识别/);
    assert.match(await adminPage.locator('#assistantSttModelLabel').innerText(), /DeepSeek 无需填写/);
    assert.match(await adminPage.locator('#assistantSttLanguageLabel').innerText(), /DeepSeek 自动检测/);
    assert.match(await adminPage.locator('#assistantSettingsNote').innerText(), /DeepSeek.*\/v1\/tools\/asr/);
    await adminPage.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 7000 });
    await adminPage.screenshot({ path: join(artifacts, 'ai-09-console-deepseek-asr.png') });
    await adminPage.locator('#assistantSettingsToggle').click();
    await adminPage.locator('#assistantSettingsPanel').waitFor({ state: 'hidden' });
    await adminPage.locator('button[data-provider="openai"]').click();
    await adminPage.locator('button[data-model="gpt-e2e-new"]').waitFor({ timeout: 4000 });

    await adminPage.locator('#messageInput').fill('控制台流式测试');
    await adminPage.locator('#sendButton').click();
    await adminPage.locator('#stopButton').waitFor({ state: 'visible', timeout: 3000 });
    await adminPage.locator('.msg-assistant.pending').waitFor({ state: 'visible' });
    await waitFor(async () => (await adminPage.locator('.msg-assistant .msg-body').innerText()).length > 0, 4000, 'streamed assistant text');
    assert.equal(await adminPage.locator('#stopButton').isVisible(), true, 'streaming exposes an explicit Stop button');
    await adminPage.locator('.msg-assistant.pending').waitFor({ state: 'detached', timeout: 8000 });
    const answer = await adminPage.locator('.msg-assistant .msg-body').innerText();
    assert.equal(answer, '控制台 流式回答已就绪。<img src=x onerror="window.__aiXss=1">');
    assert.equal(await adminPage.evaluate(() => window.__aiXss === undefined), true, 'vendor text is rendered as text, never as HTML');
    assert.equal(await adminPage.locator('.msg img').count(), 0, 'no vendor-provided element is injected');
    assert.equal(await adminPage.locator('#stopButton').isVisible(), false);
    assert.equal(await adminPage.locator('.msg-assistant .msg-state').count(), 0);
    assert.equal(mockState.chatBodies.length, 1);
    assert.equal(mockState.chatBodies[0].model, 'gpt-e2e-latest');
    assert.equal(mockState.chatBodies[0].stream, true);
    assert.equal(mockState.chatBodies[0].messages[0].role, 'system');
    assert.match(mockState.chatBodies[0].messages[0].content, /CLT \/\/ ORBITAL/);
    assert.equal(mockState.chatBodies[0].messages.at(-1).content, '控制台流式测试');
    assert.equal(await adminPage.locator('#chatError').isVisible(), false);

    await adminPage.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 7000 });
    await adminPage.screenshot({ path: join(artifacts, 'ai-00-console-provider.png') });
    // SHIPBOARD console chrome: default OXIDE plus independent HARBOUR / DRIFT /
    // classic selection, persisted locally without touching bridge data.
    const themeState = () => adminPage.evaluate(() => {
      const root = document.documentElement;
      const cs = getComputedStyle(root);
      return {
        skin: root.dataset.skin,
        variant: root.dataset.variant,
        bg: cs.getPropertyValue('--bg').trim(),
        select: document.getElementById('aiThemeSelect')?.value,
        stored: localStorage.getItem('clt.ai.skin'),
        overflow: root.scrollWidth - window.innerWidth,
      };
    });
    let ship = await themeState();
    assert.equal(ship.skin, 'shipboard', 'AI console boots into the SHIPBOARD skin');
    assert.equal(ship.variant, 'oxide', 'default ship series is OXIDE');
    assert.equal(ship.select, 'oxide');
    assert.equal(ship.bg, '#05090f');
    assert.ok(ship.overflow <= 0, 'AI console theme keeps the 1440px layout free of horizontal overflow');
    await adminPage.locator('#aiThemeSelect').selectOption('harbour');
    await adminPage.waitForFunction(() => document.documentElement.dataset.variant === 'harbour');
    ship = await themeState();
    assert.equal(ship.skin, 'shipboard');
    assert.equal(ship.bg, '#030b14');
    assert.equal(ship.stored, 'harbour');
    await adminPage.screenshot({ path: join(artifacts, 'ai-10-console-harbour.png') });
    await adminPage.locator('#aiThemeSelect').selectOption('drift');
    await adminPage.waitForFunction(() => document.documentElement.dataset.variant === 'drift');
    ship = await themeState();
    assert.equal(ship.bg, '#0b0907');
    assert.equal(ship.select, 'drift');
    await adminPage.screenshot({ path: join(artifacts, 'ai-11-console-drift.png') });
    await adminPage.locator('#aiThemeSelect').selectOption('orbital');
    await adminPage.waitForFunction(() => document.documentElement.dataset.skin === 'orbital');
    ship = await themeState();
    assert.equal(ship.bg, '#030506');
    assert.equal(ship.stored, 'orbital');
    await adminPage.locator('#aiThemeSelect').selectOption('oxide');
    await adminPage.waitForFunction(() => document.documentElement.dataset.variant === 'oxide');
    assert.deepEqual(errors, [], `admin page errors: ${errors.join('\n')}`);
    console.log(`        model refresh calls: ${mockState.modelCalls}; messages: ${mockState.chatBodies.length}`);
  });
  assert.ok(adminPage, 'admin page must be available for the HUD step');

  await step('HUD integration: capability + advertised AI port, live phase overlay, neural feedback, stealth privacy and error/idle recovery', async () => {
    hudContext = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, locale: 'zh-CN' });
    hudPage = await hudContext.newPage();
    const errors = [];
    const warnings = [];
    attachErrors(hudPage, errors, warnings);
    await hudPage.goto(runtimeUrl);
    await hudPage.waitForFunction(() => window.__CLT_HUD__ && window.__CLT_HUD__.diagnostics().draws > 5, null, { timeout: 20000 });
    await hudPage.evaluate(({ port, token }) => window.__CLT_WE__.setProps({
      companion_enabled: true, companion_port: String(port), companion_token: token,
    }), { port: companionPort, token: TOKEN });
    await hudPage.waitForFunction(() => {
      const d = window.__CLT_HUD__.diagnostics();
      const u = window.__CLT_HUD__.getUi();
      return d.linkStatus === 'linked' && d.ai?.connected === true && u.ai.connected === true;
    }, null, { timeout: 15000 });
    await hudPage.waitForFunction(() => window.__CLT_HUD__.getUi().ai.phase === 'idle' && !document.querySelector('.hud-ai'));
    const initial = await hudPage.evaluate(() => {
      const h = window.__CLT_HUD__;
      return {
        ai: h.getUi().ai,
        neuralAi: h.diagnostics().neural?.spawnedAi ?? 0,
        overlay: Boolean(document.querySelector('.hud-ai')),
      };
    });
    assert.equal(initial.ai.connected, true);
    assert.equal(initial.ai.assistantActive, false, 'the desktop voice entry starts inactive');
    assert.equal(initial.overlay, false, 'idle AI state never adds a visual overlay');
    assert.equal(initial.neuralAi, 0);
    const assistantButton = hudPage.locator('.tb-ai-btn[data-ai-assistant]');
    if (expectDesktopVoice) {
      await assistantButton.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await assistantButton.getAttribute('aria-pressed'), 'false');
      assert.match(await assistantButton.innerText(), /AI[\s\S]*OFF/, 'the HUD exposes an idle desktop assistant entry');
      assert.match(await assistantButton.getAttribute('title') ?? '', /Ctrl\+Alt\+Space/);
      assert.equal(await assistantButton.isEnabled(), true, 'the desktop voice entry is clickable while idle');
    } else {
      assert.equal(await assistantButton.count(), 0, 'the HUD hides the desktop assistant entry when no voice helper is enabled');
    }
    assert.equal(await hudPage.evaluate((key) => document.documentElement.innerHTML.includes(key), KEY), false, 'wallpaper DOM never contains a vendor key');
    assert.equal(await hudPage.evaluate((token) => document.documentElement.innerHTML.includes(token), TOKEN), false, 'wallpaper DOM never contains the companion token');

    await adminPage.locator('#messageInput').fill('请执行 HUD 同步测试。');
    await adminPage.locator('#sendButton').click();
    await hudPage.locator('.hud-ai[data-phase="thinking"]').waitFor({ timeout: 5000 });
    await hudPage.locator('.hud-ai[data-phase="answering"]').waitFor({ timeout: 5000 });
    await hudPage.waitForTimeout(100);
    await hudPage.screenshot({ path: join(artifacts, 'ai-01-hud-answering.png') });
    const speakingShot = join(artifacts, 'ai-02-hud-answering-stage.png');
    await hudPage.locator('.hud-stage').screenshot({ path: speakingShot });

    await hudPage.locator('.hud-ai[data-phase="done"]').waitFor({ timeout: 6000 });
    await adminPage.locator('.msg-assistant.pending').waitFor({ state: 'detached', timeout: 8000 });
    await hudPage.waitForFunction(() => window.__CLT_HUD__.getUi().ai.phase === 'done');
    const done = await hudPage.evaluate(() => {
      const h = window.__CLT_HUD__;
      const overlay = document.querySelector('.hud-ai');
      const reply = overlay.querySelector('.hud-ai-reply');
      return {
        ai: h.getUi().ai,
        text: overlay.innerText,
        overlayFont: getComputedStyle(overlay).fontSize,
        replyFont: getComputedStyle(reply).fontSize,
        spawnedAi: h.diagnostics().neural?.spawnedAi ?? 0,
        errors: h.diagnostics().errors,
        live: h.diagnostics().liveMode,
      };
    });
    assert.equal(done.ai.provider, 'openai');
    assert.equal(done.ai.model, 'gpt-e2e-latest');
    assert.equal(done.ai.userText, '请执行 HUD 同步测试。');
    assert.equal(done.ai.assistantText, 'HUD 同步回答：核心正在显示这条内容。');
    assert.match(done.text, /AI \/\/ 回答完成/);
    assert.match(done.text, /OPENAI · gpt-e2e-latest/);
    assert.equal(done.spawnedAi > initial.neuralAi, true, 'thinking/answering injects visual-only neural impulses');
    assert.ok(parseFloat(done.overlayFont) >= 12, `HUD AI font floor: ${done.overlayFont}`);
    assert.ok(parseFloat(done.replyFont) >= 12, `HUD AI reply font floor: ${done.replyFont}`);
    assert.equal(done.errors, 0);
    if (expectDesktopVoice) {
      assert.equal(done.ai.assistantActive, false, 'a console chat never reports the desktop assistant as active');
      assert.equal(await hudPage.locator('.tb-ai-btn[data-ai-assistant]').getAttribute('aria-pressed'), 'false');
    }
    assert.equal(mockState.chatBodies.length, 2);
    assert.equal(mockState.chatBodies[1].messages.at(-1).content, '请执行 HUD 同步测试。');
    assert.equal(await adminPage.locator('.msg-assistant .msg-body').last().innerText(), 'HUD 同步回答：核心正在显示这条内容。');
    await hudPage.screenshot({ path: join(artifacts, 'ai-03-hud-done.png') });
    await adminPage.screenshot({ path: join(artifacts, 'ai-04-console-after-chat.png') });

    // Stealth hides the dialogue text while the AI phase indicator remains.
    await hudPage.evaluate(() => window.__CLT_HUD__.toggleStealth());
    await hudPage.locator('.hud-ai.is-stealth').waitFor({ timeout: 3000 });
    const stealthText = await hudPage.locator('.hud-ai').innerText();
    assert.equal(stealthText.includes('HUD 同步回答'), false, 'stealth hides the assistant reply in the AI overlay');
    assert.equal(stealthText.includes('请执行 HUD 同步测试'), false, 'stealth hides the user turn in the AI overlay');
    assert.match(stealthText, /对话内容已隐藏/);
    await hudPage.screenshot({ path: join(artifacts, 'ai-05-hud-stealth.png') });
    await hudPage.evaluate(() => window.__CLT_HUD__.toggleStealth());
    await hudPage.waitForFunction(() => !document.querySelector('.hud-ai.is-stealth'));

    // Presence errors (for example, unavailable browser STT/TTS) surface and recover to idle.
    let res = await bridgeCall('/api/presence', { method: 'POST', body: { phase: 'error', error: 'E2E 语音服务不可用' } });
    assert.equal(res.status, 200);
    await hudPage.locator('.hud-ai[data-phase="error"].is-error').waitFor({ timeout: 4000 });
    assert.match(await hudPage.locator('.hud-ai').innerText(), /发生错误/);
    assert.match(await hudPage.locator('.hud-ai').innerText(), /E2E 语音服务不可用/);
    res = await bridgeCall('/api/presence', { method: 'POST', body: { phase: 'idle' } });
    assert.equal(res.status, 200);
    await hudPage.locator('.hud-ai').waitFor({ state: 'detached', timeout: 4000 });
    assert.equal(await hudPage.evaluate(() => window.__CLT_HUD__.getUi().ai.connected), true, 'idle keeps the AI Bridge connected but hides the overlay');
    assert.equal(await hudPage.evaluate(() => window.__CLT_HUD__.getUi().ai.phase), 'idle');

    assert.deepEqual(errors, [], `HUD page errors: ${errors.join('\n')}`);
    console.log(`        neural AI impulses: ${done.spawnedAi}; font floor: ${done.overlayFont}`);
  });

  if (adminContext) await adminContext.close().catch(() => {});
  if (hudContext) await hudContext.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
} finally {
  if (adminContext) await adminContext.close().catch(() => {});
  if (hudContext) await hudContext.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (results.some((result) => !result.ok) && companionLogs.trim()) {
    console.error('\n--- backend diagnostics (tail; no secrets are logged by the test) ---');
    console.error(companionLogs.slice(-12000));
  }
  if (companion) {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(companion.pid), '/T', '/F'], { stdio: 'ignore' });
      else companion.kill('SIGTERM');
    } catch { /* ignore */ }
  }
  await new Promise((resolveClose) => mock.close(() => resolveClose()));
  await sleep(300);
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
const resultJson = JSON.stringify({
  when: new Date().toISOString(),
  browser: 'Chromium (Playwright; local path omitted)',
  results: results.map((r) => ({ name: r.name, ok: r.ok, ms: r.ms, error: r.error ? String(r.error.message ?? r.error) : undefined })),
}, null, 2);
writeFileSync(resolve(artifacts, 'ai-e2e-results.json'), resultJson);
try { writeFileSync(resolve(root, 'docs/ai-e2e-results.json'), `${resultJson}\n`); } catch { /* docs may be optional */ }
console.log(`\n[ai-e2e] ${passed}/${results.length} steps passed.`);
if (failed.length) {
  for (const f of failed) console.error(`  FAILED: ${f.name}\n    ${String(f.error?.message ?? f.error)}`);
  process.exit(1);
}
process.exit(0);

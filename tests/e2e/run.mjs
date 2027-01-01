#!/usr/bin/env node
/**
 * CLT // ORBITAL — end-to-end verification + gallery capture
 * Requires: built `wallpaper/` + `studio/`, local Chromium (auto-detected cached Playwright build).
 * Run: npm run test:e2e
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { WebSocket as WsClient } from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const artifacts = resolve(here, 'artifacts');
mkdirSync(artifacts, { recursive: true });
// Optional native-backend compatibility mode. The full wallpaper/Studio suite
// runs unchanged against clt-backend.exe when CLT_RUST_E2E_BIN is provided.
const rustBackend = process.env.CLT_RUST_E2E_BIN ? resolve(process.env.CLT_RUST_E2E_BIN) : '';
if (rustBackend && !existsSync(rustBackend)) {
  throw new Error(`CLT_RUST_E2E_BIN does not point to a file: ${rustBackend}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowLog = () => new Date().toISOString().slice(11, 19);

function findBrowser() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '';
  if (base && existsSync(base)) {
    const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const d of dirs) {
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
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => res(p));
    });
  });
}

async function waitForHttp(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* retry */ }
    await sleep(80);
  }
  throw new Error(`Server did not become ready at ${url}`);
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await fn();
      if (ok) return ok;
    } catch (err) {
      lastError = err;
    }
    await sleep(70);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

/** Open a short-lived authenticated companion client to inject a test-only event. */
function sendCompanionTestMessage(port, token, payload) {
  return new Promise((resolvePromise, rejectPromise) => {
    const ws = new WsClient(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch { /* ignore */ }
      rejectPromise(new Error('Timed out sending companion test event'));
    }, 5000);
    ws.on('open', () => {
      ws.send(JSON.stringify({ protocol: 'clt-hud', v: 1, ...payload }));
      setTimeout(() => { try { ws.close(); } catch { /* ignore */ } }, 100);
    });
    ws.on('close', () => {
      clearTimeout(timer);
      resolvePromise();
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
  });
}

/** Connect from a hostile browser origin and verify process control stays unavailable. */
function probeProcessControlOrigin(port, token, request) {
  return new Promise((resolvePromise, rejectPromise) => {
    const ws = new WsClient(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`, {
      headers: { Origin: 'https://untrusted.example' },
    });
    let hello = null;
    let result = null;
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch { /* ignore */ }
      rejectPromise(new Error('Timed out probing a hostile process-control origin'));
    }, 5000);
    ws.on('open', () => {
      ws.send(JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'control', action: 'kill-process', ...request }));
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'hello') hello = msg;
        if (msg.type === 'control-result') result = msg;
        if (hello && result) {
          clearTimeout(timer);
          ws.close();
          resolvePromise({ hello, result });
        }
      } catch { /* ignore malformed frames */ }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    ws.on('close', () => {
      if (hello && result) return;
      clearTimeout(timer);
      rejectPromise(new Error('Probe socket closed before receiving hello and control-result'));
    });
  });
}

async function screenshot(page, name) {
  const file = resolve(artifacts, name);
  await page.screenshot({ path: file });
  return file;
}

function attachLogs(page, errors, warnings) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
    else if (m.type() === 'warning') warnings.push(`[console.warn] ${m.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
}

function extNetwork(url) {
  if (!/^(https?|wss?):/i.test(url)) return false;
  return !/^wss?:\/\/127\.0\.0\.1[:/]/i.test(url);
}

const runtimeUrl = pathToFileURL(resolve(root, 'wallpaper/index.html')).href;
const studioUrl = (port) => `http://127.0.0.1:${port}/studio/index.html`;
const browserPath = findBrowser();
const appVersion = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
const localePacks = Object.fromEntries(
  ['ru', 'es', 'pt', 'de', 'ja', 'fr', 'pl', 'ko', 'tr', 'zh-tw'].map((lang) => [
    lang,
    JSON.parse(readFileSync(resolve(root, `src/locales/${lang}.json`), 'utf8')),
  ]),
);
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
/* Processes + browser                                                 */
/* ------------------------------------------------------------------ */
const serverPort = await newFreePort();
const companionPort = await newFreePort();
const companionToken = 'e2e-local-secret';
const children = [];
let serverLogs = '';
let companionLogs = '';

function startStaticServer() {
  const child = spawn(process.execPath, ['scripts/serve.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(serverPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { serverLogs += d.toString('utf8'); });
  child.stderr.on('data', (d) => { serverLogs += d.toString('utf8'); });
  children.push(child);
  return child;
}

function startCompanion() {
  const args = ['--port', String(companionPort), '--token', companionToken, '--interval', '2000', '--verbose', '--dry-run-controls', '--notifications-test', '--local-events-test', '--allow-process-control'];
  const child = rustBackend
    ? spawn(rustBackend, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.execPath, ['companion/server.mjs', ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { companionLogs += d.toString('utf8'); });
  child.stderr.on('data', (d) => { companionLogs += d.toString('utf8'); });
  children.push(child);
  return child;
}

console.log(`[e2e] browser: ${browserPath}`);
console.log(`[e2e] static server port ${serverPort}, companion port ${companionPort} (token protected)`);
startStaticServer();
await waitForHttp(`http://127.0.0.1:${serverPort}/studio/index.html`);
const companion = startCompanion();

const browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--disable-background-timer-throttling'] });

async function newPage(opts = {}) {
  const context = await browser.newContext({
    viewport: opts.viewport ?? { width: 2560, height: 1440 },
    deviceScaleFactor: opts.dpr ?? 1,
    locale: opts.locale ?? 'zh-CN',
    offline: opts.offline ?? false,
    acceptDownloads: opts.acceptDownloads ?? false,
    permissions: opts.permissions ?? [],
  });
  if (opts.init) await context.addInitScript(opts.init);
  const page = await context.newPage();
  const errors = [];
  const warnings = [];
  attachLogs(page, errors, warnings);
  return { context, page, errors, warnings };
}

async function waitRuntime(page) {
  await page.waitForFunction(() => window.__CLT_HUD__ && window.__CLT_HUD__.diagnostics().draws > 5, null, { timeout: 20000 });
}

async function runtimeState(page) {
  return page.evaluate(() => {
    const h = window.__CLT_HUD__;
    const u = h.getUi();
    const r = h.renderer;
    return {
      diag: h.diagnostics(),
      badge: u.badge,
      feedBadge: u.feedBadge,
      lang: u.lang,
      slots: u.slots.length,
      slot0: u.slots[0] && { id: u.slots[0].id, label: u.slots[0].label, sourceType: u.slots[0].sourceType, sourceKey: u.slots[0].sourceKey },
      events: u.events.length,
      ringStored: u.ringStored,
      unread: u.unreadTotal,
      source: u.snapshot.source,
      host: u.snapshot.host,
      metrics: u.snapshot.metrics,
      link: u.linkStatus,
      theme: u.config.appearance.theme,
      colors: u.config.appearance.colors,
      effectiveFps: u.effectiveFps,
      stealth: u.stealth,
      dnd: u.dndActive,
      muted: [...u.mutedSlotIds],
      config: u.config,
      canvas: r ? { width: r.w, height: r.h, chassis: Boolean(r.chassisCanvas), matrix: Boolean(r.matrixCanvas), R: r.R, cx: r.cx, cy: r.cy, rotation: r.rotation } : null,
    };
  });
}

async function sectorPoint(page, slotId) {
  return page.evaluate((id) => {
    const h = window.__CLT_HUD__;
    const r = h.renderer;
    const rect = document.querySelector('.hud-canvas').getBoundingClientRect();
    const idx = h.slots.findIndex((s) => s.binding.id === id);
    const step = (Math.PI * 2) / h.slots.length;
    const ang = -Math.PI / 2 + r.rotation + (idx + 0.5) * step;
    return { x: rect.left + r.cx + Math.cos(ang) * r.R * 0.93, y: rect.top + r.cy + Math.sin(ang) * r.R * 0.93 };
  }, slotId);
}

/**
 * Inspect visible text-bearing DOM/SVG/input nodes and return anything whose
 * actual on-screen type is below 12 CSS px. SVG text is scaled by its current
 * screen CTM (the Studio sector map uses a viewBox), so this checks the pixels
 * the user actually sees rather than only the declared SVG font-size.
 */
async function visibleFontOffenders(target) {
  return target.evaluate(() => {
    const offenders = [];
    let checked = 0;
    const hidden = (el) => {
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || parseFloat(cs.opacity) === 0) return true;
      }
      return false;
    };
    const consider = (el) => {
      if (hidden(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      let px = parseFloat(getComputedStyle(el).fontSize);
      if (el instanceof SVGElement) {
        const m = el.getScreenCTM();
        if (m) px *= Math.hypot(m.a, m.b);
      }
      checked += 1;
      if (px < 11.995) {
        offenders.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.getAttribute('class') || '').slice(0, 80),
          px: +px.toFixed(2),
          text: String(el.innerText || el.value || el.getAttribute('placeholder') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        });
      }
    };
    for (const el of document.querySelectorAll('body *')) {
      const tag = el.tagName;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TITLE'].includes(tag)) continue;
      const hasOwnText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim());
      const isField = (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && (el.value || el.getAttribute('placeholder') || tag === 'SELECT');
      if (hasOwnText || isField) consider(el);
    }
    for (const li of document.querySelectorAll('li')) {
      if (hidden(li)) continue;
      const marker = getComputedStyle(li, '::marker');
      const px = parseFloat(marker.fontSize);
      if (Number.isFinite(px) && px < 11.995) {
        offenders.push({ tag: 'li::marker', cls: String(li.className || ''), px: +px.toFixed(2), text: (li.innerText || '').trim().slice(0, 60) });
      }
    }
    return { checked, offenders };
  });
}

function assertFontFloor(result, context) {
  assert.equal(
    result.offenders.length,
    0,
    `${context}: ${result.offenders.length} visible text node(s) below 12 px: ${JSON.stringify(result.offenders.slice(0, 8))}`,
  );
  assert.ok(result.checked > 40, `${context}: font audit inspected a meaningful set of visible text nodes (${result.checked})`);
}

/* ------------------------------------------------------------------ */
/* 0 — static deliverable sanity                                        */
/* ------------------------------------------------------------------ */
await step('Static bundle: wallpaper/ is self-contained, offline, relative-path only', async () => {
  const dir = resolve(root, 'wallpaper');
  const files = readdirSync(dir);
  assert.ok(files.includes('index.html') && files.includes('project.json') && files.includes('assets'), `unexpected wallpaper/ contents: ${files.join(', ')}`);
  assert.equal(files.includes('studio'), false, 'Studio is not inside wallpaper/');
  assert.equal(files.includes('node_modules'), false);
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  assert.ok(html.includes('src="./assets/app.js"'));
  assert.ok(html.includes('href="./assets/app.css"'));
  assert.doesNotMatch(html, /(src|href)="\/(?!\/)/);
  assert.doesNotMatch(html, /<script[^>]+type="module"/);
  assert.equal(/https?:\/\//.test(html.replace(/data:image\/svg\+xml[^"]+/g, '')), false, 'no external URLs in wallpaper HTML');
  const js = readFileSync(join(dir, 'assets/app.js'), 'utf8');
  const css = readFileSync(join(dir, 'assets/app.css'), 'utf8');
  assert.ok(js.length > 100_000 && css.length > 20_000);
  // W3C namespace constants (used by Preact for SVG/MathML) are inert strings; anything
  // else http(s) in executable runtime code would be suspicious.
  const urlMatches = [...js.matchAll(/https?:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/g)].map((m) => m[0].replace(/["'`),;]+$/, ''));
  const allowedUrls = new Set([
    'http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML', 'http://www.w3.org/1999/xhtml',
    'https://orbital.invalid/docs/preset-schema',
    // Inert strings rendered by WE's sidebar (Markdown) and browser-only
    // support links. Nothing in the wallpaper fetches these automatically.
    'https://buymeacoffee.com/gugugubear', 'https://ko-fi.com/gugugubear',
  ]);
  const unexpectedUrls = [...new Set(urlMatches)].filter((u) => !allowedUrls.has(u));
  assert.deepEqual(unexpectedUrls, [], 'no network URLs other than inert namespaces, simulated sample and user-click support links');
  assert.equal(/url\(\s*["']?https?:/i.test(css), false, 'no remote CSS url()');
  assert.equal(/@import\s+(?:url\()?["']?https?:/i.test(css), false, 'no remote CSS @import');
  assert.ok(js.includes('ws://127.0.0.1'), 'loopback companion adapter present');
  assert.equal(/cdn\.|unpkg|jsdelivr|googleapis|gstatic/i.test(js + css), false, 'no CDN references');
  const fonts = readdirSync(join(dir, 'assets/fonts'));
  for (const need of ['Rajdhani-SemiBold.woff2', 'Orbitron-Bold.woff2', 'JetBrainsMono-Regular.woff2', 'ShareTechMono-Regular.woff2']) {
    assert.ok(fonts.includes(need), `local font ${need} is bundled`);
  }
  assert.ok(files.includes('studio') === false);
  assert.ok(statSync(resolve(root, 'studio/index.html')).isFile());
  assert.ok(statSync(resolve(root, 'schema/hud-config.schema.json')).isFile());
  assert.ok(statSync(resolve(root, 'companion/server.mjs')).isFile());
});

/* ------------------------------------------------------------------ */
/* 1 — fallback runtime (offline file://)                               */
/* ------------------------------------------------------------------ */
const offline = await newPage({ offline: true });
const page = offline.page;
const pageRequests = [];
page.on('request', (r) => { if (extNetwork(r.url())) pageRequests.push(r.url()); });
const offlineSteps = {
  async load() {
    await page.goto(runtimeUrl);
    await waitRuntime(page);
    await page.waitForTimeout(3200);
  },
};
await offlineSteps.load();

await step('Runtime fallback: loads offline from file://, uses audio + media + simulated telemetry', async () => {
  const st = await runtimeState(page);
  const versionUi = await page.evaluate(() => ({
    top: document.querySelector('.tb-brand-sub')?.textContent ?? '',
    footer: document.querySelector('.ft-version')?.textContent ?? '',
  }));
  assert.ok(versionUi.top.includes(appVersion), `HUD top bar shows the current version ${appVersion}`);
  assert.ok(versionUi.footer.includes(appVersion), `HUD footer shows the current version ${appVersion}`);
  assert.equal(st.diag.errors, 0);
  assert.equal(st.badge, 'sim');
  assert.equal(st.feedBadge, 'sim');
  assert.equal(st.link, 'off');
  assert.equal(st.source, 'sim');
  assert.equal(st.slots, 24);
  assert.equal(st.events >= 6, true, 'backlog events available');
  assert.equal(st.canvas.chassis && st.canvas.matrix, true, 'static ring + matrix caches exist');
  const audio = await page.evaluate(() => { const h = window.__CLT_HUD__; const u = h.getUi(); return { frames: window.__CLT_WE__.frames.audio, audioActive: u.audioActive, audioEnergy: u.audioEnergy, media: u.media.title, artist: u.media.artist, cover: u.media.cover.startsWith('data:image/'), fonts: document.fonts.check('600 16px Rajdhani') && document.fonts.check('400 12px "JetBrains Mono"') }; });
  assert.ok(audio.frames > 20, 'shim audio frames drive the analyzer');
  assert.equal(audio.audioActive, true);
  assert.ok(audio.audioEnergy > 0.05);
  assert.equal(audio.media, 'Aurora Drift');
  assert.ok(audio.cover);
  assert.equal(audio.fonts, true, 'local webfonts are active');
  await page.waitForTimeout(900);
  const audioNeural = await page.evaluate(() => {
    const neural = window.__CLT_HUD__.diagnostics().neural;
    return {
      spawnedAudio: neural?.spawnedAudio ?? 0,
      audioPeak: neural?.audioPeak ?? 0,
      audioActive: neural?.audioActive ?? false,
      audioBreath: neural?.audioBreath ?? 0,
    };
  });
  assert.ok(audioNeural.spawnedAudio > 0, 'live spectrum triggers sensory potentials in the neural web');
  assert.ok(audioNeural.audioPeak > 0.1, 'frequency bands excite the neurons nearest their angle on the ring');
  assert.equal(audioNeural.audioActive, true);
  assert.ok(audioNeural.audioBreath > 0.05, 'bass/mid/high feed the core breathing envelope');
  await screenshot(page, '25-audio-neural.png');
  const idleControls = await page.evaluate(() => [...document.querySelectorAll('.media-control-btn')].map((b) => ({ action: b.getAttribute('data-media-action'), disabled: b.disabled })));
  assert.equal(idleControls.length, 6, 'transport and volume controls are rendered');
  assert.ok(idleControls.every((c) => c.disabled), 'media controls stay disabled without a local companion');
  assert.equal(pageRequests.length, 0, `no external network requests: ${pageRequests.join(', ')}`);
  // Canvas resolution follows CSS pixels (no devicePixelRatio multiplication).
  const dims = await page.evaluate(() => { const c = document.querySelector('.hud-canvas'); const r = c.getBoundingClientRect(); return { cw: c.width, ch: c.height, rw: Math.round(r.width), rh: Math.round(r.height) }; });
  assert.equal(dims.cw, dims.rw);
  assert.equal(dims.ch, dims.rh);
  await screenshot(page, '01-wallpaper-default.png');
});

await step('Neural filaments: ambient firing, event-driven propagation and core feedback', async () => {
  const neuralPage = await newPage({ offline: true, viewport: { width: 2560, height: 1440 } });
  try {
    const p = neuralPage.page;
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    await p.waitForFunction(() => {
      const neural = window.__CLT_HUD__.diagnostics().neural;
      return neural && neural.spawnedAmbient >= 1;
    }, null, { timeout: 5000 });
  const base = await p.evaluate(() => window.__CLT_HUD__.diagnostics().neural);
  assert.ok(base.nodes >= 40, `synaptic node layer is populated (${base.nodes})`);
  assert.ok(base.branches >= 24, `dendrite layer is populated (${base.branches})`);
  assert.equal(base.coreConnections, 24, 'every default neuron keeps an axon anchored into the core bezel');
  assert.equal(base.basalTrunks, 12, 'the twelve slot-to-slot links gain permanent basal axons to the core');
  assert.equal(base.coreContactGapPx, 0, 'all trunk terminals overlap the core bezel rather than ending in mid-air');
  await screenshot(p, '26-neural-core-detail.png');
    assert.ok(base.maxActive >= 14, 'performance tier exposes an impulse budget');

    // Inject a critical notification. It pulses the notify sector, cascades
    // notify -> im -> core and should double-fire on the first filament.
    await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      h.ingestEvent({
        id: 'e2e-neural-event',
        ts: Date.now(),
        bucket: 'notification',
        app: 'E2E Neural Probe',
        title: 'Synthetic critical event',
        body: 'Event-driven filament verification',
        severity: 'critical',
        origin: 'sim',
      }, performance.now());
    });
    await p.waitForFunction((before) => {
      const neural = window.__CLT_HUD__.diagnostics().neural;
      return neural.spawnedEvents > before.spawnedEvents && neural.activeImpulses >= 2;
    }, base, { timeout: 3000 });
    const fired = await p.evaluate(() => window.__CLT_HUD__.diagnostics().neural);
    assert.ok(fired.spawnedEvents > base.spawnedEvents, 'slot pulse emits a neural event impulse');
    assert.ok(fired.activeImpulses >= 2, 'strong events emit a primary impulse plus a delayed echo');
    await p.waitForFunction((before) => {
      const neural = window.__CLT_HUD__.diagnostics().neural;
      return neural.eventPropagations > before.eventPropagations
        && neural.eventCoreHits > before.eventCoreHits
        && neural.coreSurge > 0.05;
    }, base, { timeout: 7000 });
    const hit = await p.evaluate(() => window.__CLT_HUD__.diagnostics().neural);
    assert.ok(hit.eventPropagations > base.eventPropagations, 'notification cascade passes through an intermediate synapse');
    assert.ok(hit.eventCoreHits > base.eventCoreHits, 'an event impulse reaches the core through flowTarget');
    assert.ok(hit.coreSurge > 0.05, 'core arrival raises the feedback surge');
    assert.ok(hit.coreHits > base.coreHits);

    // A small critical burst makes the travelling action potentials visible in
    // the gallery capture (same synthetic event channel, no network or agent).
    const burstBase = await p.evaluate(() => window.__CLT_HUD__.diagnostics().neural);
    await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      for (const bucket of ['notification', 'im', 'mail', 'security', 'task', 'media']) {
        h.ingestEvent({
          id: `e2e-neural-burst-${bucket}`,
          ts: Date.now(),
          bucket,
          app: 'E2E Neural Probe',
          title: 'Synthetic signal burst',
          body: 'Visual capture of event-driven neural response',
          severity: 'critical',
          origin: 'sim',
        }, performance.now());
      }
    });
    await p.waitForFunction((spawned) => {
      const neural = window.__CLT_HUD__.diagnostics().neural;
      return neural.spawnedEvents >= spawned && neural.activeImpulses >= 6;
    }, burstBase.spawnedEvents + 6, { timeout: 2500 });
    await p.waitForTimeout(360);
    const burst = await p.evaluate(() => window.__CLT_HUD__.diagnostics().neural);
    assert.ok(burst.activeImpulses >= 4, 'event burst keeps multiple filaments active concurrently');
    await screenshot(p, '21-neural-response.png');
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.diagnostics().errors), 0);
    assert.equal(neuralPage.errors.length, 0, neuralPage.errors.join('\n'));
  } finally {
    await neuralPage.context.close();
  }
});

await step('Oscilloscope smoothing: frame-rate readouts, traces and media progress without extra React snapshots', async () => {
  const smooth = await newPage({ offline: true, viewport: { width: 2560, height: 1440 } });
  try {
    const p = smooth.page;
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    await p.evaluate(() => window.__CLT_WE__.setProps({ ui_throttle_ms: 1000, motion_level: 'full', performance_tier: 'balanced' }));
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      return h && h.getUi().config.aggregator.uiThrottleMs === 1000 && h.diagnostics().effectiveFps === 60;
    }, null, { timeout: 6000 });
    await p.waitForTimeout(1600);

    const start = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const d = h.diagnostics();
      const canvases = [...document.querySelectorAll('.spark-canvas')];
      return {
        ticks: d.frameTicks,
        draws: d.draws,
        scopeDraws: d.scopeDraws,
        displayUpdates: d.displayUpdates,
        canvases: canvases.map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, url: c.toDataURL() })),
      };
    });
    assert.equal(start.canvases.length, 2, 'CPU and network oscilloscope canvases are mounted');
    for (const c of start.canvases) {
      assert.ok(c.w > 20 && c.h > 10, 'scope canvas has a real backing size');
      assert.equal(c.w, c.cw, 'scope backing width follows CSS pixels');
      assert.equal(c.h, c.ch, 'scope backing height follows CSS pixels');
    }

    const rows = [];
    for (let i = 0; i < 24; i++) {
      await p.waitForTimeout(60);
      rows.push(await p.evaluate(() => {
        const h = window.__CLT_HUD__;
        const d = h.diagnostics();
        return {
          lastUiAt: d.lastUiAt,
          hero: document.querySelector('.hero-number')?.textContent ?? '',
          proc: document.querySelector('.proc-cpu')?.textContent ?? '',
          meters: [...document.querySelectorAll('.panel-telemetry .meter-fill')].map((e) => e.style.transform).join('|'),
          mediaBar: document.querySelector('.media-bar span')?.style.transform ?? '',
          displayCpu: h.getDisplaySnapshot().metrics.cpuLoad,
          rawCpu: h.getUi().snapshot.metrics.cpuLoad,
        };
      }));
    }
    const end = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const d = h.diagnostics();
      return {
        scopeDraws: d.scopeDraws,
        displayUpdates: d.displayUpdates,
        canvases: [...document.querySelectorAll('.spark-canvas')].map((c) => c.toDataURL()),
      };
    });
    assert.ok(end.displayUpdates - start.displayUpdates >= 40, 'numeric bindings update at frame cadence');
    assert.ok(end.scopeDraws - start.scopeDraws >= 40, 'scope canvases redraw every displayed frame');
    assert.ok(start.canvases.every((c, i) => c.url !== end.canvases[i]), 'both scope traces move between frames');

    let numberChangesBetweenUi = 0;
    let mediaChangesBetweenUi = 0;
    let meteredChangesBetweenUi = 0;
    let interpolated = false;
    for (let i = 0; i < rows.length; i++) {
      if (Math.abs(rows[i].displayCpu - rows[i].rawCpu) > 0.001) interpolated = true;
      if (i === 0) continue;
      if (rows[i].lastUiAt === rows[i - 1].lastUiAt) {
        if (rows[i].hero !== rows[i - 1].hero || rows[i].proc !== rows[i - 1].proc) numberChangesBetweenUi++;
        if (rows[i].mediaBar !== rows[i - 1].mediaBar) mediaChangesBetweenUi++;
        if (rows[i].meters !== rows[i - 1].meters) meteredChangesBetweenUi++;
      }
    }
    assert.ok(interpolated, 'displayed telemetry lags/glides between raw snapshot arrivals');
    assert.ok(numberChangesBetweenUi >= 4, `numbers move inside one throttled UI snapshot (${numberChangesBetweenUi} changes)`);
    assert.ok(meteredChangesBetweenUi >= 4, `meters move inside one throttled UI snapshot (${meteredChangesBetweenUi} changes)`);
    assert.ok(mediaChangesBetweenUi >= 4, `media progress moves inside one throttled UI snapshot (${mediaChangesBetweenUi} changes)`);
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.diagnostics().errors), 0);
    assert.equal(smooth.errors.length, 0, smooth.errors.join('\n'));
  } finally {
    await smooth.context.close();
  }
});

await step('Sector hover highlight + drawer stream drill-down with read/copy/locate/mute', async () => {
  const pt = await sectorPoint(page, 'notify');
  await page.mouse.move(pt.x, pt.y);
  await page.waitForTimeout(250);
  await page.locator('.sector-tip').waitFor({ state: 'visible', timeout: 3000 });
  const tip = await page.locator('.sector-tip').innerText();
  assert.match(tip, /通知/);
  assert.match(tip, /点击下钻/);
  await screenshot(page, '02-wallpaper-hover.png');
  await page.mouse.click(pt.x, pt.y);
  await page.locator('.clt-drawer').waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await page.locator('.drawer-title').innerText(), '通知');
  const cards = await page.locator('.ev-card').count();
  assert.ok(cards >= 1, 'notification slot has stream items');
  const unreadBefore = await page.evaluate(() => {
    const h = window.__CLT_HUD__;
    const u = h.getUi();
    return {
      total: u.unreadTotal,
      slot: u.slots.find((s) => s.id === 'notify')?.unread ?? 0,
      ids: h.store.all().map((e) => e.id),
    };
  });
  await screenshot(page, '03-wallpaper-sector-drawer.png');

  const firstRead = page.locator('.ev-card .ev-btn').filter({ hasText: '标为已读' }).first();
  await firstRead.click();
  await page.waitForTimeout(250);
  const unreadAfter = await page.evaluate((beforeIds) => {
    const h = window.__CLT_HUD__;
    const u = h.getUi();
    const slot = u.slots.find((s) => s.id === 'notify');
    const before = new Set(beforeIds);
    // New simulator events may legitimately arrive during the click; only
    // mark-read's own effect must never increase either unread counter.
    const newUnread = h.store.all().filter((e) => !before.has(e.id) && !u.readIds.has(e.id));
    const slotKey = slot?.sourceType === 'bucket' ? slot.sourceKey : '';
    const newSlotUnread = newUnread.filter((e) => e.slotId === 'notify' || (slotKey && e.bucket === slotKey)).length;
    return { total: u.unreadTotal, slot: slot?.unread ?? 0, newUnread: newUnread.length, newSlotUnread };
  }, unreadBefore.ids);
  assert.ok(unreadAfter.slot <= Math.max(0, unreadBefore.slot - 1) + unreadAfter.newSlotUnread, 'mark-read does not increase sector unread after allowing for newly arrived events');
  assert.ok(unreadAfter.total <= Math.max(0, unreadBefore.total - 1) + unreadAfter.newUnread, 'mark-read does not increase global unread after allowing for newly arrived events');
  const readChip = await page.locator('.ev-card .ev-readtag').count();
  assert.ok(readChip >= 1);

  await page.locator('.ev-card .ev-btn').filter({ hasText: '复制' }).first().click();
  await page.waitForTimeout(300);
  const copyToast = await page.locator('.clt-toast').innerText();
  assert.match(copyToast, /复制/);
  if (copyToast.includes('限制')) {
    const buf = await page.evaluate(() => window.__CLT_HUD__.getCopyBuffer());
    assert.ok(buf.length > 3, 'copy fallback keeps masked copy in HUD memory');
  }
  await page.locator('.drawer-readall').click();
  await page.waitForTimeout(250);
  const notifyUnread = await page.evaluate(() => window.__CLT_HUD__.getUi().slots.find((s) => s.id === 'notify')?.unread);
  assert.equal(notifyUnread, 0, 'read-all clears that sector');
  assert.equal(await page.locator('.drawer-readall').isDisabled(), true);

  await page.locator('.drawer-mute').click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().mutedSlotIds.has('notify')), true);
  assert.match(await page.locator('.drawer-muted').innerText(), /静音/);
  await page.locator('.drawer-mute').click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().mutedSlotIds.has('notify')), false);

  await page.locator('.ev-card .ev-btn').filter({ hasText: '定位' }).first().click();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.clt-drawer').count(), 0, 'locate closes the drawer');
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().focusedSlotId), 'notify');
  assert.match(await page.locator('.clt-toast').innerText(), /已高亮来源扇区/);
  // draw again and close via X
  const pt2 = await sectorPoint(page, 'notify');
  await page.mouse.click(pt2.x, pt2.y);
  await page.locator('.clt-drawer').waitFor({ state: 'visible' });
  await page.locator('.drawer-close').click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.clt-drawer').count(), 0);

  // Process inspector: clickable rows open full details; destructive actions
  // stay locked while the page is on simulated telemetry.
  const firstProc = page.locator('.proc-row').first();
  const simProc = {
    pid: Number(await firstProc.getAttribute('data-proc-pid')),
    name: await firstProc.locator('.proc-name').innerText(),
  };
  await firstProc.click();
  await page.locator('.proc-dialog').waitFor({ state: 'visible', timeout: 2500 });
  const simModal = await page.evaluate(() => {
    const dialog = document.querySelector('.proc-dialog');
    const box = dialog?.getBoundingClientRect();
    const end = dialog?.querySelector('[data-proc-action="end"]');
    const labels = [...(dialog?.querySelectorAll('.proc-hero > span, .proc-stat > span, .proc-info-label') ?? [])].map((el) => el.textContent ?? '');
    const path = dialog?.querySelector('.proc-info-row .proc-info-value')?.textContent ?? '';
    return {
      pid: dialog?.getAttribute('data-proc-pid') ?? '',
      name: dialog?.querySelector('.proc-title')?.textContent ?? '',
      labels,
      path,
      endDisabled: Boolean(end?.disabled),
      controlState: dialog?.querySelector('.proc-control-state')?.textContent ?? '',
      confirmations: dialog?.querySelectorAll('.proc-confirm').length ?? 0,
      box: box ? { x: box.x, y: box.y, right: box.right, bottom: box.bottom } : null,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
  assert.equal(simModal.pid, String(simProc.pid));
  assert.equal(simModal.name, simProc.name);
  assert.ok(simModal.labels.includes('PID') && simModal.labels.includes('处理器占用') && simModal.labels.includes('内存占用') && simModal.labels.includes('可执行文件'));
  assert.equal(simModal.path, '--', 'simulated processes never fabricate a real filesystem path');
  assert.equal(simModal.endDisabled, true, 'process termination is locked without a live capable companion');
  assert.match(simModal.controlState, /allow-process-control/);
  assert.equal(simModal.confirmations, 0);
  assert.ok(simModal.box && simModal.box.x >= 0 && simModal.box.y >= 0 && simModal.box.right <= simModal.viewport.w && simModal.box.bottom <= simModal.viewport.h, 'process dialog stays inside the viewport');
  await screenshot(page, '19-process-inspector.png');
  await page.locator('[data-proc-action="copy-pid"]').click();
  await page.waitForTimeout(220);
  const procCopyToast = await page.locator('.clt-toast').innerText();
  assert.match(procCopyToast, /(复制|剪贴板|HUD 缓冲)/);
  if (procCopyToast.includes('限制')) {
    assert.equal(await page.evaluate(() => window.__CLT_HUD__.getCopyBuffer()), String(simProc.pid), 'PID copy falls back to the in-memory HUD buffer');
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(160);
  assert.equal(await page.locator('.proc-dialog').count(), 0, 'Escape closes the process inspector');

  // Network inspector: rich live panel + on-demand tools locked without token.
  await page.locator('[data-net-action="open"]').click();
  await page.locator('.net-dialog').waitFor({ state: 'visible', timeout: 2500 });
  const simNet = await page.evaluate(() => {
    const dialog = document.querySelector('.net-dialog');
    const box = dialog?.getBoundingClientRect();
    const labels = [...(dialog?.querySelectorAll('.net-card-head > span, .net-kpi > span, .net-info-list span') ?? [])].map((el) => el.textContent ?? '');
    const buttons = [...(dialog?.querySelectorAll('.net-probe-btn') ?? [])].map((button) => ({
      probe: button.getAttribute('data-net-probe'),
      disabled: Boolean(button.disabled),
    }));
    const ui = window.__CLT_HUD__.getUi();
    return {
      labels,
      buttons,
      probesAvailable: ui.networkProbesAvailable,
      source: ui.snapshot.source,
      text: dialog?.innerText ?? '',
      canvases: dialog?.querySelectorAll('canvas.spark-canvas').length ?? 0,
      kpiValues: [...(dialog?.querySelectorAll('.net-kpi > b') ?? [])].map((el) => el.textContent ?? ''),
      box: box ? { x: box.x, y: box.y, right: box.right, bottom: box.bottom } : null,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
  for (const label of ['实时吞吐轨迹', '延迟', '抖动', '丢包', '速率', '链路利用率', '活动连接', '链路质量', 'TCP 连接状态', '活动端口排行', '即时网络诊断']) {
    assert.ok(simNet.labels.includes(label), `network inspector includes ${label}`);
  }
  assert.equal(simNet.buttons.length, 5, 'all five on-demand network probes are offered');
  assert.ok(simNet.buttons.every((button) => button.disabled), 'probes are locked without a live token-enabled companion');
  assert.equal(simNet.probesAvailable, false);
  assert.equal(simNet.source, 'sim');
  assert.equal(simNet.canvases, 1, 'network inspector uses the shared frame-driven oscilloscope canvas');
  assert.ok(simNet.text.includes('Simulated 2.5GbE Adapter') || simNet.text.includes('Ethernet · 2.5 GbE'), 'simulated link info is populated');
  assert.ok(simNet.kpiValues.some((value) => /ms/.test(value)) && simNet.kpiValues.some((value) => /%/.test(value)), 'latency and loss widgets render');
  assert.ok(simNet.box && simNet.box.x >= 0 && simNet.box.y >= 0 && simNet.box.right <= simNet.viewport.w && simNet.box.bottom <= simNet.viewport.h, 'network inspector stays inside the viewport');
  await screenshot(page, '20-network-inspector.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(160);
  assert.equal(await page.locator('.net-dialog').count(), 0, 'Escape closes the network inspector');
});

await step('DND, stealth, core click, blacklist purge, keyword redaction and mask modes', async () => {
  const dnd = page.locator('.tb-btn').nth(0);
  await dnd.click();
  await page.waitForTimeout(180);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().dndActive), true);
  assert.equal(await dnd.getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('.clt-toast').innerText(), /勿扰已开启/);
  await dnd.click();
  await page.waitForTimeout(180);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().dndActive), false);

  const stealthBtn = page.locator('.tb-btn').nth(1);
  await stealthBtn.click();
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().stealth), true);
  const feedBodies = await page.locator('.sig-row .sig-body').allInnerTexts();
  assert.ok(feedBodies.length > 0);
  assert.equal(feedBodies.some((b) => b.includes('@') || b.includes('Mira：')), false, 'stealth hides message text');
  await screenshot(page, '04-wallpaper-stealth-dnd.png');
  await stealthBtn.click();
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().stealth), false);

  // Core click toggles stealth (center hit test).
  const core = await page.evaluate(() => { const h = window.__CLT_HUD__; const r = h.renderer; const rect = document.querySelector('.hud-canvas').getBoundingClientRect(); return { x: rect.left + r.cx, y: rect.top + r.cy }; });
  await page.mouse.click(core.x, core.y);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().stealth), true);
  await page.mouse.click(core.x, core.y);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__CLT_HUD__.getUi().stealth), false);

  // Blacklist purges already-buffered events before the ring buffer.
  const before = await page.evaluate(() => { const h = window.__CLT_HUD__; return { wechat: h.store.all().filter((e) => e.app === '微信').length, blocked: h.diagnostics().blockedCount }; });
  assert.ok(before.wechat >= 1, 'simulated WeChat events are present before blacklisting');
  await page.evaluate(() => window.__CLT_WE__.setProps({ blacklist_apps: '微信, 1Password' }));
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => { const h = window.__CLT_HUD__; return { wechat: h.store.all().filter((e) => e.app === '微信').length, blocked: h.diagnostics().blockedCount, listed: h.getUi().config.privacy.blacklistApps }; });
  assert.equal(after.wechat, 0, 'blacklisted events purged');
  assert.ok(after.blocked >= before.blocked + before.wechat, 'blocked counter increments');
  assert.ok(after.listed.includes('微信'));
  await page.evaluate(() => window.__CLT_WE__.setProps({ blacklist_apps: '1Password, KeePassXC, Bitwarden' }));
  await page.waitForTimeout(350);

  // Keyword redaction reaches feed + footer agenda.
  await page.evaluate(() => window.__CLT_WE__.setProps({ redact_keywords: '设计评审' }));
  await page.waitForTimeout(550);
  const text = await page.locator('.clt-root').innerText();
  assert.equal(text.includes('设计评审'), false, 'redacted keyword never reaches DOM');
  await page.evaluate(() => window.__CLT_WE__.setProps({ redact_keywords: '' }));
  await page.waitForTimeout(300);

  // Fully hidden notification mode.
  await page.evaluate(() => window.__CLT_WE__.setProps({ mask_notifications: 'masked' }));
  await page.waitForTimeout(500);
  const maskedFeed = await page.locator('.sig-row').allInnerTexts();
  assert.ok(maskedFeed.length > 0);
  assert.equal(maskedFeed.some((s) => s.includes('lin.yu@example.com') || s.includes('Mira：新版圆环稿')), false, 'masked mode hides raw message text');
  await page.evaluate(() => window.__CLT_WE__.setProps({ mask_notifications: 'partial' }));
  await page.waitForTimeout(300);
});

await step('WE properties apply live: theme, colors, fonts, 36 slots, rotation, modules, aggregator, JSON slots/triggers', async () => {
  const props = {
    theme: 'custom', primary_color: '0.95 0.85 0.65', accent_color: '0.25 0.8 0.95', alert_color: '1 0.3 0.2',
    font_display: 'Orbitron', font_mono: 'Share Tech Mono', font_scale: 1.05,
    ring_scale: 1.04, ring_offset_x: 0.01, ring_offset_y: -0.01, rotation_speed: 1.2, rotation_direction: 'cw',
    matrix_density: 1.4, filament_density: 1.5, show_slot_labels: true,
    material_scanlines: 0.25, material_grain: 0.1, material_vignette: 0.7,
    motion_level: 'calm', performance_tier: 'eco', audio_reactivity: 1.4,
    event_window: 8, ui_throttle_ms: 300, ring_buffer_size: 64,
    show_left_rail: false, slot_count: 36, slot_preset: 'signal', slot_preset_note: '',
  };
  await page.evaluate((p) => window.__CLT_WE__.setProps(p), props);
  await page.waitForTimeout(900);
  const st = await runtimeState(page);
  assert.equal(st.theme, 'custom');
  assert.deepEqual(st.colors, { primary: '#f2d9a6', accent: '#40ccf2', alert: '#ff4d33' });
  assert.equal(st.slots, 36);
  assert.equal(st.slot0.id, 'notify');
  const cfg = st.config;
  assert.equal(cfg.appearance.fonts.display, 'Orbitron');
  assert.equal(cfg.appearance.fonts.mono, 'Share Tech Mono');
  assert.equal(cfg.appearance.fonts.scale, 1.05);
  assert.equal(cfg.appearance.ring.scale, 1.04);
  assert.equal(cfg.appearance.ring.rotationSpeed, 1.2);
  assert.equal(cfg.appearance.ring.rotationDirection, 'cw');
  assert.equal(cfg.appearance.ring.matrixDensity, 1.4);
  assert.equal(cfg.appearance.ring.filamentDensity, 1.5);
  assert.equal(cfg.appearance.material.scanlines, 0.25);
  assert.equal(cfg.appearance.modules.leftRail, false);
  assert.equal(cfg.appearance.motion.level, 'calm');
  assert.equal(cfg.appearance.motion.performanceTier, 'eco');
  assert.equal(cfg.aggregator.windowSec, 8);
  assert.equal(cfg.aggregator.uiThrottleMs, 300);
  assert.equal(cfg.aggregator.ringSizePerSlot, 64);
  assert.equal(st.effectiveFps, 30, 'eco tier caps at 30 FPS');
  const dom = await page.evaluate(() => {
    const rootEl = document.querySelector('.clt-root');
    const cs = getComputedStyle(rootEl);
    return {
      accentVar: cs.getPropertyValue('--clt-accent').trim(),
      fontVar: cs.getPropertyValue('--clt-font-display'),
      htmlFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
      leftRail: Boolean(document.querySelector('.rail-left')),
      rails: document.querySelector('.clt-main')?.getAttribute('data-rails'),
      badgeFps: document.querySelector('.tb-badge-fps')?.textContent,
      scanOpacity: getComputedStyle(document.querySelector('.clt-scanlines')).opacity,
      matrixSlots: window.__CLT_HUD__.renderer.slots.length,
    };
  });
  assert.equal(dom.accentVar, '#40ccf2');
  assert.match(dom.fontVar, /Orbitron/);
  assert.ok(dom.htmlFont > 18, `font scale applied to rem base (${dom.htmlFont})`);
  assert.equal(dom.leftRail, false);
  assert.equal(dom.rails, 'right');
  assert.match(dom.badgeFps, /30 FPS/);
  await page.evaluate(() => window.__CLT_HUD__.clearHover());
  await page.waitForTimeout(200);
  await screenshot(page, '05-wallpaper-custom-props.png');

  // Custom rules JSON generates a real rule alert from simulated CPU load.
  const customRule = [{
    id: 'e2e-cpu-any', name: 'CPU ANY // E2E', enabled: true,
    when: { type: 'metric', metric: 'cpu.load', op: 'gt', value: 1, forMs: 0 },
    target: 'auto', then: { pulse: 0.9, elevate: 0.6, holdMs: 4000, pinMs: 4000, alert: 'warning' }, cooldownMs: 2000,
  }];
  await page.evaluate((rule) => window.__CLT_WE__.setProps({ rules_json: JSON.stringify(rule) }), customRule);
  await page.waitForTimeout(2400);
  const ruleInfo = await page.evaluate(() => {
    const h = window.__CLT_HUD__;
    return { triggers: h.getUi().config.triggers.length, name: h.getUi().config.triggers[0]?.name, rules: h.store.all().filter((e) => e.origin === 'rule').map((e) => ({ title: e.title, severity: e.severity, slotId: e.slotId })), systemUnread: h.getUi().slots.find((s) => s.id === 'system')?.unread, cpuUnread: h.getUi().slots.find((s) => s.id === 'cpu')?.unread };
  });
  assert.equal(ruleInfo.triggers, 1);
  assert.equal(ruleInfo.name, 'CPU ANY // E2E');
  assert.ok(ruleInfo.rules.length >= 1, 'rule alert stored');
  assert.equal(ruleInfo.rules[0].title, 'CPU ANY // E2E');
  assert.ok(ruleInfo.systemUnread >= 1 || ruleInfo.cpuUnread >= 1, 'alert contributes unread to rule slot(s)');
  const langAfter = await page.evaluate(() => ({ cpuLabel: window.__CLT_HUD__.getUi().slots.find((s) => s.id === 'cpu')?.label, srcMode: window.__CLT_HUD__.getUi().config.companion }));
  assert.ok(langAfter.cpuLabel);

  // Custom slots JSON overrides the pack; labels, keywords and filters are honoured.
  const customSlots = await page.evaluate(() => {
    const slots = JSON.parse(JSON.stringify(window.__CLT_HUD__.getUi().config.slots.slice(0, 14)));
    slots[0] = { id: 'myim', label: 'MY IM', short: 'MYIM', enabled: true, sourceType: 'bucket', bucket: 'im', group: 'signal', keywords: ['微信'], regex: '', flowTarget: 'core', colorOverride: 'accent' };
    return slots;
  });
  await page.evaluate((slots) => window.__CLT_WE__.setProps({ slot_count: 12, slots_json: JSON.stringify(slots) }), customSlots);
  await page.waitForTimeout(700);
  const cslot = await page.evaluate(() => { const u = window.__CLT_HUD__.getUi(); return { count: u.slots.length, s0: { id: u.slots[0].id, label: u.slots[0].label, source: u.slots[0].sourceKey, keywords: u.slots[0].keywords, color: u.slots[0].colorOverride } }; });
  assert.equal(cslot.count, 12);
  assert.deepEqual(cslot.s0, { id: 'myim', label: 'MY IM', source: 'im', keywords: ['微信'], color: 'accent' });

  // Invalid JSON degrades safely with an in-HUD toast, never alert().
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });
  await page.evaluate(() => window.__CLT_WE__.setProps({ slots_json: '{broken', rules_json: '[broken' }));
  await page.waitForTimeout(650);
  const bad = await page.evaluate(() => ({ toast: window.__CLT_HUD__.getUi().toast?.text, slots: window.__CLT_HUD__.getUi().slots.length, triggers: window.__CLT_HUD__.getUi().config.triggers.length, s0: window.__CLT_HUD__.getUi().slots[0].label }));
  assert.match(bad.toast ?? '', /无效/);
  assert.equal(bad.slots, 12, 'invalid slots JSON falls back to the 12-slot pack');
  assert.equal(bad.s0, '通知', 'invalid custom slots fall back to the active signal pack');
  assert.equal(bad.triggers, 4, 'invalid triggers JSON falls back to built-in threshold rules');
  assert.equal(dialogs.length, 0, 'no native dialogs');
  assert.equal(offline.errors.length, 0, offline.errors.join('\n'));
});

await offline.context.close();

await step('Architecture themes: eleven distinct structural layouts keep all instruments readable', async () => {
  const architecturePage = await newPage({ offline: true, viewport: { width: 2560, height: 1440 } });
  try {
    const p = architecturePage.page;
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    await p.waitForTimeout(700);
    const ids = ['orbital', 'command', 'bento', 'sidecar', 'cinema', 'cockpit', 'zenith', 'twinrack', 'spine', 'monolith', 'fiber'];
    const signatures = new Set();

    const readLayout = () => p.evaluate(() => {
      const round = (n) => Math.round(n);
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) };
      };
      const styleVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
      };
      const panels = [...document.querySelectorAll('.clt-panel')].map((el) => {
        const body = el.querySelector('.panel-body');
        return {
          cls: [...el.classList].find((c) => c.startsWith('panel-')) ?? 'panel',
          visible: styleVisible(el),
          box: box(el),
          overflow: el.scrollHeight - el.clientHeight,
          bodyOverflow: body ? body.scrollHeight - body.clientHeight : 0,
          title: el.querySelector('.panel-title')?.textContent ?? '',
        };
      });
      return {
        arch: document.querySelector('.clt-root')?.getAttribute('data-arch'),
        stage: box(document.querySelector('.hud-stage')),
        core: box(document.querySelector('.hud-core')),
        topbar: box(document.querySelector('.clt-topbar')),
        panels,
        rootOverflowX: document.documentElement.scrollWidth - window.innerWidth,
        rootOverflowY: document.documentElement.scrollHeight - window.innerHeight,
      };
    });

    for (let index = 0; index < ids.length; index++) {
      const id = ids[index];
      await p.evaluate((value) => window.__CLT_WE__.setProps({ layout_theme: value }), id);
      await p.waitForFunction((value) => (
        document.querySelector('.clt-root')?.getAttribute('data-arch') === value
        && window.__CLT_HUD__.getUi().config.appearance.architecture === value
      ), id, { timeout: 3000 });
      await p.waitForTimeout(320);
      const layout = await readLayout();
      assert.equal(layout.arch, id);
      const visible = layout.panels.filter((panel) => panel.visible);
      assert.equal(visible.length, 6, `${id} keeps all six instruments mounted and visible`);
      assert.equal(visible.every((panel) => panel.title.length > 0), true);
      assert.equal(layout.panels.every((panel) => panel.overflow <= 3), true, `${id} panel content fits: ${layout.panels.filter((panel) => panel.overflow > 3).map((panel) => `${panel.cls}:${panel.overflow}`).join(', ')}`);
      assert.equal(layout.rootOverflowX <= 1 && layout.rootOverflowY <= 1, true, `${id} does not overflow the viewport`);
      assert.ok(layout.stage && layout.stage.w > 300 && layout.stage.h > 350 && layout.stage.w <= 2560 && layout.stage.h <= 1440, `${id} stage stays on screen`);
      assert.ok(layout.core && layout.core.x >= 0 && layout.core.y >= 0 && layout.core.right <= 2560 && layout.core.bottom <= 1440, `${id} core content stays on screen`);
      const signature = JSON.stringify({
        stage: layout.stage,
        topbar: layout.topbar,
        panels: layout.panels.map((panel) => [panel.cls, panel.box]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      });
      assert.equal(signatures.has(signature), false, `${id} has a unique geometry`);
      signatures.add(signature);
      await screenshot(p, `22-architecture-${String(index + 1).padStart(2, '0')}-${id}.png`);
    }
    assert.equal(signatures.size, 11, 'eleven architecture themes produce eleven different structural layouts');

    // 11 — FIBER FIELD is the only theme that activates the fibre renderer and
    // the signal-trace drawer. Capture a hot ember-palette burst and verify the
    // trace is present only here; the classic layouts must stay untouched.
    await p.evaluate(() => window.__CLT_WE__.setProps({ layout_theme: 'fiber', theme: 'ember' }));
    await p.waitForFunction(() => (
      document.querySelector('.clt-root')?.getAttribute('data-arch') === 'fiber'
      && window.__CLT_HUD__.getUi().config.appearance.architecture === 'fiber'
      && window.__CLT_HUD__.renderer.fiberDiagnostics().active
    ), null, { timeout: 3000 });
    await p.waitForTimeout(350);
    const fiberBed = await p.evaluate(() => {
      const d = window.__CLT_HUD__.renderer.fiberDiagnostics();
      return {
        ...d,
        panels: [...document.querySelectorAll('.clt-panel')].map((el) => ({
          bg: getComputedStyle(el).backgroundImage,
          border: getComputedStyle(el).borderTopColor,
        })),
        codeBadge: getComputedStyle(document.querySelector('.panel-code')).backgroundColor,
      };
    });
    assert.equal(fiberBed.active, true, 'FIBER FIELD activates its renderer');
    assert.equal(fiberBed.cacheReady, true, 'fibre bed cache is built');
    assert.ok(fiberBed.bundles >= 24, `real flow routes become fibre bundles (${fiberBed.bundles})`);
    assert.ok(fiberBed.strands >= fiberBed.bundles * 2, 'each route is drawn as a multi-strand bundle');
    assert.ok(fiberBed.beads > 100, `bead chains populate the fibre field (${fiberBed.beads})`);
    assert.ok(fiberBed.panels.every((panel) => panel.bg.includes('gradient')), 'all six panels use the glass instrument background');
    assert.notEqual(fiberBed.codeBadge, 'rgba(0, 0, 0, 0)', 'panel codes gain the instrument badge treatment');
    const fiberBurstBase = await p.evaluate(() => window.__CLT_HUD__.renderer.fiberDiagnostics());
    await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      for (const bucket of ['notification', 'im', 'mail', 'security', 'task', 'media']) {
        h.ingestEvent({
          id: `e2e-fiber-burst-${bucket}`,
          ts: Date.now(),
          bucket,
          app: 'E2E Fiber Probe',
          title: 'Synthetic fibre burst',
          body: 'Radial event burst visual capture',
          severity: 'critical',
          origin: 'sim',
        }, performance.now());
      }
    });
    await p.waitForFunction(
      (before) => window.__CLT_HUD__.renderer.fiberDiagnostics().burstFrames > before.burstFrames,
      fiberBurstBase,
      { timeout: 3000 },
    );
    await p.waitForTimeout(90);
    const fiberBurst = await p.evaluate(() => window.__CLT_HUD__.renderer.fiberDiagnostics());
    assert.ok(fiberBurst.spikes > fiberBurstBase.spikes, 'real slot pulses produce radial fibre bursts');
    await screenshot(p, '27-fiber-field.png');

    // A critical event that matches the default keyword rule drives the trace's
    // real source/sector/route chain and its rule chip in the drawer.
    await p.evaluate(() => {
      window.__CLT_HUD__.ingestEvent({
        id: 'e2e-fiber-trace-probe',
        ts: Date.now() + 5,
        bucket: 'notification',
        app: 'E2E Fiber Trace',
        title: 'Critical fibre trace probe',
        body: 'This event deliberately matches the built-in Critical rule',
        severity: 'critical',
        origin: 'sim',
      }, performance.now());
    });
    await p.waitForTimeout(350);
    await p.evaluate(() => window.__CLT_HUD__.openDrawer('notify'));
    await p.waitForSelector('.fiber-trace', { timeout: 3000 });
    const fiberTrace = await p.evaluate(() => ({
      nodes: [...document.querySelectorAll('.fiber-trace .ft-node')].map((el) => el.textContent),
      rules: [...document.querySelectorAll('.fiber-trace .ft-rule')].map((el) => el.textContent),
      matched: document.querySelectorAll('.fiber-trace .ft-rule.is-match').length,
      heading: document.querySelector('.fiber-trace-head')?.textContent ?? '',
    }));
    assert.equal(fiberTrace.nodes.length, 4, 'trace shows source, filter, sector and route');
    assert.ok(fiberTrace.nodes.every((text) => text && text.length > 0));
    assert.ok(fiberTrace.matched >= 1, `matching rule is highlighted (${fiberTrace.rules.join(' | ')})`);
    assert.match(fiberTrace.heading, /TRACE/);
    await screenshot(p, '28-fiber-trace.png');
    await p.evaluate(() => window.__CLT_HUD__.closeDrawer());

    await p.evaluate(() => window.__CLT_WE__.setProps({ layout_theme: 'orbital', theme: 'silver' }));
    await p.waitForFunction(() => (
      document.querySelector('.clt-root')?.getAttribute('data-arch') === 'orbital'
      && !window.__CLT_HUD__.renderer.fiberDiagnostics().active
    ), null, { timeout: 3000 });
    await p.evaluate(() => window.__CLT_HUD__.openDrawer('notify'));
    await p.waitForSelector('.clt-drawer', { timeout: 3000 });
    await p.waitForTimeout(160);
    assert.equal(await p.locator('.fiber-trace').count(), 0, 'classic themes never render the fibre trace');
    await p.evaluate(() => window.__CLT_HUD__.closeDrawer());

    // The vertical command spine must keep its global controls clickable.
    await p.evaluate(() => window.__CLT_WE__.setProps({ layout_theme: 'spine' }));
    await p.waitForFunction(() => document.querySelector('.clt-root')?.getAttribute('data-arch') === 'spine', null, { timeout: 3000 });
    await p.waitForTimeout(250);
    const dndButton = p.locator('.tb-btn').first();
    await dndButton.click();
    await p.waitForTimeout(180);
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.getUi().dndActive), true, 'spine architecture keeps DND reachable');
    await dndButton.click();
    await p.waitForTimeout(150);
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.getUi().dndActive), false);

    // All eleven layouts must also fit common 1080p desktops without clipping.
    await p.setViewportSize({ width: 1920, height: 1080 });
    await p.waitForTimeout(350);
    for (const id of ids) {
      await p.evaluate((value) => window.__CLT_WE__.setProps({ layout_theme: value }), id);
      await p.waitForFunction((value) => document.querySelector('.clt-root')?.getAttribute('data-arch') === value, id, { timeout: 3000 });
      await p.waitForTimeout(180);
      const layout = await readLayout();
      const bad = layout.panels.filter((panel) => panel.overflow > 4);
      assert.equal(bad.length, 0, `${id} fits 1920×1080: ${bad.map((panel) => `${panel.cls}:${panel.overflow}`).join(', ')}`);
      assert.equal(layout.rootOverflowX <= 1 && layout.rootOverflowY <= 1, true, `${id} 1080p viewport overflow`);
    }
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.diagnostics().errors), 0);
    assert.equal(architecturePage.errors.length, 0, architecturePage.errors.join('\n'));
  } finally {
    await architecturePage.context.close();
  }
});

await step('Native Wallpaper Engine API path (no shim): top-level listeners, applyUserProperties, media, real pause', async () => {
  const init = () => {
    const listeners = {};
    window.__weFake = { listeners, rafCalls: 0, audioCalls: 0 };
    window.wallpaperRegisterAudioListener = (cb) => { listeners.audio = cb; };
    window.wallpaperRegisterMediaStatusListener = (cb) => { listeners.status = cb; };
    window.wallpaperRegisterMediaPropertiesListener = (cb) => { listeners.properties = cb; };
    window.wallpaperRegisterMediaThumbnailListener = (cb) => { listeners.thumbnail = cb; };
    window.wallpaperRegisterMediaPlaybackListener = (cb) => { listeners.playback = cb; };
    window.wallpaperRegisterMediaTimelineListener = (cb) => { listeners.timeline = cb; };
    window.wallpaperMediaIntegration = { PLAYBACK_PLAYING: 1, PLAYBACK_PAUSED: 2, PLAYBACK_STOPPED: 0 };
    const origRaf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => origRaf((t) => { window.__weFake.rafCalls += 1; return cb(t); });
  };
  const native = await newPage({ offline: true, init });
  const p = native.page;
  try {
    await p.goto(runtimeUrl);
    await p.waitForFunction(() => window.wallpaperPropertyListener && window.__weFake.listeners.audio && window.__weFake.listeners.timeline, null, { timeout: 12000 });
    await p.waitForTimeout(700);
    const boot = await p.evaluate(() => ({
      shim: typeof window.__CLT_WE__,
      debug: typeof window.__CLT_HUD__,
      listeners: Object.keys(window.__weFake.listeners).sort(),
      callbacks: Object.keys(window.wallpaperPropertyListener).sort(),
      raf: window.__weFake.rafCalls,
    }));
    assert.equal(boot.shim, 'undefined', 'no shim installed when WE APIs exist');
    assert.equal(boot.debug, 'undefined', 'no debug global needed in WE mode');
    assert.deepEqual(boot.listeners, ['audio', 'playback', 'properties', 'status', 'thumbnail', 'timeline']);
    assert.deepEqual(boot.callbacks, ['applyGeneralProperties', 'applyUserProperties', 'setPaused']);
    assert.ok(boot.raf > 3);

    // Property application + language switch happen in real time.
    await p.evaluate(() => {
      window.wallpaperPropertyListener.applyGeneralProperties({ fps: 30, language: 'en-us' });
      window.wallpaperPropertyListener.applyUserProperties({
        theme: { value: 'gold' }, slot_count: { value: 12 }, show_left_rail: { value: false },
        show_media: { value: true }, font_display: { value: 'Orbitron' }, motion_level: { value: 'calm' },
        audio_reactivity: { value: 1.2 },
      });
    });
    await p.waitForTimeout(700);
    const dom = await p.evaluate(() => ({
      titles: [...document.querySelectorAll('.panel-title')].map((e) => e.textContent),
      slots: document.querySelector('.sf-note-tl')?.innerText ?? '',
      badge: document.querySelector('.tb-badge')?.innerText ?? '',
      leftRail: Boolean(document.querySelector('.rail-left')),
      accent: getComputedStyle(document.querySelector('.clt-root')).getPropertyValue('--clt-accent').trim(),
      footerLocal: document.querySelector('.ft-left')?.innerText ?? '',
    }));
    assert.equal(dom.titles.includes('CORE TELEMETRY'), false, 'left rail was hidden by show_left_rail=false');
    assert.ok(dom.titles.includes('NETWORK FLOW'), `English labels from applyGeneralProperties: ${dom.titles.join(' / ')}`);
    assert.ok(dom.titles.includes('SIGNAL FEED'));
    assert.match(dom.slots, /SLOTS \/\/ 12/);
    assert.match(dom.badge, /30 FPS/);
    assert.equal(dom.leftRail, false);
    assert.equal(dom.accent, '#e5bd70');
    // More than zh/en: WE language changes update live wallpapers, and an
    // unsupported WE language falls back to English.
    const languageChecks = [
      { code: 'ja-jp', expected: localePacks.ja.ui.network_flow, key: 'network_flow' },
      { code: 'de-de', expected: localePacks.de.ui.signal_feed, key: 'signal_feed' },
      { code: 'ru-ru', expected: localePacks.ru.ui.network_flow, key: 'network_flow' },
      { code: 'ar-sa', expected: 'NETWORK FLOW', key: 'network_flow' },
    ];
    for (const check of languageChecks) {
      await p.evaluate((language) => window.wallpaperPropertyListener.applyGeneralProperties({ language }), check.code);
      await p.waitForTimeout(220);
      const localizedTitles = await p.evaluate(() => [...document.querySelectorAll('.panel-title')].map((e) => e.textContent));
      assert.ok(
        localizedTitles.includes(check.expected),
        `${check.code} sample label (${check.key}) updated through applyGeneralProperties: ${localizedTitles.join(' / ')}`,
      );
    }
    await p.evaluate(() => window.wallpaperPropertyListener.applyGeneralProperties({ language: 'en-us' }));
    await p.waitForTimeout(180);
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw0Y5QAAAABJRU5ErkJggg==';
    await p.evaluate((thumb) => {
      const l = window.__weFake.listeners;
      l.status({ enabled: true });
      l.properties({ title: 'Native Aurora', artist: 'WE Media', subTitle: '', albumTitle: 'Live Album', albumArtist: '', genres: '', contentType: 'music' });
      l.thumbnail({ thumbnail: thumb, primaryColor: '#123456', secondaryColor: '#0a0b0c', tertiaryColor: '#9bcfeb', textColor: '#ffffff', highContrastColor: '#ffffff' });
      l.playback({ state: window.wallpaperMediaIntegration.PLAYBACK_PLAYING });
      l.timeline({ position: 30, duration: 210 });
      const arr = new Array(128).fill(0).map((_, i) => (i < 8 || (i >= 64 && i < 72)) ? 0.8 : 0.08);
      window.__weFake.audioCalls += 1;
      l.audio(arr);
    }, png);
    await p.waitForTimeout(600);
    const media = await p.evaluate(() => ({
      title: document.querySelector('.media-title')?.textContent,
      artist: document.querySelector('.media-artist')?.textContent,
      hasCover: document.querySelector('img.media-cover')?.getAttribute('src')?.startsWith('data:image/png') ?? false,
      state: document.querySelector('.panel-media .panel-badge')?.textContent,
    }));
    assert.equal(media.title, 'Native Aurora');
    assert.equal(media.artist, 'WE Media');
    assert.equal(media.hasCover, true);
    assert.match(media.state ?? '', /PLAYING/);
    await screenshot(p, '06-native-we-bridge.png');

    // Pause must cancel every rAF, freeze canvas + clock and keep them frozen.
    await p.evaluate(() => window.wallpaperPropertyListener.setPaused(true));
    await p.waitForTimeout(350);
    const paused1 = await p.evaluate(() => ({
      raf: window.__weFake.rafCalls,
      clock: document.querySelector('.core-time')?.innerText ?? '',
      canvas: document.querySelector('.hud-canvas').toDataURL(),
    }));
    await p.waitForTimeout(900);
    const paused2 = await p.evaluate(() => ({
      raf: window.__weFake.rafCalls,
      clock: document.querySelector('.core-time')?.innerText ?? '',
      canvas: document.querySelector('.hud-canvas').toDataURL(),
    }));
    assert.equal(paused2.raf, paused1.raf, 'no rAF callback executes while paused');
    assert.equal(paused2.canvas, paused1.canvas, 'canvas pixels stay frozen while paused');
    assert.equal(paused2.clock, paused1.clock, 'DOM clock stops while paused');
    await p.evaluate(() => window.wallpaperPropertyListener.setPaused(false));
    await p.waitForTimeout(550);
    const resumed = await p.evaluate(() => ({ raf: window.__weFake.rafCalls }));
    assert.ok(resumed.raf > paused2.raf + 5, 'rAF resumes after setPaused(false)');

    // Clock and footer module switches.
    await p.evaluate(() => window.wallpaperPropertyListener.applyUserProperties({ show_clock: { value: false }, show_footer: { value: false } }));
    await p.waitForTimeout(450);
    const hidden = await p.evaluate(() => ({ clock: Boolean(document.querySelector('.core-time')), emblem: Boolean(document.querySelector('.core-emblem')), footer: Boolean(document.querySelector('.clt-footer')) }));
    assert.equal(hidden.clock, false);
    assert.equal(hidden.emblem, true);
    assert.equal(hidden.footer, false);
    assert.equal(native.errors.length, 0, native.errors.join('\n'));
  } finally {
    await native.context.close();
  }
});

await step('FPS limiter, performance tiers and static mode throttle the single rAF budget', async () => {
  const fpsPage = await newPage({ offline: true, locale: 'en-US' });
  try {
    const p = fpsPage.page;
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    const measure = async (ms = 1000) => p.evaluate(async (duration) => {
      const h = window.__CLT_HUD__;
      const a = h.diagnostics();
      const t0 = performance.now();
      await new Promise((r) => setTimeout(r, duration));
      const b = h.diagnostics();
      return { dt: (performance.now() - t0) / 1000, ticks: b.frameTicks - a.frameTicks, draws: b.draws - a.draws, scopeDraws: b.scopeDraws - a.scopeDraws, eff: b.effectiveFps };
    }, ms);
    await p.evaluate(() => window.__CLT_WE__.applyGeneralProperties({ fps: 20 }));
    await p.waitForTimeout(300);
    let m = await measure(1000);
    assert.equal(m.eff, 20);
    assert.ok(m.ticks >= 15 && m.ticks <= 24, `≈20 FPS at WE limit 20 (got ${m.ticks})`);
    await p.evaluate(() => window.__CLT_WE__.applyGeneralProperties({ fps: 60 }));
    await p.waitForTimeout(250);
    m = await measure(800);
    assert.equal(m.eff, 60);
    assert.ok(m.ticks >= 40, `≈60 FPS at quality/balanced with WE limit 60 (got ${m.ticks})`);
    await p.evaluate(() => window.__CLT_WE__.setProps({ performance_tier: 'eco' }));
    await p.waitForTimeout(250);
    m = await measure(1000);
    assert.equal(m.eff, 30);
    assert.ok(m.ticks >= 24 && m.ticks <= 34, `≈30 FPS with eco cap (got ${m.ticks})`);
    await p.evaluate(() => window.__CLT_WE__.setProps({ performance_tier: 'quality', motion_level: 'static' }));
    await p.waitForTimeout(350);
    m = await measure(1000);
    assert.equal(m.eff, 15);
    assert.ok(m.ticks >= 10 && m.ticks <= 19, `≈15 ticks with static mode (got ${m.ticks})`);
    assert.ok(m.draws <= m.ticks, 'static mode skips drawing on unchanged frames');
    assert.ok(m.scopeDraws <= m.ticks, 'static mode also stops oscilloscope redraws on unchanged frames');
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.diagnostics().errors), 0);
  } finally {
    await fpsPage.context.close();
  }
});

await step('Responsive layout: 1920×1080, 3440×1440 ultrawide, 1080×1920 portrait and DPR-2 CSS-pixel canvas', async () => {
  const layouts = [
    { name: '08-wallpaper-1080p.png', w: 1920, h: 1080, shot: true, rails: true },
    { name: '09-wallpaper-ultrawide.png', w: 3440, h: 1440, shot: true, rails: true },
    { name: '10-wallpaper-portrait.png', w: 1080, h: 1920, shot: true, rails: true },
  ];
  for (const l of layouts) {
    const ctxPage = await newPage({ offline: true, viewport: { width: l.w, height: l.h } });
    try {
      const p = ctxPage.page;
      await p.goto(runtimeUrl);
      await waitRuntime(p);
      await p.waitForTimeout(2600);
      const box = await p.evaluate(() => {
        const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
        const rails = [...document.querySelectorAll('.rail')].map((el) => ({ sel: el.className, scrollH: el.scrollHeight, clientH: el.clientHeight }));
        const hostPanel = document.querySelector('.panel-host');
        const host = hostPanel ? {
          visible: getComputedStyle(hostPanel).display !== 'none' && hostPanel.getBoundingClientRect().height > 0,
          cells: [...hostPanel.querySelectorAll('.host-cell')].map((cell) => {
            const label = cell.querySelector('.host-label');
            const value = cell.querySelector('.host-value');
            return {
              label: label?.textContent ?? '',
              value: value?.textContent ?? '',
              wide: cell.classList.contains('is-wide'),
              labelClipped: label ? label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1 : false,
              valueClipped: value ? value.scrollWidth > value.clientWidth + 1 || value.scrollHeight > value.clientHeight + 1 : false,
            };
          }),
        } : null;
        return {
          iw: innerWidth, ih: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
          stage: rect('.hud-stage'), top: rect('.clt-topbar'), footer: rect('.clt-footer'), left: rect('.rail-left'), right: rect('.rail-right'),
          canvas: rect('.hud-canvas'), rails,
          core: rect('.hud-core'), titles: [...document.querySelectorAll('.panel-title')].map((e) => e.textContent),
          host,
          errors: window.__CLT_HUD__.diagnostics().errors,
        };
      });
      const fontAudit = await visibleFontOffenders(p);
      assertFontFloor(fontAudit, `runtime ${l.w}×${l.h}`);
      const canvasFonts = await p.evaluate(() => window.__CLT_HUD__.diagnostics().canvasTypography);
      assert.ok(canvasFonts, 'Canvas typography diagnostics are available');
      for (const key of ['code', 'label', 'value', 'scale']) {
        assert.ok(canvasFonts[key] >= 12, `Canvas ${key} label is ${canvasFonts[key]} px at ${l.w}×${l.h}; must be >= 12`);
      }
      assert.ok(box.sw <= l.w + 1, `no horizontal overflow at ${l.w}×${l.h} (scrollWidth ${box.sw})`);
      assert.ok(box.sh <= l.h + 1, `no vertical overflow at ${l.w}×${l.h} (scrollHeight ${box.sh})`);
      assert.ok(box.stage && box.stage.w > 100 && box.stage.h > 100, 'HUD stage has usable size');
      assert.ok(box.stage.x >= -1 && box.stage.right <= l.w + 1 && box.stage.y >= -1 && box.stage.bottom <= l.h + 1, 'stage inside viewport');
      assert.ok(box.core && box.core.x >= 0 && box.core.right <= l.w + 1 && box.core.y >= 0 && box.core.bottom <= l.h + 1, 'core overlay inside viewport');
      assert.ok(box.canvas.w > 100 && box.canvas.h > 100);
      if (l.rails) {
        assert.ok(box.left && box.right, 'both rails render for this layout');
        assert.ok(box.left.x >= -1 && box.left.right <= l.w + 1, 'left rail inside viewport');
        assert.ok(box.right.x >= -1 && box.right.right <= l.w + 1, 'right rail inside viewport');
        assert.ok(box.footer && box.footer.bottom <= l.h + 1, 'footer inside viewport');
        assert.equal(box.errors, 0);
        for (const rail of box.rails) {
          assert.ok(rail.scrollH <= rail.clientH + 2, `rail content fits at ${l.w}×${l.h} (${rail.sel}: ${rail.scrollH} > ${rail.clientH})`);
        }
        if (l.w === 1080) {
          assert.equal(box.host?.visible ?? false, false, 'host detail panel yields in the compact portrait layout');
        } else {
          assert.equal(box.host?.visible, true, 'host detail panel is visible in desktop layouts');
          assert.equal(box.host.cells.length, 9, 'host detail panel renders all captured identity fields');
          assert.equal(box.host.cells.filter((cell) => cell.wide).length, 3, 'OS, CPU model and GPU get full-width rows');
          assert.ok(box.host.cells.some((cell) => cell.label === '处理器'), 'CPU model row is present');
          assert.ok(box.host.cells.some((cell) => cell.label === '显卡' && cell.value.includes('VRAM')), 'GPU row includes VRAM when reported');
          assert.ok(box.host.cells.every((cell) => cell.value && !cell.valueClipped && !cell.labelClipped), 'host labels and values are not clipped');
        }
      }
      if (l.shot) await screenshot(p, l.name);
      if (l.w === 1080) {
        assert.equal(box.titles.includes('CORE TELEMETRY'), false);
        assert.ok(box.titles.includes('核心遥测'));
      }
    } finally {
      await ctxPage.context.close();
    }
  }
  // DPR 2: canvas backing resolution stays in CSS pixels (Wallpaper Engine High Performance semantics).
  const hidpi = await newPage({ offline: true, viewport: { width: 1280, height: 720 }, dpr: 2 });
  try {
    const p = hidpi.page;
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    const d = await p.evaluate(() => {
      const c = document.querySelector('.hud-canvas');
      const r = c.getBoundingClientRect();
      const h = window.__CLT_HUD__;
      return { dpr: window.devicePixelRatio, cw: c.width, ch: c.height, rw: Math.round(r.width), rh: Math.round(r.height), errors: h.diagnostics().errors, cacheW: h.renderer.cacheHalf * 2 };
    });
    assert.equal(d.dpr, 2);
    assert.equal(d.cw, d.rw, 'canvas width uses CSS pixels, not devicePixelRatio');
    assert.equal(d.ch, d.rh, 'canvas height uses CSS pixels, not devicePixelRatio');
    assert.ok(d.cacheW > 100, 'offscreen caches sized from CSS-pixel layout');
    assert.equal(d.errors, 0);
  } finally {
    await hidpi.context.close();
  }
});

await step('Typography floor: 64 dense slots, 0.8 interface scale, English UI, Studio narrow + 1:1 preview all >= 12 px', async () => {
  // Runtime: the two worst typography cases at once (dense ring + smallest
  // interface scale) and English labels, which are usually the widest.
  const dense = await newPage({ offline: true, viewport: { width: 1920, height: 1080 } });
  try {
    const p = dense.page;
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    await p.evaluate(() => {
      window.__CLT_WE__.applyGeneralProperties({ language: 'en-us' });
      window.__CLT_WE__.setProps({ font_scale: 0.80, slot_count: 64 });
    });
    await p.waitForTimeout(900);
    assertFontFloor(await visibleFontOffenders(p), 'runtime 64 slots / 0.8 scale / EN');
    const denseCanvas = await p.evaluate(() => window.__CLT_HUD__.diagnostics().canvasTypography);
    assert.equal(denseCanvas.mode, 'compact', '64 slots use index-only Canvas labels');
    for (const key of ['code', 'label', 'value', 'scale']) assert.ok(denseCanvas[key] >= 12, `Canvas ${key} >= 12 px at 64 slots`);
    await screenshot(p, '17-typography-64-slot-en.png');

    await p.evaluate(() => window.__CLT_WE__.setProps({ slot_count: 36 }));
    await p.waitForTimeout(650);
    const midCanvas = await p.evaluate(() => window.__CLT_HUD__.diagnostics().canvasTypography);
    assert.equal(midCanvas.mode, 'single', '36 slots use the adaptive single-line label mode');
    for (const key of ['code', 'label', 'value', 'scale']) assert.ok(midCanvas[key] >= 12, `Canvas ${key} >= 12 px at 36 slots`);
    await p.evaluate(() => window.__CLT_HUD__.openDrawer('notify'));
    await p.waitForTimeout(220);
    assertFontFloor(await visibleFontOffenders(p), 'runtime EN drawer at 0.8 scale');
    await p.evaluate(() => window.__CLT_HUD__.closeDrawer());

    // The largest supported interface scale curates secondary panels instead
    // of clipping the bottom of a rail (verified on the tight 1080p layout).
    await p.evaluate(() => window.__CLT_WE__.setProps({ font_scale: 1.25, slot_count: 24 }));
    await p.waitForTimeout(600);
    const xl = await p.evaluate(() => {
      const root = document.querySelector('.clt-root');
      const shown = (sel) => { const el = document.querySelector(sel); return !!el && getComputedStyle(el).display !== 'none'; };
      return {
        tier: root?.getAttribute('data-font-tier'),
        overflow: [...document.querySelectorAll('.rail')].map((el) => el.scrollHeight - el.clientHeight),
        host: shown('.panel-host'),
        media: shown('.panel-media'),
      };
    });
    assert.equal(xl.tier, 'xl');
    assert.equal(xl.host, false, 'host panel yields at >=1.19 interface scale');
    assert.equal(xl.media, false, 'media panel yields at >=1.19 interface scale');
    assert.ok(xl.overflow.every((n) => n <= 1), `rails fit at 1.25 scale: overflow ${xl.overflow.join('/')}`);
    assertFontFloor(await visibleFontOffenders(p), 'runtime at 1.25 scale');

    // All twelve languages at the default scale/layout: the longest UI
    // translations still have to fit the two rails, keep the document inside
    // the viewport and keep every visible glyph >= 12px.
    await p.evaluate(() => window.__CLT_WE__.setProps({ font_scale: 1, slot_count: 24 }));
    await p.waitForTimeout(450);
    const allLanguageChecks = [
      { code: 'en-us', expected: 'NETWORK FLOW' },
      { code: 'zh-chs', expected: '网络流量' },
      { code: 'ru-ru', expected: localePacks.ru.ui.network_flow },
      { code: 'es-es', expected: localePacks.es.ui.network_flow },
      { code: 'pt-br', expected: localePacks.pt.ui.network_flow },
      { code: 'de-de', expected: localePacks.de.ui.network_flow },
      { code: 'ja-jp', expected: localePacks.ja.ui.network_flow },
      { code: 'fr-fr', expected: localePacks.fr.ui.network_flow },
      { code: 'pl-pl', expected: localePacks.pl.ui.network_flow },
      { code: 'ko-kr', expected: localePacks.ko.ui.network_flow },
      { code: 'tr-tr', expected: localePacks.tr.ui.network_flow },
      { code: 'zh-cht', expected: localePacks['zh-tw'].ui.network_flow },
    ];
    for (const check of allLanguageChecks) {
      await p.evaluate((language) => window.__CLT_WE__.applyGeneralProperties({ language }), check.code);
      await p.waitForTimeout(180);
      const layout = await p.evaluate(() => {
        const root = document.querySelector('.clt-root');
        return {
          titles: [...document.querySelectorAll('.panel-title')].map((el) => el.textContent),
          railOverflow: [...document.querySelectorAll('.rail')]
            .filter((el) => getComputedStyle(el).display !== 'none')
            .map((el) => el.scrollHeight - el.clientHeight),
          docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
          rootOverflowX: root ? root.scrollWidth - root.clientWidth : 0,
          panels: document.querySelectorAll('.clt-panel').length,
          signalRows: document.querySelectorAll('.sig-row').length,
        };
      });
      assert.ok(layout.titles.includes(check.expected), `${check.code}: network panel uses localized label ${check.expected}`);
      assert.equal(layout.panels >= 6, true, `${check.code}: instruments remain visible`);
      assert.equal(layout.signalRows, 5, `${check.code}: the five visible signal rows fit with localized masking indicators`);
      assert.ok(layout.railOverflow.every((n) => n <= 1), `${check.code}: rails fit 1080p, overflow ${layout.railOverflow.join('/')}`);
      assert.ok(layout.docOverflowX <= 1, `${check.code}: document has no horizontal overflow`);
      assert.ok(layout.rootOverflowX <= 1, `${check.code}: HUD root has no horizontal overflow`);
      assertFontFloor(await visibleFontOffenders(p), `runtime ${check.code} at 1080p`);
    }
  } finally {
    await dense.context.close();
  }

  // Cold boot with a Japanese navigator locale: proves browser detection and
  // gives the docs a clean capture whose sample feed was Japanese from birth.
  const jaPreview = await newPage({ offline: true, viewport: { width: 1920, height: 1080 }, locale: 'ja-JP' });
  try {
    const jp = jaPreview.page;
    await jp.goto(runtimeUrl);
    await waitRuntime(jp);
    const jaUi = await jp.evaluate(() => ({
      lang: window.__CLT_HUD__.getUi().lang,
      htmlLang: document.querySelector('.clt-root')?.getAttribute('lang'),
      titles: [...document.querySelectorAll('.panel-title')].map((el) => el.textContent),
      rows: document.querySelectorAll('.sig-row').length,
    }));
    assert.equal(jaUi.lang, 'ja', 'navigator.language ja-JP selects Japanese in browser preview');
    assert.equal(jaUi.htmlLang, 'ja-JP', 'HUD root exposes the active BCP-47 language for font fallback and accessibility');
    assert.ok(jaUi.titles.includes(localePacks.ja.ui.network_flow), 'cold-boot Japanese HUD is localized');
    assert.equal(jaUi.rows, 5, 'cold-boot Japanese feed fills all five rows');
    assertFontFloor(await visibleFontOffenders(jp), 'runtime cold-boot ja-JP');
    await screenshot(jp, '23-localization-ja.png');
  } finally {
    await jaPreview.context.close();
  }

  // Studio at the narrow two-pane width where the source library and sector
  // map need to stack, then the 1:1 preview mode that removes the thumbnail
  // transform entirely.
  const narrow = await newPage({ viewport: { width: 1200, height: 800 } });
  try {
    const p = narrow.page;
    await p.goto(studioUrl(serverPort));
    await p.waitForSelector('.pv-status.is-ready', { timeout: 25000 });
    for (let i = 0; i < 5; i++) {
      await p.locator('.st-tab').nth(i).click();
      await p.waitForTimeout(320);
      assertFontFloor(await visibleFontOffenders(p), `Studio 1200×800 tab ${i + 1}`);
      if (i === 1) {
        const svgText = await p.evaluate(() => [...document.querySelectorAll('.sector-map text')].map((el) => {
          const m = el.getScreenCTM();
          return parseFloat(getComputedStyle(el).fontSize) * (m ? Math.hypot(m.a, m.b) : 1);
        }));
        assert.ok(svgText.length >= 10, 'sector map shows labels');
        assert.ok(Math.min(...svgText) >= 12, `sector-map text renders at ${Math.min(...svgText).toFixed(2)} px; must be >= 12`);
      }
    }
    const tabOverflow = await p.evaluate(() => [...document.querySelectorAll('.st-tab')]
      .map((el) => ({ text: el.innerText.replace(/\s+/g, ' '), w: el.clientWidth, sw: el.scrollWidth }))
      .filter((t) => t.sw > t.w + 1));
    assert.deepEqual(tabOverflow, [], 'no Studio tab caption is clipped at 1200 px');
    await p.locator('.st-tab').nth(1).click();
    await p.waitForTimeout(300);
    await p.locator('.pv-toolbar-right .pv-reload[aria-pressed]').click();
    await p.waitForTimeout(400);
    const actual = await p.evaluate(() => {
      const v = document.querySelector('.pv-viewport');
      const f = document.querySelector('.pv-iframe');
      const cs = getComputedStyle(f);
      return { actual: v.classList.contains('is-actual'), transform: cs.transform, position: cs.position, sw: v.scrollWidth, cw: v.clientWidth };
    });
    assert.equal(actual.actual, true);
    assert.equal(actual.transform, 'none', '1:1 preview removes the scaling transform');
    assert.equal(actual.position, 'static');
    assert.ok(actual.sw > actual.cw, '1:1 preview is scrollable at native size');
    const frame = await waitFor(() => p.frames().find((f) => f.url().includes('/wallpaper/index.html')), 8000, '1:1 preview frame');
    await waitFor(() => frame.evaluate(() => window.__CLT_HUD__ && window.__CLT_HUD__.diagnostics().draws > 5), 10000, '1:1 preview runtime');
    assertFontFloor(await visibleFontOffenders(frame), 'Studio 1:1 preview runtime');
    await screenshot(p, '18-studio-1to1-1200.png');
    await p.locator('.pv-toolbar-right .pv-reload[aria-pressed]').click();
    await p.waitForTimeout(200);
    assert.equal(await p.locator('.pv-viewport.is-actual').count(), 0, 'preview returns to fit mode');
  } finally {
    await narrow.context.close();
  }
});

/* ------------------------------------------------------------------ */
/* Studio (authoring) tests                                            */
/* ------------------------------------------------------------------ */
const studio = await newPage({ viewport: { width: 2560, height: 1440 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
const sp = studio.page;
const sRequests = [];
sp.on('request', (r) => { if (/^https?:/i.test(r.url()) && !r.url().startsWith(`http://127.0.0.1:${serverPort}/`)) sRequests.push(r.url()); });
const sDialogs = [];
sp.on('dialog', (d) => { sDialogs.push(d.message()); d.dismiss(); });
async function previewFrame() {
  return waitFor(() => sp.frames().find((f) => f.url().includes('/wallpaper/index.html')), 8000, 'preview iframe');
}
async function previewCfg() {
  const frame = await previewFrame();
  return frame.evaluate(() => window.__CLT_HUD__.getUi().config);
}

await step('Preset Studio: live preview, tabs, no external network, no native dialogs', async () => {
  await sp.goto(studioUrl(serverPort));
  await sp.waitForSelector('.pv-status.is-ready', { timeout: 25000 });
  const frame = await previewFrame();
  await waitFor(() => frame.evaluate(() => window.__CLT_HUD__ && window.__CLT_HUD__.getUi().ready && window.__CLT_HUD__.getUi().snapshot.source === 'sim'), 10000, 'preview runtime ready');
  const tabs = await sp.locator('.st-tab .st-tab-text b').allInnerTexts();
  assert.deepEqual(tabs, ['外观', '槽位', '隐私', '规则', '数据与发布']);
  assert.equal((await sp.locator('.st-brand-name .st-version').innerText()).trim(), `v${appVersion}`, 'Studio shows the shared app version');
  assert.equal(sRequests.length, 0, `Studio/preview made no external requests: ${sRequests.join(', ')}`);
  const cfg = await previewCfg();
  assert.equal(cfg.appearance.theme, 'silver');
  assert.equal(cfg.slots.length, 24);
  await sp.waitForTimeout(600);
  await screenshot(sp, '11-studio-appearance.png');
});

await step('Studio slots: drag source → slot card, drag app source → sector map, reorder, inspector, live preview', async () => {
  await sp.locator('.st-tab').filter({ hasText: '槽位' }).click();
  await sp.waitForTimeout(350);
  // Metric source → GPU slot card (both visible near top of library, no search needed).
  const metricSrc = sp.locator('.src-card').filter({ hasText: '处理器负载' }).first();
  const gpuCard = sp.locator('.slot-card[data-slot-id="gpu"]');
  await metricSrc.scrollIntoViewIfNeeded();
  await gpuCard.scrollIntoViewIfNeeded();
  await metricSrc.dragTo(gpuCard);
  await sp.waitForTimeout(700);
  let cfg = await previewCfg();
  const gpuSlot = cfg.slots.find((s) => s.id === 'gpu');
  assert.equal(gpuSlot.sourceType, 'metric');
  assert.equal(gpuSlot.metric, 'cpu.load', 'drag from metric library bound CPU load to the GPU sector');
  assert.equal(gpuSlot.label, '处理器负载');

  // App / notification source → SVG sector map.
  await sp.locator('.lib-search input').fill('微信');
  await sp.waitForTimeout(200);
  const wechat = sp.locator('.src-card').filter({ hasText: '微信' }).first();
  const sector = sp.locator('path.sector-path[data-sector="5"]');
  await wechat.dragTo(sector);
  await sp.waitForTimeout(700);
  cfg = await previewCfg();
  const bound = cfg.slots[5];
  assert.equal(bound.label, '微信');
  assert.equal(bound.sourceType, 'bucket');
  assert.equal(bound.bucket, 'im');
  assert.deepEqual(bound.keywords, ['微信', 'WeChat']);
  assert.equal(bound.id, 'netup', 'binding changes source, not sector identity');
  await sp.locator('.lib-search input').fill('');
  await sp.waitForTimeout(250);
  // Clicking the sector map updates the inspector.
  await sp.locator('path.sector-path[data-sector="5"]').click();
  await sp.waitForTimeout(250);
  assert.match(await sp.locator('.slot-inspector .insp-code').innerText(), /SECTOR 06/);
  assert.equal(await sp.locator('.slot-inspector input[type=text]').first().inputValue(), '微信');
  await screenshot(sp, '12-studio-slots.png');
  // Reorder: drag slot 01 onto slot 02.
  await sp.locator('.slot-card[data-slot-id="cpu"]').scrollIntoViewIfNeeded();
  await sp.locator('.slot-card[data-slot-id="cpu"]').dragTo(sp.locator('.slot-card[data-slot-id="gpu"]'));
  await sp.waitForTimeout(650);
  cfg = await previewCfg();
  assert.equal(cfg.slots[0].id, 'gpu');
  assert.equal(cfg.slots[1].id, 'cpu');
  // Reset this workspace via reset button later; workspace state persists into next steps.
  // Keep notes about modified slots; DataTab reset tests will restore defaults.
  assert.equal(sDialogs.length, 0);
});

await step('Studio appearance/privacy/rules controls: theme, module toggle, masking, keyword chips, rule builder', async () => {
  // Reset to a clean default through data tab (two-click confirm) so expectations are deterministic.
  await sp.locator('.st-tab').filter({ hasText: '数据与发布' }).click();
  await sp.waitForTimeout(250);
  const resetBtn = sp.locator('.btn-row.top-gap .st-btn');
  await resetBtn.scrollIntoViewIfNeeded();
  await resetBtn.click();
  await sp.waitForTimeout(180);
  await resetBtn.click();
  await sp.waitForTimeout(800);
  let cfg = await previewCfg();
  assert.equal(cfg.meta.name, 'CLT // ORBITAL — Live HUD');
  assert.equal(cfg.appearance.theme, 'silver');
  assert.equal(cfg.slots.length, 24);

  // Appearance
  await sp.locator('.st-tab').filter({ hasText: '外观' }).click();
  await sp.waitForTimeout(250);
  assert.equal(await sp.locator('.arch-card').count(), 11, 'Studio offers eleven architecture cards');
  assert.equal(await sp.locator('.arch-glyph').count(), 11, 'each architecture card carries a structural glyph');
  await sp.locator('.arch-card').filter({ hasText: '矩阵舱室' }).click();
  await sp.waitForTimeout(450);
  cfg = await previewCfg();
  assert.equal(cfg.appearance.architecture, 'bento', 'clicking an architecture card updates the live preview config');
  const archFrame = await previewFrame();
  assert.equal(await archFrame.evaluate(() => document.querySelector('.clt-root')?.getAttribute('data-arch')), 'bento');
  assert.equal(await sp.locator('.arch-card.is-active').count(), 1);
  await sp.locator('.theme-card').filter({ hasText: '霜蓝' }).click();
  await sp.waitForTimeout(400);
  cfg = await previewCfg();
  assert.equal(cfg.appearance.theme, 'frost');
  assert.equal(cfg.appearance.colors.accent, '#63c9ff');
  const footerToggle = sp.locator('.ctl-toggle').filter({ hasText: '底部状态条' }).locator('button');
  await footerToggle.scrollIntoViewIfNeeded();
  await footerToggle.click();
  await sp.waitForTimeout(550);
  cfg = await previewCfg();
  assert.equal(cfg.appearance.modules.footer, false);
  const frame = await previewFrame();
  assert.equal(await frame.evaluate(() => Boolean(document.querySelector('.clt-footer'))), false);
  // Font family select
  const displaySelect = sp.locator('.ctl-select select').first();
  await displaySelect.selectOption('Orbitron');
  await sp.waitForTimeout(500);
  assert.equal((await previewCfg()).appearance.fonts.display, 'Orbitron');
  await screenshot(sp, '13-studio-appearance-frost.png');

  // Privacy tab
  await sp.locator('.st-tab').filter({ hasText: '隐私' }).click();
  await sp.waitForTimeout(250);
  await sp.locator('.seg button').filter({ hasText: '完全隐藏' }).first().click();
  await sp.waitForTimeout(350);
  assert.equal((await previewCfg()).privacy.maskNotifications, 'masked');
  const keywordInput = sp.locator('.ctl-chips').filter({ hasText: '始终打码的关键词' }).locator('input');
  await keywordInput.fill('项目代号');
  await keywordInput.press('Enter');
  await sp.waitForTimeout(400);
  assert.ok((await previewCfg()).privacy.redactKeywords.includes('项目代号'));
  const previewText = await frame.locator('.sig-row').allInnerTexts();
  if (previewText.length) assert.equal(previewText.some((s) => s.includes('lin.yu@example.com')), false, 'preview iframe reflects masked mode');

  // Rules tab: add rule via builder.
  await sp.locator('.st-tab').filter({ hasText: '规则' }).click();
  await sp.waitForTimeout(250);
  const ruleCountBefore = (await previewCfg()).triggers.length;
  await sp.locator('.st-sec-right .st-btn').filter({ hasText: '新增规则' }).click();
  await sp.waitForTimeout(250);
  const builder = sp.locator('.rule-builder');
  await builder.waitFor();
  await builder.locator('input[type=text]').first().fill('Studio E2E 规则');
  await builder.locator('.builder-head-actions .st-btn').filter({ hasText: '保存规则' }).click();
  await sp.waitForTimeout(700);
  cfg = await previewCfg();
  assert.equal(cfg.triggers.length, ruleCountBefore + 1);
  assert.equal(cfg.triggers[cfg.triggers.length - 1].name, 'Studio E2E 规则');
  assert.equal(await sp.locator('.rule-card').count(), ruleCountBefore + 1);
  // Open builder for screenshot, then cancel.
  await sp.locator('.rule-card').first().locator('.mini-btn').filter({ hasText: '编辑' }).click();
  await sp.waitForTimeout(300);
  await screenshot(sp, '14-studio-rule-builder.png');
  await sp.locator('.rule-builder .builder-head-actions .st-btn').filter({ hasText: '取消' }).click();
  assert.equal(sDialogs.length, 0);
});

await step('Studio data: presets, backups, JSON/YAML export, file import, copy, reload persistence', async () => {
  await sp.locator('.st-tab').filter({ hasText: '数据与发布' }).click();
  await sp.waitForTimeout(300);
  const supportLinks = await sp.locator('.support-link').evaluateAll((links) => links.map((link) => ({
    href: link.getAttribute('href'),
    target: link.getAttribute('target'),
    rel: link.getAttribute('rel'),
    text: link.textContent,
  })));
  assert.deepEqual(
    supportLinks.map((link) => link.href),
    ['https://buymeacoffee.com/gugugubear', 'https://ko-fi.com/gugugubear'],
    'Preset Studio exposes both optional support links',
  );
  for (const link of supportLinks) {
    assert.equal(link.target, '_blank');
    assert.match(link.rel ?? '', /noopener/);
    assert.match(link.text ?? '', /Buy Me a Coffee|Ko-fi/);
  }
  await sp.locator('.support-panel').scrollIntoViewIfNeeded();
  await sp.waitForTimeout(180);
  await screenshot(sp, '24-studio-support.png');
  await sp.locator('.btn-row .st-btn').filter({ hasText: '保存本地快照' }).first().click();
  await sp.waitForTimeout(350);
  assert.ok(await sp.locator('.backup-row').count() >= 1);
  // Export JSON
  const [dl] = await Promise.all([
    sp.waitForEvent('download'),
    sp.locator('.btn-row .st-btn').filter({ hasText: '导出 JSON' }).first().click(),
  ]);
  const exportPath = resolve(artifacts, 'studio-export.json');
  await dl.saveAs(exportPath);
  const exported = JSON.parse(readFileSync(exportPath, 'utf8'));
  assert.equal(exported.version, 1);
  assert.equal(exported.appearance.theme, 'frost');
  assert.equal(exported.appearance.architecture, 'bento');
  assert.equal(exported.appearance.modules.footer, false);
  assert.equal(exported.privacy.maskNotifications, 'masked');
  assert.ok(exported.privacy.redactKeywords.includes('项目代号'));
  assert.equal(exported.triggers.length, 5);
  assert.equal(exported.triggers[4].name, 'Studio E2E 规则');
  // Export YAML
  const [dly] = await Promise.all([
    sp.waitForEvent('download'),
    sp.locator('.btn-row .st-btn').filter({ hasText: '导出 YAML' }).first().click(),
  ]);
  const yamlPath = resolve(artifacts, 'studio-export.yaml');
  await dly.saveAs(yamlPath);
  const yamlText = readFileSync(yamlPath, 'utf8');
  assert.match(yamlText, /^version: 1/m);
  assert.match(yamlText, /Studio E2E 规则/);

  // Built-in full preset
  await sp.locator('.preset-card').filter({ hasText: '曜金极简' }).locator('.st-btn').click();
  await sp.waitForTimeout(850);
  let cfg = await previewCfg();
  assert.equal(cfg.appearance.theme, 'gold');
  assert.equal(cfg.appearance.ring.slotCount, 12);
  assert.equal(cfg.appearance.modules.processes, false);
  assert.equal(cfg.appearance.motion.level, 'calm');
  assert.equal(cfg.slots.length, 12);
  const backupsAfterPreset = await sp.locator('.backup-row').count();
  assert.ok(backupsAfterPreset >= 2);

  // Import a modified JSON preset (theme violet, 16 slots, custom meta name)
  const custom = JSON.parse(JSON.stringify(exported));
  custom.meta.name = 'E2E IMPORT // 导入验证';
  custom.appearance.theme = 'violet';
  custom.appearance.ring.slotCount = 16;
  custom.slots = custom.slots.slice(0, 16);
  const importPath = resolve(artifacts, 'studio-import.json');
  writeFileSync(importPath, JSON.stringify(custom, null, 2));
  const fileInput = sp.locator('.st-section .btn-row input[type=file]');
  await fileInput.scrollIntoViewIfNeeded();
  await fileInput.setInputFiles(importPath);
  await sp.waitForTimeout(900);
  cfg = await previewCfg();
  assert.equal(cfg.meta.name, 'E2E IMPORT // 导入验证');
  assert.equal(cfg.appearance.theme, 'violet');
  assert.equal(cfg.appearance.ring.slotCount, 16);
  assert.equal(cfg.slots.length, 16);
  assert.match(await sp.locator('.st-toast').innerText(), /已导入/);
  const backupsAfterImport = await sp.locator('.backup-row').count();
  assert.ok(backupsAfterImport >= 3);

  // Section helper: WE bridge copy -> clipboard contains slots JSON.
  const copyBtn = sp.locator('.bridge-card .st-btn').filter({ hasText: '复制槽位 JSON' });
  await copyBtn.scrollIntoViewIfNeeded();
  await copyBtn.click();
  await sp.waitForTimeout(300);
  assert.match(await sp.locator('.st-toast').innerText(), /复制/);

  // Invalid import shows inline error, no dialog, and does not destroy current workspace.
  const badPath = resolve(artifacts, 'studio-bad.json');
  writeFileSync(badPath, '{"version":1,"appearance":{"ring":{"slotCount":999}}}');
  await fileInput.setInputFiles(badPath);
  await sp.waitForTimeout(500);
  assert.ok(await sp.locator('.inline-error').filter({ hasText: '导入失败' }).count() >= 1);
  cfg = await previewCfg();
  assert.equal(cfg.meta.name, 'E2E IMPORT // 导入验证');

  // Reload Studio: workspace draft and backups survive in localStorage.
  await sp.reload();
  await sp.waitForSelector('.pv-status.is-ready', { timeout: 25000 });
  const frame2 = await previewFrame();
  await waitFor(() => frame2.evaluate(() => window.__CLT_HUD__ && window.__CLT_HUD__.getUi().ready && window.__CLT_HUD__.getUi().snapshot.source === 'sim'), 12000, 'preview ready after reload');
  await waitFor(() => frame2.evaluate(() => window.__CLT_HUD__.getUi().config.meta.name === 'E2E IMPORT // 导入验证'), 8000, 'workspace restored after reload');
  const restored = await frame2.evaluate(() => { const c = window.__CLT_HUD__.getUi().config; return { name: c.meta.name, theme: c.appearance.theme, slots: c.appearance.ring.slotCount }; });
  assert.deepEqual(restored, { name: 'E2E IMPORT // 导入验证', theme: 'violet', slots: 16 });
  await sp.locator('.st-tab').filter({ hasText: '数据与发布' }).click();
  await sp.waitForTimeout(350);
  assert.ok(await sp.locator('.backup-row').count() >= 3, 'backup list persisted');
  await screenshot(sp, '15-studio-data.png');
  assert.equal(sDialogs.length, 0, 'no alert/confirm/prompt dialogs were used');
  assert.equal(studio.errors.length, 0, studio.errors.join('\n'));
  await studio.context.close();
});

/* ------------------------------------------------------------------ */
/* Companion live WebSocket                                            */
/* ------------------------------------------------------------------ */
await step('Companion daemon: auth, live telemetry takeover, live event channel, pause socket close, reconnect, fallback', async () => {
  if (!rustBackend) {
    await waitFor(() => companionLogs.includes('telemetry live'), 35000, 'companion helper first snapshot');
  }
  const live = await newPage({ viewport: { width: 2560, height: 1440 }, locale: 'zh-CN' });
  const p = live.page;
  const wsUrls = [];
  p.on('websocket', (ws) => wsUrls.push(ws.url()));
  const netUrls = [];
  p.on('request', (r) => { if (extNetwork(r.url())) netUrls.push(r.url()); });
  try {
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    // Wrong token must not become live.
    await p.evaluate((port) => window.__CLT_WE__.setProps({ companion_enabled: true, companion_port: String(port), companion_token: 'wrong-token' }), companionPort);
    await p.waitForTimeout(1500);
    const bad = await p.evaluate(() => ({ live: window.__CLT_HUD__.diagnostics().liveMode, source: window.__CLT_HUD__.getUi().snapshot.source, link: window.__CLT_HUD__.diagnostics().linkStatus }));
    assert.equal(bad.live, false, 'wrong token never becomes live');
    assert.equal(bad.source, 'sim');
    // Correct token → live takeover.
    await p.evaluate((token) => window.__CLT_WE__.setProps({ companion_token: token }), companionToken);
    await p.waitForFunction(() => window.__CLT_HUD__.diagnostics().liveMode === true, null, { timeout: 18000 });
    await p.waitForTimeout(2600);
    const st = await runtimeState(p);
    assert.equal(st.diag.liveMode, true);
    assert.equal(st.link, 'linked');
    assert.equal(st.source, 'live');
    assert.equal(st.badge, 'mixed');
    assert.equal(st.feedBadge, 'mixed');
    assert.notEqual(st.host.hostname, 'SIM-NODE-07');
    assert.ok(st.host.hostname.length > 0 && st.host.cpuModel.length > 0);
    assert.ok(st.host.totalMemBytes > 1024 ** 3, 'real total memory');
    assert.ok(st.metrics.memTotalBytes > 1024 ** 3);
    assert.ok(st.config, 'state loaded');
    const dom = await p.evaluate(() => ({
      teleBadge: document.querySelector('.panel-telemetry .panel-badge')?.textContent,
      netBadge: document.querySelector('.panel-network .panel-badge')?.textContent,
      feedBadge: document.querySelector('.panel-signals .panel-badge')?.textContent,
      topBadge: document.querySelector('.tb-badge-text')?.textContent,
      linkLabel: document.querySelector('.tb-link-label')?.textContent,
      procs: [...document.querySelectorAll('.proc-name')].map((e) => e.textContent),
    }));
    assert.equal(dom.teleBadge, '实时');
    assert.equal(dom.netBadge, '实时');
    assert.equal(dom.feedBadge, '混合');
    assert.match(dom.topBadge ?? '', /实时宿主/);
    assert.match(dom.topBadge ?? '', /模拟信号/);
    assert.match(dom.linkLabel ?? '', /宿主已连接/);
    assert.ok(dom.procs.length > 0);
    const hostDom = await p.evaluate(() => {
      const panel = document.querySelector('.panel-host');
      if (!panel) return null;
      const cells = [...panel.querySelectorAll('.host-cell')].map((cell) => {
        const label = cell.querySelector('.host-label');
        const value = cell.querySelector('.host-value');
        return {
          label: label?.textContent ?? '',
          value: value?.textContent ?? '',
          clipped: Boolean(
            (label && (label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1)) ||
            (value && (value.scrollWidth > value.clientWidth + 1 || value.scrollHeight > value.clientHeight + 1)),
          ),
        };
      });
      return { cells, byLabel: Object.fromEntries(cells.map((cell) => [cell.label, cell.value])) };
    });
    assert.ok(hostDom, 'live companion host detail panel is rendered');
    assert.equal(hostDom.cells.length, 9);
    assert.equal(hostDom.byLabel['系统'], st.host.os);
    assert.equal(hostDom.byLabel['处理器'], st.host.cpuModel, 'CPU model from the host snapshot is visible');
    assert.ok(hostDom.byLabel['显卡'].startsWith(st.host.gpuModel), 'GPU model from the host snapshot is visible');
    if (st.host.gpuMemBytes && st.host.gpuMemBytes > 0) assert.match(hostDom.byLabel['显卡'], /VRAM$/);
    assert.ok(hostDom.cells.every((cell) => !cell.clipped), 'live host labels and values are fully visible');

    // Process inspector + guarded, dry-run-only termination.
    await p.waitForFunction(() => window.__CLT_HUD__.getUi().processControlsAvailable === true, null, { timeout: 5000 });
    const probeProc = await p.locator('.proc-row').first().evaluate((el) => ({
      pid: Number(el.getAttribute('data-proc-pid')),
      name: el.getAttribute('data-proc-name') ?? '',
    }));
    assert.ok(probeProc.pid > 4 && probeProc.name.length > 0, 'live process row exposes an identity');
    const originProbe = await probeProcessControlOrigin(companionPort, companionToken, {
      pid: probeProc.pid,
      name: probeProc.name,
      requestId: 'origin-probe',
    });
    assert.equal(originProbe.hello.data.capabilities.includes('process-controls'), false, 'hostile web origins never receive the process-control capability');
    assert.equal(originProbe.hello.data.capabilities.includes('net-probes'), false, 'hostile web origins never receive the network-probe capability');
    assert.equal(originProbe.result.data.ok, false);
    assert.equal(originProbe.result.data.reason, 'forbidden-origin', 'hostile web origins cannot terminate processes');
    if (!rustBackend) assert.match(companionLogs, /process controls: enabled \(dry-run\)/);
    // Re-read the rows right before clicking: CPU order may legitimately update.
    // Prefer a long-lived, present-in-both-snapshots process (shell / pilot node)
    // so the cancel-kill button can't legitimately disappear mid-click when a
    // transient top-CPU process exits; the exact PID still drives the modal.
    const liveProc = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const u = h.getUi();
      const rows = [...document.querySelectorAll('.proc-row')].map((el) => ({
        pid: Number(el.getAttribute('data-proc-pid')),
        name: el.getAttribute('data-proc-name') ?? '',
      }));
      const key = (r) => `${r.pid}:${r.name}`;
      const liveMap = new Map(u.snapshot.processes.map((proc) => [`${proc.pid}:${proc.name}`, proc]));
      const displayMap = new Map(u.displaySnapshot.processes.map((proc) => [`${proc.pid}:${proc.name}`, proc]));
      const stable = rows.filter((r) => liveMap.has(key(r)) && displayMap.has(key(r)));
      const candidates = stable.length ? stable : rows;
      const preferred = ['explorer.exe', 'Wallpaper Engine.exe', 'node.exe'];
      const byAge = [...candidates].sort((a, b) => {
        const sa = liveMap.get(key(a))?.startedAt ?? Number.MAX_SAFE_INTEGER;
        const sb = liveMap.get(key(b))?.startedAt ?? Number.MAX_SAFE_INTEGER;
        return sa - sb;
      });
      const chosen = candidates.find((r) => preferred.includes(r.name)) ?? byAge[0] ?? rows[0];
      return { pid: chosen.pid, name: chosen.name };
    });
    await p.locator(`.proc-row[data-proc-pid="${liveProc.pid}"]`).click();
    await p.locator('.proc-dialog').waitFor({ state: 'visible', timeout: 2500 });
    const liveModal = await p.evaluate(({ pid, name }) => {
      const dialog = document.querySelector('.proc-dialog');
      const box = dialog?.getBoundingClientRect();
      const rawProc = window.__CLT_HUD__.getUi().snapshot.processes.find((proc) => proc.pid === pid && proc.name === name);
      const values = [...(dialog?.querySelectorAll('.proc-info-value') ?? [])].map((el) => el.textContent ?? '');
      const end = dialog?.querySelector('[data-proc-action="end"]');
      return {
        pid: dialog?.getAttribute('data-proc-pid') ?? '',
        name: dialog?.querySelector('.proc-title')?.textContent ?? '',
        labels: [...(dialog?.querySelectorAll('.proc-hero > span, .proc-stat > span, .proc-info-label') ?? [])].map((el) => el.textContent ?? ''),
        values,
        endDisabled: Boolean(end?.disabled),
        rawPath: rawProc?.path ?? '',
        maskAccount: window.__CLT_HUD__.getUi().config.privacy.maskAccount,
        box: box ? { x: box.x, y: box.y, right: box.right, bottom: box.bottom } : null,
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    }, liveProc);
    assert.equal(liveModal.pid, String(liveProc.pid));
    assert.equal(liveModal.name, liveProc.name);
    assert.ok(liveModal.labels.includes('可执行文件') && liveModal.labels.includes('启动时间') && liveModal.labels.includes('采样时间'));
    assert.equal(liveModal.endDisabled, false, 'live capable companion unlocks process termination');
    assert.ok(liveModal.box && liveModal.box.x >= 0 && liveModal.box.y >= 0 && liveModal.box.right <= liveModal.viewport.w && liveModal.box.bottom <= liveModal.viewport.h, 'live process dialog stays inside the viewport');
    if (liveModal.maskAccount && /[\\/]Users[\\/]/i.test(liveModal.rawPath)) {
      assert.match(liveModal.values.join(' '), /Users[\\/]•••/i, 'mask_account also masks the user-profile segment of the process path');
    }
    await p.locator('[data-proc-action="end"]').click();
    await p.locator('.proc-confirm').waitFor({ state: 'visible', timeout: 2000 });
    const confirmText = await p.locator('.proc-confirm').innerText();
    assert.ok(confirmText.includes(liveProc.name) && confirmText.includes(String(liveProc.pid)), 'confirmation names the exact process and PID');
    assert.equal(await p.locator('[data-proc-action="end"]').isDisabled(), true, 'the primary end button is locked while confirming');
    await p.locator('[data-proc-action="cancel-kill"]').click();
    assert.equal(await p.locator('.proc-confirm').count(), 0);
    assert.equal((companionLogs.match(new RegExp(`process control kill-process ${liveProc.pid} `)) ?? []).length, 0, 'cancel never sends a termination request');
    await p.locator('[data-proc-action="end"]').click();
    await p.locator('[data-proc-action="confirm-kill"]').click();
    await p.waitForFunction(() => {
      const ui = window.__CLT_HUD__.getUi();
      return ui.processPanel === null && ui.processControlPending === false;
    }, null, { timeout: 10000 });
    const dryRunLog = `process control kill-process ${liveProc.pid} (${liveProc.name}) ok (dry-run)`;
    if (!rustBackend) await waitFor(() => companionLogs.includes(dryRunLog), 10000, 'companion receives the dry-run termination request');
    assert.equal(await p.locator('.proc-dialog').count(), 0, 'successful termination closes the inspector');
    assert.match(await p.locator('.clt-toast').innerText(), /已结束/);
    assert.equal(await p.evaluate(() => window.__CLT_HUD__.getUi().processControlsAvailable), true);

    // Network inspector: live link facts, visual diagnostics and dry-run probes.
    await p.waitForFunction(() => window.__CLT_HUD__.getUi().networkProbesAvailable === true, null, { timeout: 5000 });
    const compactNet = await p.evaluate(() => ({
      kpis: [...document.querySelectorAll('.panel-network .net-kpi-row .net-stat b')].map((el) => el.textContent ?? ''),
      open: Boolean(document.querySelector('[data-net-action="open"]')),
    }));
    assert.equal(compactNet.kpis.length, 4, 'compact network panel shows latency, jitter, loss and link rate');
    assert.equal(compactNet.open, true, 'network inspector entry is available');
    await p.locator('[data-net-action="open"]').click();
    await p.locator('.net-dialog').waitFor({ state: 'visible', timeout: 2500 });
    const liveNet = await p.evaluate(() => {
      const dialog = document.querySelector('.net-dialog');
      const box = dialog?.getBoundingClientRect();
      const ui = window.__CLT_HUD__.getUi();
      const buttons = [...(dialog?.querySelectorAll('.net-probe-btn') ?? [])].map((button) => ({
        probe: button.getAttribute('data-net-probe'),
        disabled: Boolean(button.disabled),
      }));
      return {
        box: box ? { x: box.x, y: box.y, right: box.right, bottom: box.bottom } : null,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        text: dialog?.innerText ?? '',
        labels: [...(dialog?.querySelectorAll('.net-card-head > span, .net-kpi > span, .net-info-list span') ?? [])].map((el) => el.textContent ?? ''),
        buttons,
        probesAvailable: ui.networkProbesAvailable,
        rawIpv4: ui.snapshot.network.ipv4 ?? '',
        maskAccount: ui.config.privacy.maskAccount,
        linkSpeed: ui.snapshot.network.linkSpeedMbps ?? null,
      };
    });
    assert.equal(liveNet.probesAvailable, true, 'token-enabled companion unlocks on-demand network probes');
    assert.equal(liveNet.buttons.length, 5);
    assert.ok(liveNet.buttons.every((button) => button.disabled === false), 'all network probe buttons unlock with a token-enabled companion');
    assert.ok(liveNet.text.includes('实时') && liveNet.text.includes('默认网关') && liveNet.text.includes('DNS 服务器'));
    assert.ok(liveNet.labels.includes('链路利用率') && liveNet.labels.includes('TCP 连接状态') && liveNet.labels.includes('即时网络诊断'));
    assert.ok(liveNet.linkSpeed === null || liveNet.linkSpeed > 0, 'link speed is reported when the adapter exposes it');
    if (liveNet.maskAccount && liveNet.rawIpv4) {
      assert.equal(liveNet.text.includes(liveNet.rawIpv4), false, 'mask_account masks local IPv4 addresses in the network inspector');
    }
    assert.ok(liveNet.box && liveNet.box.x >= 0 && liveNet.box.y >= 0 && liveNet.box.right <= liveNet.viewport.w && liveNet.box.bottom <= liveNet.viewport.h, 'live network dialog stays inside the viewport');
    await p.locator('[data-net-probe="ping-gateway"]').click();
    await p.waitForFunction(() => {
      const ui = window.__CLT_HUD__.getUi();
      return ui.networkProbeResults.length >= 1 && ui.networkProbePending === null;
    }, null, { timeout: 6000 });
    if (!rustBackend) await waitFor(() => companionLogs.includes('net probe ping-gateway ok (dry-run)'), 5000, 'companion handles gateway probe in dry-run mode');
    assert.match(await p.locator('.net-probe-row[data-net-probe-result="ping-gateway"]').innerText(), /接收 4\/4/);
    await p.locator('[data-net-probe="http"]').click();
    await p.waitForFunction(() => {
      const ui = window.__CLT_HUD__.getUi();
      return ui.networkProbeResults.length >= 2 && ui.networkProbePending === null;
    }, null, { timeout: 6000 });
    if (!rustBackend) await waitFor(() => companionLogs.includes('net probe http ok (dry-run)'), 5000, 'companion handles HTTP probe in dry-run mode');
    assert.match(await p.locator('.net-probe-row[data-net-probe-result="http"]').innerText(), /HTTP 200/);
    assert.equal(await p.locator('.net-probe-btn').first().isEnabled(), true, 'probe buttons re-enable after completion');
    for (const probe of ['dns', 'tcp', 'ping-public']) {
      await p.locator(`[data-net-probe="${probe}"]`).click();
      await p.waitForFunction((kind) => {
        const ui = window.__CLT_HUD__.getUi();
        return ui.networkProbePending === null && ui.networkProbeResults[0]?.probe === kind;
      }, probe, { timeout: 6000 });
    }
    const probeLayout = await p.evaluate(() => {
      const log = document.querySelector('.net-probe-log');
      const rows = [...document.querySelectorAll('.net-probe-row')];
      if (!log) return null;
      return {
        count: rows.length,
        kinds: rows.map((row) => row.getAttribute('data-net-probe-result')),
        overflowY: getComputedStyle(log).overflowY,
        logClipped: log.scrollHeight > log.clientHeight + 1,
      };
    });
    assert.ok(probeLayout, 'probe result layout is measurable');
    assert.equal(probeLayout.count, 4, 'probe history retains the latest four results');
    assert.deepEqual(probeLayout.kinds, ['ping-public', 'tcp', 'dns', 'http']);
    assert.equal(probeLayout.overflowY, 'visible', 'the result log has no nested scrolling');
    assert.equal(probeLayout.logClipped, false, 'all retained probe results are rendered in full');

    // Wallpaper Engine has no wheel input. At a shorter viewport, make the
    // modal body overflow and prove that the click-only footer pager reaches
    // the bottom, where the complete four-row result history lives.
    await p.setViewportSize({ width: 1366, height: 768 });
    await p.waitForFunction(() => {
      const body = document.querySelector('.net-body');
      const down = document.querySelector('[data-net-action="scroll-down"]');
      return Boolean(body) && body.scrollHeight > body.clientHeight + 1
        && down instanceof HTMLButtonElement && down.disabled === false;
    }, null, { timeout: 3000 });
    await p.locator('.net-pager').waitFor({ state: 'visible', timeout: 2000 });
    const beforePager = await p.evaluate(() => {
      const body = document.querySelector('.net-body');
      return { scrollTop: body?.scrollTop ?? -1 };
    });
    await p.locator('[data-net-action="scroll-down"]').click();
    await p.waitForFunction((previous) => {
      const body = document.querySelector('.net-body');
      return Boolean(body) && body.scrollTop > previous + 1
        && body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
    }, beforePager.scrollTop, { timeout: 2000 });
    const bottomLayout = await p.evaluate(() => {
      const body = document.querySelector('.net-body');
      const rows = [...document.querySelectorAll('.net-probe-row')];
      const up = document.querySelector('[data-net-action="scroll-up"]');
      const down = document.querySelector('[data-net-action="scroll-down"]');
      if (!body) return null;
      const bodyRect = body.getBoundingClientRect();
      return {
        scrollTop: body.scrollTop,
        rowsInBody: rows.length === 4 && rows.every((row) => {
          const rect = row.getBoundingClientRect();
          return rect.height > 0 && rect.top >= bodyRect.top - 1 && rect.bottom <= bodyRect.bottom + 1;
        }),
        upDisabled: up instanceof HTMLButtonElement ? up.disabled : null,
        downDisabled: down instanceof HTMLButtonElement ? down.disabled : null,
      };
    });
    assert.ok(bottomLayout, 'network body layout is measurable after paging');
    assert.equal(bottomLayout.rowsInBody, true, 'click-only paging reveals all four retained probe results without a wheel');
    assert.equal(bottomLayout.upDisabled, false, 'the up-page control is available at the bottom');
    assert.equal(bottomLayout.downDisabled, true, 'the down-page control is disabled at the bottom');
    await p.locator('[data-net-action="scroll-up"]').click();
    await p.waitForFunction((previous) => {
      const body = document.querySelector('.net-body');
      return Boolean(body) && body.scrollTop < previous - 1;
    }, bottomLayout.scrollTop, { timeout: 2000 });
    const scrolledUp = await p.evaluate(() => {
      const body = document.querySelector('.net-body');
      const down = document.querySelector('[data-net-action="scroll-down"]');
      return {
        scrollTop: body?.scrollTop ?? -1,
        downDisabled: down instanceof HTMLButtonElement ? down.disabled : null,
      };
    });
    assert.ok(scrolledUp.scrollTop < bottomLayout.scrollTop, 'the up-page button scrolls the modal body without a wheel');
    assert.equal(scrolledUp.downDisabled, false, 'the down-page control unlocks after scrolling up');
    await p.locator('[data-net-action="scroll-down"]').click();
    await p.waitForFunction(() => {
      const body = document.querySelector('.net-body');
      return Boolean(body) && body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
    }, null, { timeout: 2000 });
    await p.setViewportSize({ width: 2560, height: 1440 });
    await p.locator('[data-net-action="copy-summary"]').click();
    await p.waitForTimeout(200);
    const netToast = await p.locator('.clt-toast').innerText();
    assert.match(netToast, /(复制|剪贴板|HUD 缓冲)/);
    if (netToast.includes('限制')) {
      assert.match(await p.evaluate(() => window.__CLT_HUD__.getCopyBuffer()), /CLT \/\/ ORBITAL — NETWORK/);
    }
    await p.keyboard.press('Escape');
    await p.waitForTimeout(160);
    assert.equal(await p.locator('.net-dialog').count(), 0, 'network inspector closes with Escape');
    const eventSource = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      return {
        buckets: h.getUi().companionBuckets,
        simulatedNotifications: h.store.all().filter((e) => e.origin === 'sim' && e.bucket === 'notification').length,
        simulatedSecurity: h.store.all().filter((e) => e.origin === 'sim' && e.bucket === 'security').length,
      };
    });
    assert.equal(eventSource.buckets.includes('notification'), true, 'notification bucket advertised by companion');
    assert.equal(eventSource.buckets.includes('security'), true, 'local real-event bucket advertised by companion');
    assert.equal(eventSource.simulatedNotifications, 0, 'simulated notifications are purged once the live notification source is active');
    assert.equal(eventSource.simulatedSecurity, 0, 'simulated security events are purged once real local alerts are active');
    assert.ok(wsUrls.some((u) => u.startsWith(`ws://127.0.0.1:${companionPort}/`)), 'connected to loopback companion');
    assert.equal(netUrls.length, 0, `no external HTTP(S) requests in live mode: ${netUrls.join(', ')}`);
    await p.waitForFunction(() => {
      const buttons = [...document.querySelectorAll('.media-control-btn')];
      return buttons.length === 6 && buttons.every((b) => !b.disabled);
    }, null, { timeout: 5000 });
    const controlActions = ['prev', 'playpause', 'next', 'voldown', 'mute', 'volup'];
    for (const action of controlActions) {
      await p.locator(`.media-control-btn[data-media-action="${action}"]`).click();
      await p.waitForTimeout(70);
    }
    if (!rustBackend) await waitFor(() => controlActions.every((action) => companionLogs.includes(`media control ${action} (dry-run)`)), 5000, 'companion receives media controls in dry-run mode');
    assert.equal(await p.locator('.media-control-btn[data-media-action="next"]').isEnabled(), true, 'media controls unlock with a capable companion');
    await screenshot(p, '16-wallpaper-live-companion.png');

    // A test-only companion message exercises the event envelope and wallpaper feed path.
    await sendCompanionTestMessage(companionPort, companionToken, {
      type: 'test-notification', app: 'CLT E2E', title: 'CLT E2E 系统通知', body: '本地通知桥接测试',
    });
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      const stored = h.store.all().some((e) => e.origin === 'companion' && e.bucket === 'notification' && e.title === 'CLT E2E 系统通知');
      const rows = [...document.querySelectorAll('.sig-row')];
      return stored && rows.some((row) => row.innerText.includes('CLT E2E 系统通知') && row.innerText.includes('宿主'));
    }, null, { timeout: 6000 });
    const delivered = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const e = h.store.all().find((item) => item.origin === 'companion' && item.bucket === 'notification' && item.title === 'CLT E2E 系统通知');
      return {
        app: e?.app ?? '',
        body: e?.body ?? '',
        timestampRecent: Number.isFinite(e?.ts) && Math.abs(Date.now() - e.ts) < 60000,
        feedBadge: h.getUi().feedBadge,
        panelBadge: document.querySelector('.panel-signals .panel-badge')?.textContent ?? '',
      };
    });
    assert.equal(delivered.app, 'CLT E2E');
    assert.equal(delivered.body, '本地通知桥接测试');
    assert.equal(delivered.timestampRecent, true, 'companion event timestamps are wall-clock milliseconds');
    assert.equal(delivered.feedBadge, 'mixed');
    assert.equal(delivered.panelBadge, '混合');

    await sendCompanionTestMessage(companionPort, companionToken, {
      type: 'test-local-event',
      app: 'CLT E2E Monitor',
      title: 'CLT E2E 本机告警',
      body: '本地遥测阈值告警测试',
      severity: 'warning',
    });
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      const stored = h.store.all().some((e) => e.origin === 'companion' && e.bucket === 'security' && e.title === 'CLT E2E 本机告警');
      const rows = [...document.querySelectorAll('.sig-row')];
      return stored && rows.some((row) => row.innerText.includes('CLT E2E 本机告警') && row.innerText.includes('宿主'));
    }, null, { timeout: 6000 });
    const localDelivered = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const e = h.store.all().find((item) => item.origin === 'companion' && item.bucket === 'security' && item.title === 'CLT E2E 本机告警');
      return {
        app: e?.app ?? '',
        body: e?.body ?? '',
        severity: e?.severity ?? '',
        timestampRecent: Number.isFinite(e?.ts) && Math.abs(Date.now() - e.ts) < 60000,
        simulatedSecurity: h.store.all().filter((item) => item.origin === 'sim' && item.bucket === 'security').length,
      };
    });
    assert.equal(localDelivered.app, 'CLT E2E Monitor');
    assert.equal(localDelivered.body, '本地遥测阈值告警测试');
    assert.equal(localDelivered.severity, 'warning');
    assert.equal(localDelivered.timestampRecent, true);
    assert.equal(localDelivered.simulatedSecurity, 0, 'no simulated security events may reappear after a real local alert');

    // Pausing closes the WebSocket and produces zero rAF ticks.
    const disconnectsBefore = (companionLogs.match(/client disconnected/g) ?? []).length;
    await p.evaluate(() => window.__CLT_WE__.setPaused(true));
    await p.waitForTimeout(250);
    const a = await p.evaluate(() => ({ ticks: window.__CLT_HUD__.diagnostics().frameTicks, draws: window.__CLT_HUD__.diagnostics().draws }));
    if (!rustBackend) await waitFor(() => (companionLogs.match(/client disconnected/g) ?? []).length > disconnectsBefore, 3000, 'companion sees disconnect during pause');
    await p.waitForTimeout(800);
    const b = await p.evaluate(() => ({ ticks: window.__CLT_HUD__.diagnostics().frameTicks, draws: window.__CLT_HUD__.diagnostics().draws, paused: window.__CLT_HUD__.diagnostics().paused }));
    assert.equal(b.ticks, a.ticks);
    assert.equal(b.draws, a.draws);
    assert.equal(b.paused, true);

    // Resume reconnects and live telemetry returns.
    const connectsBefore = (companionLogs.match(/client connected/g) ?? []).length;
    await p.evaluate(() => window.__CLT_WE__.setPaused(false));
    if (!rustBackend) await waitFor(() => (companionLogs.match(/client connected/g) ?? []).length > connectsBefore, 5000, 'companion sees reconnect after resume');
    await p.waitForFunction(() => window.__CLT_HUD__.diagnostics().liveMode === true, null, { timeout: 15000 });

    // Killing the companion gracefully degrades to simulated telemetry and the badge flips.
    const killAt = Date.now();
    try { companion.kill(); } catch { /* ignore */ }
    await p.waitForFunction(() => window.__CLT_HUD__.diagnostics().liveMode === false, null, { timeout: 9000 });
    await p.waitForFunction(() => window.__CLT_HUD__.getUi().snapshot.source === 'sim' && window.__CLT_HUD__.getUi().badge === 'sim', null, { timeout: 6000 });
    const fb = await runtimeState(p);
    assert.equal(fb.badge, 'sim');
    assert.equal(fb.source, 'sim');
    assert.equal(fb.feedBadge, 'sim');
    await p.waitForFunction(() => [...document.querySelectorAll('.media-control-btn')].every((b) => b.disabled), null, { timeout: 6000 });
    assert.equal(fb.events >= 1, true);
    assert.ok(fb.diag.frameTicks > 10, 'simulation keeps animating after fallback');
    console.log(`        fallback after companion exit took ${Date.now() - killAt} ms`);
    assert.equal(live.errors.length, 0, live.errors.join('\n'));
  } finally {
    await live.context.close();
  }
});

await step('Realtime 64 offline: 64 distinct channels stay "--" with zero simulated events', async () => {
  const offline = await newPage({ viewport: { width: 2560, height: 1440 }, locale: 'zh-CN' });
  const p = offline.page;
  try {
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    // The page starts with simulated fallback. Switching to realtime64 must purge that history.
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      return h.getUi().snapshot.source === 'sim' && h.store.all().some((e) => e.origin === 'sim');
    }, null, { timeout: 12000 });
    const before = await p.evaluate(() => {
      const h = window.__CLT_HUD__;
      return { simEvents: h.store.all().filter((e) => e.origin === 'sim').length };
    });
    assert.ok(before.simEvents > 0, 'simulated fallback produced events before the strict pack was selected');
    await p.evaluate(() => window.__CLT_WE__.setProps({
      slot_preset: 'realtime64',
      slot_count: 24,
      simulation_fallback: true,
      companion_enabled: false,
      // The browser shim's demo media track is unrelated to the 64 live channels;
      // hide it so this strict-mode screenshot contains only real or absent data.
      show_media: false,
    }));
    const offlineCheck = () => p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const u = h.getUi();
      return {
        slots: u.slots.map((s) => ({
          id: s.id, label: s.label, short: s.short,
          sourceType: s.sourceType, sourceKey: s.sourceKey, value: s.value, compactValue: s.compactValue,
        })),
        badge: u.badge,
        feedBadge: u.feedBadge,
        source: u.snapshot.source,
        ringCount: u.config.appearance.ring.slotCount,
        fallback: u.config.companion.fallbackSimulation,
        simEvents: h.store.all().filter((e) => e.origin === 'sim').length,
        anySimEvent: u.events.some((e) => e.origin === 'sim'),
        cores: u.snapshot.metrics.cpuCoreLoads.length,
        processes: u.snapshot.processes.length,
        ticks: h.diagnostics().frameTicks,
        errors: h.diagnostics().errors,
        dom: {
          rootOffline: Boolean(document.querySelector('.clt-root.is-offline')),
          simBadge: Boolean(document.querySelector('.tb-badge-sim')),
          teleBadge: document.querySelector('.panel-telemetry .panel-badge')?.textContent ?? '',
          feedBadge: document.querySelector('.panel-signals .panel-badge')?.textContent ?? '',
          topBadge: document.querySelector('.tb-badge-text')?.textContent ?? '',
        },
      };
    });
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      const u = h.getUi();
      return u.config.appearance.ring.slotCount === 64 && u.slots.length === 64
        && u.config.companion.fallbackSimulation === false
        && u.snapshot.source === 'offline' && u.badge === 'offline' && u.feedBadge === 'offline'
        && u.slots.every((s) => s.value === '--')
        && h.store.all().every((e) => e.origin !== 'sim');
    }, null, { timeout: 10000 });
    const off = await offlineCheck();
    assert.equal(off.source, 'offline');
    assert.equal(off.badge, 'offline');
    assert.equal(off.feedBadge, 'offline');
    assert.equal(off.ringCount, 64, 'slot_count 24 must be overridden by the realtime64 pack');
    assert.equal(off.fallback, false, 'simulation_fallback true must be ignored for realtime64');
    assert.equal(off.slots.length, 64);
    assert.equal(off.slots.filter((s) => s.sourceType === 'metric').length, 14);
    assert.equal(off.slots.filter((s) => s.sourceType === 'core').length, 16);
    assert.equal(off.slots.filter((s) => s.sourceType === 'cpuRank').length, 34);
    assert.equal(off.slots.some((s) => s.sourceKey === 'reserve' || s.sourceKey === 'AUX'), false);
    assert.equal(new Set(off.slots.map((s) => s.id)).size, 64, 'unique slot ids');
    assert.equal(new Set(off.slots.map((s) => s.label)).size, 64, 'unique slot labels');
    assert.equal(new Set(off.slots.map((s) => s.short)).size, 64, 'unique short labels');
    assert.equal(new Set(off.slots.map((s) => `${s.sourceType}:${s.sourceKey}`)).size, 64, 'unique HUD sources');
    assert.equal(off.slots.every((s) => s.value === '--' && s.compactValue === '--'), true, 'offline channels show "--", never zeros');
    assert.equal(off.cores, 0, 'offline snapshot carries no fabricated core readings');
    assert.equal(off.processes, 0, 'offline snapshot carries no process rows');
    assert.equal(off.simEvents, 0, 'simulated events are purged when switching to strict mode');
    assert.equal(off.anySimEvent, false);
    assert.equal(off.dom.rootOffline, true);
    assert.equal(off.dom.simBadge, false);
    assert.equal(off.dom.teleBadge, '无遥测源');
    assert.equal(off.dom.feedBadge, '无遥测源', 'feed cannot claim SIM when simulation is disabled');
    assert.equal(off.dom.topBadge, '无遥测 · 等待伴侣');
    await p.waitForTimeout(2600);
    const later = await offlineCheck();
    assert.equal(later.slots.every((s) => s.value === '--' && s.compactValue === '--'), true, 'offline channels never revert to generated values');
    assert.equal(later.source, 'offline');
    assert.equal(later.badge, 'offline');
    assert.equal(later.feedBadge, 'offline');
    assert.equal(later.simEvents, 0, 'strict mode never creates simulated events over time');
    assert.equal(later.anySimEvent, false);
    assert.ok(later.ticks > off.ticks, 'the HUD keeps animating while offline');
    const panels = await p.evaluate(() => ({
      hero: document.querySelector('.panel-telemetry .hero-number')?.textContent?.trim() ?? '',
      heroSub: document.querySelector('.panel-telemetry .spark-caption b')?.textContent?.trim() ?? '',
      rows: [...document.querySelectorAll('.panel-telemetry .metric-row')].map((row) => ({
        label: row.querySelector('.metric-label')?.textContent?.trim() ?? '',
        sub: row.querySelector('.metric-sub')?.textContent?.trim() ?? '',
        value: row.querySelector('.metric-value')?.textContent?.trim() ?? '',
      })),
      chips: [...document.querySelectorAll('.panel-telemetry .tele-chip b')].map((el) => el.textContent?.trim() ?? ''),
      netRates: [...document.querySelectorAll('.panel-network .net-rate b')].map((el) => el.textContent?.trim() ?? ''),
    }));
    assert.equal(panels.hero, '--', 'offline CPU hero must not keep the fading simulation value');
    assert.equal(panels.heroSub, '--');
    assert.equal(panels.rows.length, 3);
    for (const row of panels.rows) {
      assert.equal(row.sub, '--', `${row.label} subtitle shows "--" offline (not a stale/smoothed reading)`);
      assert.equal(row.value, '--', `${row.label} value shows "--" offline`);
    }
    assert.equal(panels.chips.every((text) => !/\d/.test(text)), true, `offline chips contain no stale digits: ${panels.chips.join(' | ')}`);
    assert.equal(panels.netRates.every((text) => text === '--'), true, 'offline network rates show "--"');
    // The detailed inspector must also avoid placeholder zeros while strictly offline.
    await p.evaluate(() => window.__CLT_HUD__.openNetwork());
    await p.locator('.net-dialog').waitFor({ state: 'visible', timeout: 2500 });
    const offlineNet = await p.evaluate(() => ({
      sub: document.querySelector('.net-sub')?.textContent ?? '',
      rates: [...document.querySelectorAll('.net-head-rate b')].map((el) => el.textContent?.trim() ?? ''),
      kpis: [...document.querySelectorAll('.net-kpi b')].map((el) => el.textContent?.trim() ?? ''),
      linkInfo: [...document.querySelectorAll('.net-info-list b')].map((el) => el.textContent?.trim() ?? ''),
      tcpHead: document.querySelector('.net-conn-card .net-card-head b')?.textContent ?? '',
      tcpLegend: [...document.querySelectorAll('.net-state-legend b')].map((el) => el.textContent?.trim() ?? ''),
      session: [...document.querySelectorAll('.net-session-row b')].map((el) => el.textContent?.trim() ?? ''),
      quality: document.querySelector('.net-gauge-center b')?.textContent?.trim() ?? '',
      qualityLabel: document.querySelector('.net-gauge-center em')?.textContent?.trim() ?? '',
      portsHead: document.querySelector('.net-ports-card .net-card-head b')?.textContent ?? '',
    }));
    const netTexts = [
      offlineNet.sub, ...offlineNet.rates, ...offlineNet.kpis, ...offlineNet.linkInfo,
      offlineNet.tcpHead, ...offlineNet.tcpLegend, ...offlineNet.session,
      offlineNet.quality, offlineNet.qualityLabel, offlineNet.portsHead,
    ];
    assert.equal(netTexts.every((text) => text.length > 0 && !/\d/.test(text)), true,
      `offline network inspector contains no placeholder numbers: ${netTexts.join(' | ')}`);
    assert.equal(offlineNet.quality, '--', 'offline link quality is absent, not scored as 0/poor');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
    assert.equal(await p.locator('.net-dialog').count(), 0, 'network inspector closes with Escape');
    await screenshot(p, '30-realtime-64-offline.png');
    assert.equal(offline.errors.length, 0, offline.errors.join('\n'));
  } finally {
    await offline.context.close();
  }
});

await step('Realtime 64 live: 64 unique channels match fresh host data and drop to "--" on disconnect', async () => {
  await sleep(300);
  const companion2 = startCompanion();
  const live = await newPage({ viewport: { width: 2560, height: 1440 }, locale: 'zh-CN' });
  const p = live.page;
  const netUrls = [];
  p.on('request', (r) => { if (extNetwork(r.url())) netUrls.push(r.url()); });
  // Killing the test companion makes the browser log its (expected) refused
  // reconnect attempts. Those are the transport failing, not a HUD error.
  const unexpectedErrors = () => live.errors.filter((line) => !(
    line.includes('WebSocket connection to') && line.includes('ERR_CONNECTION_REFUSED')
  ));
  try {
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    await p.evaluate((cfg) => window.__CLT_WE__.setProps({
      slot_preset: 'realtime64',
      slot_count: 24,
      simulation_fallback: true,
      companion_enabled: true,
      companion_port: String(cfg.port),
      companion_token: cfg.token,
      show_media: false,
    }), { port: companionPort, token: companionToken });
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      const u = h.getUi();
      return h.diagnostics().liveMode === true && u.snapshot.source === 'live'
        && u.badge === 'live' && u.feedBadge === 'live'
        && u.config.appearance.ring.slotCount === 64 && u.slots.length === 64
        && u.slots.every((s) => s.value !== '--' && s.value !== 'OFF' && s.compactValue !== '--' && s.compactValue !== 'OFF');
    }, null, { timeout: 25000 });
    const sample = () => p.evaluate(() => {
      const h = window.__CLT_HUD__;
      const u = h.getUi();
      const s = u.snapshot;
      const ranked = [...s.processes].sort((a, b) => b.cpu - a.cpu);
      return {
        now: Date.now(),
        ts: s.ts,
        source: s.source,
        badge: u.badge,
        feedBadge: u.feedBadge,
        ringCount: u.config.appearance.ring.slotCount,
        fallback: u.config.companion.fallbackSimulation,
        liveMode: h.diagnostics().liveMode,
        ticks: h.diagnostics().frameTicks,
        errors: h.diagnostics().errors,
        hostThreads: s.host.threads,
        cores: [...s.metrics.cpuCoreLoads],
        ranked: ranked.map((proc) => ({ pid: proc.pid, name: proc.name, cpu: proc.cpu })),
        slots: u.slots.map((slot) => ({
          id: slot.id, label: slot.label, short: slot.short, enabled: slot.enabled,
          sourceType: slot.sourceType, sourceKey: slot.sourceKey,
          value: slot.value, compactValue: slot.compactValue,
        })),
        simEvents: h.store.all().filter((e) => e.origin === 'sim').length,
        dom: {
          simBadge: Boolean(document.querySelector('.tb-badge-sim')),
          teleBadge: document.querySelector('.panel-telemetry .panel-badge')?.textContent ?? '',
          feedBadge: document.querySelector('.panel-signals .panel-badge')?.textContent ?? '',
          topBadge: document.querySelector('.tb-badge-text')?.textContent ?? '',
        },
      };
    });
    const verify = (state, label) => {
      assert.equal(state.source, 'live', `${label}: live source`);
      assert.equal(state.liveMode, true, `${label}: live mode`);
      assert.equal(state.badge, 'live', `${label}: strict live badge`);
      assert.equal(state.feedBadge, 'live', `${label}: strict feed badge`);
      assert.equal(state.ringCount, 64);
      assert.equal(state.fallback, false);
      assert.equal(state.slots.length, 64);
      assert.equal(state.slots.every((s) => s.enabled), true, `${label}: every channel enabled`);
      assert.equal(new Set(state.slots.map((s) => s.id)).size, 64, `${label}: unique ids`);
      assert.equal(new Set(state.slots.map((s) => s.label)).size, 64, `${label}: unique labels`);
      assert.equal(new Set(state.slots.map((s) => s.short)).size, 64, `${label}: unique short labels`);
      assert.equal(new Set(state.slots.map((s) => `${s.sourceType}:${s.sourceKey}`)).size, 64, `${label}: unique sources`);
      assert.equal(state.slots.filter((s) => s.sourceType === 'metric').length, 14);
      assert.equal(state.slots.filter((s) => s.sourceType === 'core').length, 16);
      assert.equal(state.slots.filter((s) => s.sourceType === 'cpuRank').length, 34);
      assert.equal(state.slots.some((s) => ['reserve', 'AUX', 'OFF', '--'].includes(s.sourceKey) || s.sourceKey.startsWith('aux-')), false);
      for (const slot of state.slots) {
        assert.ok(slot.value !== '--' && slot.value !== 'OFF' && slot.compactValue !== '--' && slot.compactValue !== 'OFF',
          `${label}: ${slot.id} has a live reading (got ${slot.value})`);
      }
      assert.equal(state.cores.length, Math.min(64, state.hostThreads), `${label}: one real reading per logical processor`);
      assert.ok(state.cores.length >= 16, `${label}: this host exposes 16 threads`);
      for (const slot of state.slots.filter((s) => s.sourceType === 'core')) {
        const index = Number(slot.id.split('-')[1]) - 1;
        const reading = state.cores[index];
        assert.ok(Number.isFinite(reading), `${label}: ${slot.id} core exists`);
        assert.equal(slot.value, `${reading.toFixed(1)}%`, `${label}: ${slot.id} matches the latest per-core sample`);
        assert.equal(slot.compactValue, `${Math.round(reading)}%`, `${label}: ${slot.id} compact value`);
      }
      assert.ok(state.ranked.length >= 34, `${label}: companion streams at least 34 CPU-ranked processes (got ${state.ranked.length})`);
      assert.equal(new Set(state.ranked.slice(0, 34).map((proc) => proc.pid)).size, 34, `${label}: 34 distinct PIDs`);
      for (const slot of state.slots.filter((s) => s.sourceType === 'cpuRank')) {
        const index = Number(slot.id.split('-')[1]) - 1;
        const proc = state.ranked[index];
        assert.ok(proc, `${label}: ${slot.id} rank exists`);
        assert.equal(slot.value, `${proc.cpu.toFixed(1)}%`, `${label}: ${slot.id} matches the latest CPU rank (${proc.name})`);
        assert.equal(slot.compactValue, `${Math.round(proc.cpu)}%`, `${label}: ${slot.id} compact value`);
      }
      assert.equal(state.simEvents, 0, `${label}: strict mode stores no simulated events`);
      assert.equal(state.dom.simBadge, false, `${label}: DOM never shows the SIM badge`);
      assert.equal(state.dom.teleBadge, '实时');
      assert.equal(state.dom.feedBadge, '真实遥测');
      assert.equal(state.dom.topBadge, '真实遥测');
      assert.equal(state.errors, 0, `${label}: renderer has no errors`);
    };
    await p.waitForTimeout(600);
    const first = await sample();
    verify(first, 'first sample');
    assert.equal(first.fallback, false, 'simulation_fallback true was overridden');
    await p.waitForTimeout(2600);
    const second = await sample();
    verify(second, 'second sample');
    assert.ok(second.ts > first.ts, 'a newer host snapshot replaced the previous one');
    assert.ok(second.now - second.ts < 4000, `snapshot timestamp is fresh (${second.now - second.ts} ms old)`);
    assert.ok(second.ticks > first.ticks, 'the live ring keeps rendering');
    await screenshot(p, '29-realtime-64-live.png');
    assert.equal(netUrls.length, 0, `no external HTTP(S) requests in strict live mode: ${netUrls.join(', ')}`);
    assert.equal(unexpectedErrors().length, 0, unexpectedErrors().join('\n'));

    // Ending the companion must switch every channel to "--" and never start a simulation.
    const killAt = Date.now();
    try { companion2.kill(); } catch { /* ignore */ }
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      const u = h.getUi();
      return h.diagnostics().liveMode === false && u.badge === 'offline'
        && u.snapshot.source === 'offline' && u.feedBadge === 'offline'
        && u.slots.every((s) => s.value === '--' && s.compactValue === '--');
    }, null, { timeout: 12000 });
    const disconnected = await sample();
    assert.equal(disconnected.slots.length, 64);
    assert.equal(disconnected.slots.every((s) => s.value === '--' && s.compactValue === '--'), true);
    assert.equal(disconnected.simEvents, 0, 'disconnect never falls back to generated events');
    assert.equal(disconnected.fallback, false);
    assert.equal(disconnected.dom.simBadge, false);
    assert.equal(disconnected.dom.teleBadge, '无遥测源');
    assert.equal(disconnected.dom.feedBadge, '无遥测源');
    await p.waitForTimeout(2600);
    const afterDisconnect = await sample();
    assert.equal(afterDisconnect.slots.every((s) => s.value === '--' && s.compactValue === '--'), true, 'offline channels stay "--"');
    assert.equal(afterDisconnect.simEvents, 0, 'strict mode keeps zero simulated events after disconnect');
    assert.equal(afterDisconnect.badge, 'offline');
    assert.equal(afterDisconnect.feedBadge, 'offline');
    assert.ok(afterDisconnect.ticks > disconnected.ticks, 'ring keeps animating offline');
    console.log(`        realtime64 disconnect to offline took ${Date.now() - killAt} ms`);
    assert.equal(unexpectedErrors().length, 0, unexpectedErrors().join('\n'));
  } finally {
    await live.context.close();
  }
});

await step('Network observatory: exit audit, DNS/proxy signals and optional NextTrace route', async () => {
  await sleep(250);
  const toolCompanion = startCompanion();
  const obs = await newPage({ viewport: { width: 2560, height: 1440 }, locale: 'zh-CN' });
  const p = obs.page;
  try {
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    await p.evaluate((cfg) => window.__CLT_WE__.setProps({
      companion_enabled: true,
      companion_port: String(cfg.port),
      companion_token: cfg.token,
      show_media: false,
    }), { port: companionPort, token: companionToken });
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      return h.diagnostics().liveMode === true && h.getUi().snapshot.source === 'live';
    }, null, { timeout: 22000 });
    await p.evaluate(() => window.__CLT_HUD__.openNetwork());
    await p.locator('.net-dialog').waitFor({ state: 'visible', timeout: 2500 });
    const available = await p.evaluate(() => window.__CLT_HUD__.getUi().networkAuditAvailable);
    if (available) {
      assert.equal(await p.locator('[data-net-tab="audit"]').isVisible(), true);
      await p.locator('[data-net-tab="audit"]').click();
      await p.locator('[data-net-action="audit-run"]').click();
      await p.waitForFunction(() => {
        const u = window.__CLT_HUD__.getUi();
        return u.networkAudit !== null && u.networkAuditPending === false;
      }, null, { timeout: 15000 });
      const audit = await p.evaluate(() => {
        const u = window.__CLT_HUD__.getUi();
        return {
          dryRun: u.networkAudit?.dryRun,
          providers: u.networkAudit?.providers.length ?? 0,
          ok: u.networkAudit?.providers.filter((item) => item.ok).length ?? 0,
          dns: u.networkAudit?.dns.length ?? 0,
          domProviders: document.querySelectorAll('.net-exit-row').length,
          dryText: document.querySelector('[data-net-audit]')?.textContent ?? '',
          signals: [...document.querySelectorAll('[data-net-signal]')].map((el) => el.getAttribute('data-net-signal')),
          toolError: u.networkToolError,
        };
      });
      assert.equal(audit.dryRun, true, 'dry-run companion returns visibly marked fixtures');
      assert.equal(audit.providers, 3);
      assert.equal(audit.ok, 3);
      assert.equal(audit.domProviders, 3);
      assert.ok(audit.dns >= 1, 'DNS egress observations are present');
      assert.match(audit.dryText, /DRY RUN/);
      assert.ok(audit.signals.includes('net_signal_exit_inconsistent'), 'multi-provider IPv4/IPv6 fixture is flagged as different exit views');
      assert.ok(audit.signals.includes('net_signal_dns_match'), 'DNS egress is compared with the exit ASN');
      assert.equal(audit.toolError, '');
      await p.locator('[data-net-quality-target]').fill('1.1.1.1');
      await p.locator('[data-net-action="quality-run"]').click();
      await p.waitForFunction(() => {
        const u = window.__CLT_HUD__.getUi();
        return u.networkQuality !== null && u.networkQualityPending === false;
      }, null, { timeout: 12000 });
      const quality = await p.evaluate(() => {
        const u = window.__CLT_HUD__.getUi();
        return {
          dryRun: u.networkQuality?.dryRun,
          samples: u.networkQuality?.samples.length ?? 0,
          dom: document.querySelectorAll('.net-quality-row').length,
        };
      });
      assert.equal(quality.dryRun, true);
      assert.equal(quality.samples, 3);
      assert.equal(quality.dom, 3);
      await screenshot(p, '31-network-observatory.png');
      await p.locator('[data-net-tab="route"]').click();
      await p.waitForFunction(() => {
        const status = window.__CLT_HUD__.getUi().nextTraceStatus;
        return status !== null && status.available === true;
      }, null, { timeout: 8000 });
      await p.locator('[data-net-route-target]').fill('1.1.1.1');
      await p.locator('[data-net-action="route-run"]').click();
      await p.waitForFunction(() => {
        const u = window.__CLT_HUD__.getUi();
        return u.nextTrace !== null && u.nextTracePending === false;
      }, null, { timeout: 12000 });
      const route = await p.evaluate(() => {
        const u = window.__CLT_HUD__.getUi();
        return {
          dryRun: u.nextTrace?.dryRun,
          target: u.nextTrace?.target,
          hops: u.nextTrace?.hops.length ?? 0,
          dom: document.querySelectorAll('.net-hop').length,
          stop: u.nextTrace?.stopReason,
          text: document.querySelector('[data-net-route-result]')?.textContent ?? '',
        };
      });
      assert.equal(route.dryRun, true);
      assert.equal(route.target, '1.1.1.1');
      assert.equal(route.hops, 4);
      assert.equal(route.dom, 4);
      assert.equal(route.stop, 'destination_reached');
      assert.match(route.text, /DRY RUN/);
      await screenshot(p, '32-nexttrace-route.png');
    } else {
      // Node legacy keeps its five original on-demand probes; the new tabs must
      // be honest about the missing Rust-only capabilities instead of faking data.
      await p.locator('[data-net-tab="audit"]').click();
      assert.match(await p.locator('.net-probe-note').first().innerText(), /v2\.2|Rust/);
      assert.equal(await p.locator('[data-net-action="audit-run"]').isDisabled(), true);
      await p.locator('[data-net-tab="route"]').click();
      assert.equal(await p.locator('[data-net-action="nexttrace-check"]').isDisabled(), true);
    }
    assert.equal(obs.errors.length, 0, obs.errors.join('\n'));
  } finally {
    await obs.context.close();
    try { toolCompanion.kill(); } catch { /* ignore */ }
  }
});

await step('Shipboard themes: OXIDE / HARBOUR / DRIFT on HUD, observatory and Studio', async () => {
  const variants = [
    { id: 'oxide', accent: '#77d3e1', identity: '#7a2832', shot: '33-shipboard-oxide.png' },
    { id: 'harbour', accent: '#8fd3ff', identity: '#1d4e75', shot: '34-shipboard-harbour.png' },
    { id: 'drift', accent: '#d8b36c', identity: '#8a4f1e', shot: '35-shipboard-drift.png' },
  ];
  await sleep(250);
  const toolCompanion = startCompanion();
  const themePage = await newPage({ viewport: { width: 2560, height: 1440 }, locale: 'zh-CN' });
  const p = themePage.page;
  try {
    await p.goto(runtimeUrl);
    await waitRuntime(p);
    for (const v of variants) {
      await p.evaluate((theme) => window.__CLT_WE__.setProps({
        skin: 'shipboard', theme,
      }), v.id);
      await p.waitForFunction((theme) => document.querySelector('.clt-root')?.getAttribute('data-variant') === theme, v.id);
      await p.waitForTimeout(380);
      const look = await p.evaluate(() => {
        const root = document.querySelector('.clt-root');
        const cs = getComputedStyle(root);
        const head = getComputedStyle(document.querySelector('.clt-panel .panel-head'));
        const appearance = window.__CLT_HUD__.getUi().config.appearance;
        const swatch = getComputedStyle(document.querySelector('.el-legend, .net-kpi, .panel-badge, .clt-panel .meter') || root);
        return {
          skin: root.getAttribute('data-skin'),
          variant: root.getAttribute('data-variant'),
          accent: cs.getPropertyValue('--clt-accent').trim(),
          identity: cs.getPropertyValue('--clt-sb-identity').trim(),
          primary: cs.getPropertyValue('--clt-primary').trim(),
          panelHeadBg: head.backgroundImage,
          cssSkin: appearance.skin,
          cssTheme: appearance.theme,
          panelCount: document.querySelectorAll('.clt-panel').length,
          swatchBg: swatch.backgroundColor,
        };
      });
      assert.equal(look.skin, 'shipboard', `${v.id} sets the SHIPBOARD skin`);
      assert.equal(look.variant, v.id);
      assert.equal(look.accent, v.accent, `${v.id} uses its instrument colour`);
      assert.equal(look.identity, v.identity, `${v.id} uses its identity-colour title band`);
      assert.equal(look.cssSkin, 'shipboard');
      assert.equal(look.cssTheme, v.id);
      assert.match(look.panelHeadBg, /gradient/, `${v.id} paints the MFD title strip`);
      assert.ok(look.panelCount >= 6, 'all rail panels keep rendering under the shipboard skin');
      await screenshot(p, v.shot);
    }
    // The original silver skin must remain one property away and unchanged.
    await p.evaluate(() => window.__CLT_WE__.setProps({ skin: 'orbital', theme: 'silver', show_media: false }));
    await p.waitForFunction(() => document.querySelector('.clt-root')?.getAttribute('data-skin') === 'orbital');
    assert.equal(
      await p.evaluate(() => getComputedStyle(document.querySelector('.clt-root')).getPropertyValue('--clt-accent').trim()),
      '#9bcfeb',
      'classic ORBITAL silver is preserved',
    );

    // Observatory hero: OXIDE + dry-run Rust audit (Node legacy keeps its honest lock).
    await p.evaluate((cfg) => window.__CLT_WE__.setProps({
      companion_enabled: true,
      companion_port: String(cfg.port),
      companion_token: cfg.token,
      show_media: false,
      skin: 'shipboard',
      theme: 'oxide',
    }), { port: companionPort, token: companionToken });
    await p.waitForFunction(() => {
      const h = window.__CLT_HUD__;
      return h.diagnostics().liveMode === true && h.getUi().snapshot.source === 'live';
    }, null, { timeout: 22000 });
    await p.evaluate(() => window.__CLT_HUD__.openNetwork());
    await p.locator('.net-dialog').waitFor({ state: 'visible', timeout: 2500 });
    await p.locator('[data-net-tab="audit"]').click();
    const available = await p.evaluate(() => window.__CLT_HUD__.getUi().networkAuditAvailable);
    if (available) {
      await p.locator('[data-net-action="audit-run"]').click();
      await p.waitForFunction(() => {
        const u = window.__CLT_HUD__.getUi();
        return u.networkAudit !== null && u.networkAuditPending === false;
      }, null, { timeout: 15000 });
      await p.locator('[data-net-quality-target]').fill('1.1.1.1');
      await p.locator('[data-net-action="quality-run"]').click();
      await p.waitForFunction(() => {
        const u = window.__CLT_HUD__.getUi();
        return u.networkQuality !== null && u.networkQualityPending === false;
      }, null, { timeout: 12000 });
      assert.equal(await p.locator('[data-net-exit-provider]').count(), 3);
    } else {
      assert.equal(await p.locator('[data-net-action="audit-run"]').isDisabled(), true, 'Node legacy audit stays locked');
    }
    const obsLook = await p.evaluate(() => {
      const root = document.querySelector('.clt-root');
      const dialog = document.querySelector('.net-dialog');
      return {
        variant: root?.getAttribute('data-variant'),
        tabs: document.querySelectorAll('.net-tab').length,
        dialogBg: dialog ? getComputedStyle(dialog).backgroundImage : '',
        auditText: document.querySelector('[data-net-audit]')?.textContent ?? '',
      };
    });
    assert.equal(obsLook.variant, 'oxide');
    assert.ok(obsLook.tabs >= 3, 'LINK / EXIT AUDIT / ROUTE tabs render in the shipboard skin');
    assert.match(obsLook.dialogBg, /gradient/);
    if (available) assert.match(obsLook.auditText, /DRY RUN/);
    await screenshot(p, '36-shipboard-network.png');
    assert.equal(themePage.errors.length, 0, themePage.errors.join('\n'));
  } finally {
    await themePage.context.close();
    try { toolCompanion.kill(); } catch { /* ignore */ }
  }

  // Preset Studio chrome mirrors the same three ship series independently of
  // the HUD slot being authored; the ship theme cards also update the preview.
  await sleep(300);
  const sc = await newPage({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN' });
  const sp = sc.page;
  try {
    await sp.goto(studioUrl(serverPort));
    await sp.locator('.st-root').waitFor();
    await sp.waitForTimeout(900);
    const st = await sp.evaluate(() => {
      const root = document.querySelector('.st-root');
      const cs = getComputedStyle(root);
      return {
        skin: root.getAttribute('data-skin'),
        variant: root.getAttribute('data-variant'),
        select: document.querySelector('[data-studio-theme]')?.value,
        identity: cs.getPropertyValue('--st-sb-identity').trim(),
        accent: cs.getPropertyValue('--st-accent').trim(),
        stored: localStorage.getItem('cltOrbitalStudio.v1.skin'),
        themeCards: document.querySelectorAll('.theme-card').length,
        skinCards: document.querySelectorAll('.skin-card').length,
      };
    });
    assert.equal(st.skin, 'shipboard', 'Studio chrome boots into the SHIPBOARD skin');
    assert.equal(st.variant, 'oxide');
    assert.equal(st.select, 'oxide');
    assert.equal(st.identity, '#7a2832');
    assert.equal(st.accent, '#77d3e1');
    assert.equal(st.stored, 'oxide');
    assert.equal(st.skinCards, 2, 'two surface-skin cards are offered');
    assert.ok(st.themeCards >= 9, 'classic + three ship palettes + custom cards render');

    const switchStudio = async (id, expectedSkin, expectedVariant, expectedAccent) => {
      await sp.locator('[data-studio-theme]').selectOption(id);
      await sp.waitForFunction((value) => document.querySelector('.st-root')?.getAttribute('data-variant') === value, expectedVariant);
      await sp.waitForTimeout(180);
      const info = await sp.evaluate(() => {
        const root = document.querySelector('.st-root');
        const cs = getComputedStyle(root);
        return {
          skin: root.getAttribute('data-skin'),
          variant: root.getAttribute('data-variant'),
          accent: cs.getPropertyValue('--st-accent').trim(),
          select: document.querySelector('[data-studio-theme]')?.value,
          stored: localStorage.getItem('cltOrbitalStudio.v1.skin'),
        };
      });
      assert.equal(info.skin, expectedSkin, `Studio ${id} skin`);
      assert.equal(info.accent, expectedAccent, `Studio ${id} accent`);
      assert.equal(info.select, id);
      assert.equal(info.stored, id, 'Studio chrome choice persists locally');
    };
    await switchStudio('harbour', 'shipboard', 'harbour', '#8fd3ff');
    await switchStudio('drift', 'shipboard', 'drift', '#d8b36c');
    await switchStudio('orbital', 'orbital', 'orbital', '#9bcfeb');
    await switchStudio('oxide', 'shipboard', 'oxide', '#77d3e1');

    // Author a HUD preset through the real UI: SHIPBOARD card + OXIDE palette.
    await sp.locator('[data-skin-choice="shipboard"]').click();
    await sp.waitForTimeout(180);
    assert.equal(await sp.locator('[data-skin-choice="shipboard"]').getAttribute('aria-pressed'), 'true');
    await sp.locator('.theme-card').filter({ hasText: 'OXIDE' }).click();
    await sp.waitForTimeout(220);
    assert.equal(await sp.locator('.theme-card.is-active').filter({ hasText: 'OXIDE' }).count(), 1);
    const preview = sp.frameLocator('.pv-iframe').locator('.clt-root');
    await preview.waitFor({ state: 'attached', timeout: 10000 });
    await sp.waitForFunction(() => {
      const iframe = document.querySelector('.pv-iframe');
      const doc = iframe && iframe.contentDocument;
      return doc?.querySelector('.clt-root')?.getAttribute('data-skin') === 'shipboard';
    }, null, { timeout: 10000 });
    assert.equal(await preview.getAttribute('data-variant'), 'oxide', 'the Studio ship theme updates the live HUD preview');
    await screenshot(sp, '37-studio-shipboard.png');
    assert.equal(sc.errors.length, 0, sc.errors.join('\n'));
  } finally {
    await sc.context.close();
  }
});

/* ------------------------------------------------------------------ */
/* Results + cleanup                                                    */
/* ------------------------------------------------------------------ */
try { await browser.close(); } catch { /* ignore */ }
for (const c of children) { try { c.kill(); } catch { /* ignore */ } }
await sleep(250);
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
const resultJson = JSON.stringify({ when: new Date().toISOString(), browser: 'Chromium (Playwright; local path omitted)', results: results.map((r) => ({ name: r.name, ok: r.ok, ms: r.ms, error: r.error ? String(r.error.message ?? r.error) : undefined })) }, null, 2);
writeFileSync(resolve(artifacts, 'e2e-results.json'), resultJson);
try { writeFileSync(resolve(root, 'docs/e2e-results.json'), resultJson + '\n'); } catch { /* docs folder is optional in a stripped checkout */ }
console.log(`\n[e2e] ${passed}/${results.length} steps passed.`);
if (failed.length) {
  for (const f of failed) console.error(`  FAILED: ${f.name}\n    ${String(f.error?.message ?? f.error)}`);
  process.exit(1);
}
process.exit(0);

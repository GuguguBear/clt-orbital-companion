#!/usr/bin/env node
/**
 * CLT // ORBITAL — optional local Companion Daemon
 *
 * - Binds WebSocket server to 127.0.0.1 ONLY (never 0.0.0.0).
 * - Spawns one persistent Windows PowerShell helper that samples real telemetry
 *   with staggered Windows performance counters (CPU, GPU, memory, disk, NIC,
 *   ports, processes, foreground window).
 * - With explicit --notifications, spawns an additional opt-in helper that
 *   forwards newly arrived Windows toast notifications as clt-hud events.
 * - Pushes snapshots using the clt-hud v1 protocol. No cloud, no accounts.
 *
 * The wallpaper itself stays 100% static front-end; this daemon is separate and
 * optional. Clipboard is never read. Notifications are off unless explicitly
 * requested with --notifications.
 */
import { WebSocketServer, WebSocket } from 'ws';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VERSION = '1.0.0';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: process.env.CLT_COMPANION_PORT ?? '17890' },
    token: { type: 'string', default: process.env.CLT_COMPANION_TOKEN ?? '' },
    interval: { type: 'string', default: process.env.CLT_COMPANION_INTERVAL ?? '2000' },
    'latency-host': { type: 'string', default: process.env.CLT_COMPANION_LATENCY_HOST ?? 'auto' },
    once: { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    'no-controls': { type: 'boolean', default: false },
    'dry-run-controls': { type: 'boolean', default: false },
    notifications: { type: 'boolean', default: false },
    'notifications-test': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`CLT // ORBITAL Companion Daemon ${VERSION}

Usage: node companion/server.mjs [options]
  --port <1024-65535>       Loopback WebSocket port (default 17890)
  --token <text>            Optional shared token; the wallpaper appends ?token=…
  --interval <ms>           Telemetry cadence, 1000-10000 (default 2000)
  --latency-host <host>     ICMP probe target; "auto" = default gateway, "none" = off
  --once                    Collect one snapshot, print JSON, exit
  --no-controls             Disable the optional media-control channel
  --dry-run-controls        Accept media controls without injecting keys (tests)
  --notifications           Read new Windows toast notifications (opt-in; default off)
  --notifications-test      Test only: synthetic notification events, no Windows access
  --verbose                 Log connections and helper diagnostics
  --help

Security: binds 127.0.0.1 only. No data leaves this computer except an optional
ICMP ping to the target above (the default "auto" target is your local gateway).
Notifications are read only after explicit opt-in; toasts present at startup are
ignored, and clipboard contents are never read.`);
  process.exit(0);
}

const port = Number(values.port);
const interval = Number(values.interval);
const token = String(values.token ?? '');
const latencyHost = String(values['latency-host'] ?? 'auto');
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('Invalid --port: expected an integer between 1024 and 65535.');
  process.exit(2);
}
if (!Number.isFinite(interval) || interval < 1000 || interval > 10000) {
  console.error('Invalid --interval: expected 1000-10000 ms.');
  process.exit(2);
}
if (process.platform !== 'win32') {
  console.error('This companion collects Windows telemetry (Wallpaper Engine runs on Windows). Start it on Windows.');
  process.exit(1);
}

const helperPath = resolve(__dirname, 'telemetry.ps1');
if (!existsSync(helperPath)) {
  console.error(`Missing telemetry helper: ${helperPath}`);
  process.exit(1);
}
const mediaControlPath = resolve(__dirname, 'media-control.ps1');
const controlsEnabled = !values['no-controls'] && existsSync(mediaControlPath);
const mediaControlDryRun = values['dry-run-controls'] === true;
const notificationsPath = resolve(__dirname, 'notifications.ps1');
const notificationsTest = values['notifications-test'] === true;
const notificationsRequested = values.notifications === true || notificationsTest;
const notificationsHelperPresent = existsSync(notificationsPath);
const notificationsEnabled = notificationsRequested && !values.once && (notificationsTest || notificationsHelperPresent);
const psExe = existsSync(`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`)
  ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  : 'powershell.exe';

let helper = null;
let closing = false;
let latest = null;
let helperRestartTimer = null;
let lastStderr = '';
let snapshotCount = 0;
const onceWaiters = [];
const clients = new Set();
const MEDIA_CONTROL_ACTIONS = new Set(['prev', 'next', 'playpause', 'volup', 'voldown', 'mute']);
const mediaControlQueue = [];
let mediaControlHelper = null;
let mediaControlBusy = false;
let notificationsHelper = null;
let notificationsRestartTimer = null;
let notificationsReady = notificationsEnabled && notificationsTest;
let notificationsBlocked = false;
let notificationTestSeq = 0;

function helloMessage() {
  return JSON.stringify({
    protocol: 'clt-hud',
    v: 1,
    type: 'hello',
    ts: Date.now(),
    data: {
      server: 'clt-companion',
      version: VERSION,
      capabilities: [
        'host', 'metrics', 'processes', 'network', 'ports', 'activeWindow', 'latency',
        ...(controlsEnabled ? ['controls'] : []),
        ...(notificationsReady ? ['notifications'] : []),
      ],
      // Only optionally enabled sources are advertised; IM, mail and clipboard are never read.
      eventBuckets: notificationsReady ? ['notification'] : [],
    },
  });
}

function snapshotEnvelope(data) {
  return JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'snapshot', ts: Date.now(), data });
}

function eventsEnvelope(data) {
  return JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'events', ts: Date.now(), data });
}

function cleanEventText(value, max) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

/**
 * Normalize notification-only events before forwarding. Content is never logged.
 * The wallpaper still applies its own privacy masking and size limits.
 */
function forwardNotificationEvents(rawEvents) {
  if (!Array.isArray(rawEvents) || !rawEvents.length) return;
  const data = [];
  for (const raw of rawEvents.slice(0, 32)) {
    if (!raw || typeof raw !== 'object' || raw.bucket !== 'notification') continue;
    const app = cleanEventText(raw.app, 80) || 'Windows';
    const title = cleanEventText(raw.title, 240);
    const body = cleanEventText(raw.body, 600);
    if (!title && !body) continue;
    const ts = Number.isFinite(Number(raw.ts)) ? Number(raw.ts) : Date.now();
    const id = cleanEventText(raw.id, 64) || `win-${ts.toString(36)}-${data.length}`;
    data.push({
      id,
      ts,
      bucket: 'notification',
      app,
      title: title || 'Windows notification',
      body,
      severity: 'info',
    });
  }
  if (!data.length) return;
  const payload = eventsEnvelope(data);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 300_000) {
      try { ws.send(payload); } catch { /* close handler cleans up */ }
    }
  }
}

function broadcastHello() {
  const payload = helloMessage();
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 300_000) {
      try { ws.send(payload); } catch { /* close handler cleans up */ }
    }
  }
}

function ensureMediaControlHelper() {
  if (!controlsEnabled || values.once || mediaControlDryRun) return null;
  if (mediaControlHelper && !mediaControlHelper.killed) return mediaControlHelper;
  let child;
  try {
    child = spawn(psExe, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', mediaControlPath,
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    if (values.verbose) console.error(`[companion] failed to start media helper: ${err.message}`);
    return null;
  }
  mediaControlHelper = child;
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const text = line.trim();
    if (text !== 'ok' && text !== 'err') return;
    if (text === 'err' && values.verbose) console.warn('[companion] media control action failed');
    mediaControlBusy = false;
    pumpMediaControls();
  });
  child.stderr.on('data', (chunk) => {
    if (values.verbose) process.stderr.write(chunk);
  });
  child.on('error', (err) => {
    if (mediaControlHelper === child) {
      mediaControlHelper = null;
      mediaControlBusy = false;
      mediaControlQueue.length = 0;
    }
    if (values.verbose) console.error(`[companion] media helper error: ${err.message}`);
  });
  child.on('exit', () => {
    if (mediaControlHelper === child) {
      mediaControlHelper = null;
      mediaControlBusy = false;
      mediaControlQueue.length = 0;
    }
  });
  return child;
}

function pumpMediaControls() {
  if (mediaControlBusy || !mediaControlQueue.length) return;
  if (!controlsEnabled) {
    mediaControlQueue.length = 0;
    return;
  }
  const action = mediaControlQueue.shift();
  mediaControlBusy = true;
  if (mediaControlDryRun) {
    if (values.verbose) console.log(`[companion] media control ${action} (dry-run)`);
    setTimeout(() => {
      mediaControlBusy = false;
      pumpMediaControls();
    }, 20);
    return;
  }
  const proc = ensureMediaControlHelper();
  if (!proc || !proc.stdin || proc.stdin.destroyed) {
    mediaControlBusy = false;
    mediaControlQueue.length = 0;
    return;
  }
  try {
    proc.stdin.write(action + '\n');
  } catch {
    mediaControlBusy = false;
    mediaControlQueue.length = 0;
    try { proc.kill(); } catch { /* ignore */ }
  }
}

function queueMediaControl(action) {
  if (!controlsEnabled || !MEDIA_CONTROL_ACTIONS.has(action)) return;
  if (mediaControlQueue.length >= 8) return;
  mediaControlQueue.push(action);
  pumpMediaControls();
}

function scheduleNotificationsRestart() {
  if (!notificationsEnabled || notificationsTest || notificationsBlocked || closing) return;
  if (notificationsRestartTimer) return;
  notificationsRestartTimer = setTimeout(() => {
    notificationsRestartTimer = null;
    startNotificationsHelper();
  }, 2000);
}

function setNotificationsReady(ready) {
  if (notificationsReady === ready) return;
  notificationsReady = ready;
  broadcastHello();
}

function startNotificationsHelper() {
  if (!notificationsEnabled || notificationsTest || notificationsBlocked || closing) return;
  if (notificationsHelper && !notificationsHelper.killed) return;
  let child;
  try {
    child = spawn(psExe, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', notificationsPath, '-IntervalMs', '1000',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (values.verbose) console.error(`[companion] failed to start notifications helper: ${err.message}`);
    scheduleNotificationsRestart();
    return;
  }
  notificationsHelper = child;
  let notificationsStderr = '';
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text.startsWith('{')) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      notificationsBlocked = false;
      if (!notificationsReady) {
        notificationsReady = true;
        broadcastHello();
        console.log('[companion] Windows notifications: live (new toasts only; existing ignored)');
      }
    } else if (msg.type === 'events') {
      forwardNotificationEvents(msg.data);
    } else if (msg.type === 'unavailable') {
      notificationsBlocked = true;
      const reason = cleanEventText(msg.reason, 80) || 'unavailable';
      setNotificationsReady(false);
      console.warn(`[companion] Windows notifications unavailable (${reason}); restart after granting access`);
    }
  });
  child.stderr.on('data', (chunk) => {
    notificationsStderr = (notificationsStderr + chunk.toString('utf8')).slice(-2000);
    if (values.verbose) process.stderr.write(chunk);
  });
  child.on('error', (err) => {
    if (notificationsHelper === child) notificationsHelper = null;
    if (values.verbose) console.error(`[companion] notifications helper error: ${err.message}`);
    scheduleNotificationsRestart();
  });
  child.on('exit', (code) => {
    if (notificationsHelper === child) notificationsHelper = null;
    if (closing) return;
    if (notificationsReady) {
      setNotificationsReady(false);
      console.warn('[companion] Windows notifications disconnected; retrying');
    }
    if (notificationsBlocked) return;
    if (values.verbose) console.error(`[companion] notifications helper exited (code ${code})${notificationsStderr ? `; ${notificationsStderr.slice(-400)}` : ''}`);
    scheduleNotificationsRestart();
  });
}

function startHelper() {
  if (closing) return;
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    helperPath,
    '-IntervalMs',
    String(interval),
    '-LatencyHost',
    latencyHost,
  ];
  helper = spawn(psExe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  lastStderr = '';
  const rl = createInterface({ input: helper.stdout });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text.startsWith('{')) return;
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    if (!data || data.source !== 'live' || !data.metrics || !data.host) return;
    latest = data;
    snapshotCount += 1;
    const payload = snapshotEnvelope(data);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 300_000) {
        try { ws.send(payload); } catch { /* close handler cleans up */ }
      }
    }
    if (snapshotCount === 1) {
      if (values.once) {
        for (const w of onceWaiters.splice(0)) w(data);
      } else {
        console.log(`[companion] telemetry live · ${data.host.hostname} · ${data.host.cpuModel}`);
        const temp = data.metrics.cpuTemp;
        console.log(temp == null
          ? '[companion] cpu temperature: -- (AMD Ryzen needs the administrator shortcut)'
          : `[companion] cpu temperature: ${temp.toFixed(1)}°C`);
      }
    }
    if (values.verbose && snapshotCount % 10 === 0) {
      console.log(`[companion] snapshot #${snapshotCount} · cpu ${data.metrics.cpuLoad}% · ws clients ${clients.size}`);
    }
  });
  helper.stderr.on('data', (chunk) => {
    lastStderr = (lastStderr + chunk.toString('utf8')).slice(-4000);
    if (values.verbose) process.stderr.write(chunk);
  });
  helper.on('error', (err) => {
    console.error(`[companion] failed to start PowerShell helper: ${err.message}`);
  });
  helper.on('exit', (code) => {
    helper = null;
    if (closing) return;
    console.error(`[companion] telemetry helper exited (code ${code}); restarting in 2 s`);
    if (lastStderr && values.verbose) console.error(lastStderr.slice(-1200));
    if (values.once) process.exit(1);
    helperRestartTimer = setTimeout(startHelper, 2000);
  });
}

function cleanup(code = 0) {
  if (closing) return;
  closing = true;
  if (helperRestartTimer) clearTimeout(helperRestartTimer);
  if (notificationsRestartTimer) clearTimeout(notificationsRestartTimer);
  try { helper?.kill(); } catch { /* ignore */ }
  try { mediaControlHelper?.kill(); } catch { /* ignore */ }
  try { notificationsHelper?.kill(); } catch { /* ignore */ }
  for (const ws of clients) {
    try { ws.close(1001, 'companion stopping'); } catch { /* ignore */ }
  }
  try { wss?.close(); } catch { /* ignore */ }
  process.exitCode = code;
  setTimeout(() => process.exit(code), 80);
}

let wss = null;

if (values.once) {
  const timeout = setTimeout(() => {
    console.error('[companion] timed out waiting for the first telemetry snapshot.');
    cleanup(1);
  }, 30000);
  onceWaiters.push((data) => {
    clearTimeout(timeout);
    console.log(JSON.stringify(data, null, 2));
    cleanup(0);
  });
  startHelper();
} else {
  wss = new WebSocketServer({ host: '127.0.0.1', port });
  wss.on('listening', () => {
    console.log(`[companion] CLT // ORBITAL Companion ${VERSION}`);
    console.log(`[companion] WebSocket: ws://127.0.0.1:${port}  (loopback only${token ? ', token required' : ', no token'})`);
    console.log(`[companion] cadence: ${interval} ms · latency probe: ${latencyHost} · Ctrl+C to stop`);
    console.log('[companion] no data is uploaded; clipboard is never read. Notifications are off unless --notifications is used.');
    if (notificationsRequested && !notificationsTest && !notificationsHelperPresent) {
      console.error(`[companion] notifications helper missing: ${notificationsPath}; notifications disabled.`);
    }
    if (notificationsTest) {
      console.log('[companion] Windows notifications: test mode (synthetic events only; no Windows access)');
    } else if (!notificationsRequested) {
      console.log('[companion] Windows notifications: off (opt-in with --notifications)');
    } else if (notificationsEnabled) {
      console.log('[companion] Windows notifications: starting (existing toasts will be ignored)');
    } else {
      console.log('[companion] Windows notifications: unavailable');
    }
    if (values.verbose) console.log(`[companion] media controls: ${controlsEnabled ? (mediaControlDryRun ? 'dry-run' : 'enabled') : 'disabled'}`);
  });
  wss.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[companion] port ${port} is already in use. Choose another --port and set companion_port accordingly.`);
    } else {
      console.error(`[companion] server error: ${err.message}`);
    }
    cleanup(1);
  });
  wss.on('connection', (ws, req) => {
    let provided = '';
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      provided = reqUrl.searchParams.get('token') ?? '';
    } catch { /* ignore */ }
    if (token && provided !== token) {
      try { ws.close(1008, 'unauthorized'); } catch { /* ignore */ }
      if (values.verbose) console.warn('[companion] rejected client: bad token');
      return;
    }
    clients.add(ws);
    if (values.verbose) console.log(`[companion] client connected (${clients.size} active)`);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      if (String(raw).length > 2000) return;
      try {
        const msg = JSON.parse(String(raw));
        if (msg && msg.protocol === 'clt-hud' && msg.type === 'ping') {
          ws.send(JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'pong', ts: Date.now() }));
        } else if (msg && msg.protocol === 'clt-hud' && msg.v === 1 && msg.type === 'control' && typeof msg.action === 'string') {
          queueMediaControl(msg.action);
        } else if (notificationsTest && msg && msg.protocol === 'clt-hud' && msg.v === 1 && msg.type === 'test-notification') {
          const ts = Date.now();
          forwardNotificationEvents([{
            id: `test-${ts.toString(36)}-${notificationTestSeq++}`,
            ts,
            bucket: 'notification',
            app: cleanEventText(msg.app, 80) || 'CLT E2E',
            title: cleanEventText(msg.title, 240) || 'Test notification',
            body: cleanEventText(msg.body, 600),
            severity: 'info',
          }]);
        }
      } catch { /* ignore non-JSON client chatter */ }
    });
    ws.on('close', () => {
      clients.delete(ws);
      if (values.verbose) console.log(`[companion] client disconnected (${clients.size} active)`);
    });
    ws.on('error', () => { clients.delete(ws); });
    try {
      ws.send(helloMessage());
      if (latest) ws.send(snapshotEnvelope(latest));
    } catch { /* ignore */ }
  });
  const heartbeat = setInterval(() => {
    for (const ws of clients) {
      if (ws.isAlive === false) {
        try { ws.terminate(); } catch { /* ignore */ }
        clients.delete(ws);
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 30000);
  wss.on('close', () => clearInterval(heartbeat));
  startHelper();
  if (controlsEnabled && !mediaControlDryRun) ensureMediaControlHelper();
  if (notificationsEnabled && !notificationsTest) startNotificationsHelper();
}

process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));
process.on('SIGBREAK', () => cleanup(0));

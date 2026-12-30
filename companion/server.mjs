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
 * - With explicit --allow-process-control, accepts validated kill-process
 *   requests from same-origin local wallpaper pages (or non-browser clients)
 *   and executes them through a separate whitelist-only PowerShell helper.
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
    'allow-process-control': { type: 'boolean', default: false },
    'probe-host': { type: 'string', default: process.env.CLT_NET_PROBE_HOST ?? '223.5.5.5' },
    'probe-dns': { type: 'string', default: process.env.CLT_NET_PROBE_DNS ?? 'example.com' },
    'probe-url': { type: 'string', default: process.env.CLT_NET_PROBE_URL ?? 'https://example.com/' },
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
  --dry-run-controls        Accept media/process controls without side effects (tests)
  --allow-process-control   Allow the wallpaper to terminate non-protected processes (opt-in; requires --token)
  --probe-host <host>       Public ICMP target for on-demand probes (default 223.5.5.5)
  --probe-dns <host>        DNS/TCP target for on-demand probes (default example.com)
  --probe-url <url>         URL for the curl-based HTTP/TLS probe (default https://example.com/)
  --notifications           Read new Windows toast notifications (opt-in; default off)
  --notifications-test      Test only: synthetic notification events, no Windows access
  --verbose                 Log connections and helper diagnostics
  --help

Security: binds 127.0.0.1 only. No data leaves this computer except optional
ICMP probes and on-demand network diagnostics (which require a shared token and
run only when the wallpaper requests them). Notifications are read only after
explicit opt-in; toasts present at startup are ignored, and clipboard contents
are never read.`);
  process.exit(0);
}

const port = Number(values.port);
const interval = Number(values.interval);
const token = String(values.token ?? '');
const latencyHost = String(values['latency-host'] ?? 'auto');
const probeHost = String(values['probe-host'] ?? '').trim();
const probeDns = String(values['probe-dns'] ?? '').trim();
const probeUrl = String(values['probe-url'] ?? '').trim();
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('Invalid --port: expected an integer between 1024 and 65535.');
  process.exit(2);
}
if (!Number.isFinite(interval) || interval < 1000 || interval > 10000) {
  console.error('Invalid --interval: expected 1000-10000 ms.');
  process.exit(2);
}
if (!/^[A-Za-z0-9.:_-]{1,120}$/.test(probeHost)) {
  console.error('Invalid --probe-host: expected a hostname or IP address without spaces.');
  process.exit(2);
}
if (!/^[A-Za-z0-9.-]{1,160}$/.test(probeDns)) {
  console.error('Invalid --probe-dns: expected a hostname.');
  process.exit(2);
}
try {
  const u = new URL(probeUrl);
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || probeUrl.length > 300) throw new Error('unsupported');
} catch {
  console.error('Invalid --probe-url: expected an http:// or https:// URL.');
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
const processControlPath = resolve(__dirname, 'process-control.ps1');
const processControlsHelperPresent = existsSync(processControlPath);
const processControlsRequested = values['allow-process-control'] === true;
// A shared token is mandatory for destructive controls: file:// wallpaper pages
// and remote sandboxed iframes can both present Origin: null, so Origin alone
// is not sufficient authentication. With a token, only clients that know it can
// connect at all.
const processControlsEnabled = processControlsRequested && processControlsHelperPresent && !values.once && token.length > 0;
const processControlDryRun = values['dry-run-controls'] === true;
const netProbePath = resolve(__dirname, 'net-probe.ps1');
const netProbeHelperPresent = existsSync(netProbePath);
const netProbesEnabled = netProbeHelperPresent && !values.once && token.length > 0;
const netProbeDryRun = values['dry-run-controls'] === true;
const notificationsPath = resolve(__dirname, 'notifications.ps1');
const notificationsTest = values['notifications-test'] === true;
const notificationsRequested = values.notifications === true || notificationsTest;
const notificationsHelperPresent = existsSync(notificationsPath);
const notificationsEnabled = notificationsRequested && !values.once && (notificationsTest || notificationsHelperPresent);
const psExe = existsSync(`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`)
  ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  : 'powershell.exe';
const curlPath = resolve(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'curl.exe');
const curlAvailable = existsSync(curlPath);

let helper = null;
let closing = false;
let latest = null;
let helperRestartTimer = null;
let lastStderr = '';
let snapshotCount = 0;
const onceWaiters = [];
const clients = new Set();
const MEDIA_CONTROL_ACTIONS = new Set(['prev', 'next', 'playpause', 'volup', 'voldown', 'mute']);
const PROTECTED_PROCESS_NAMES = new Set([
  'system', 'idle', 'registry', 'memory compression', 'secure system',
  'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'lsm',
  'msmpeng', 'fontdrvhost',
]);
const NET_PROBE_KINDS = new Set(['ping-gateway', 'ping-public', 'dns', 'tcp', 'http']);
const mediaControlQueue = [];
let mediaControlHelper = null;
let mediaControlBusy = false;
let processControlHelper = null;
let processControlBusy = false;
let processControlCurrent = null;
const processControlQueue = [];
let netProbeChild = null;
let netProbeTimer = null;
let netProbeBusy = false;
let notificationsHelper = null;
let notificationsRestartTimer = null;
let notificationsReady = notificationsEnabled && notificationsTest;
let notificationsBlocked = false;
let notificationTestSeq = 0;

/**
 * Browser pages loaded from the local wallpaper (file:// → Origin: null) or a
 * loopback dev server may ask for privileged controls when the operator opted
 * in. Remote web pages must never gain these capabilities just by finding the
 * loopback port; a shared token is the mandatory authentication layer.
 */
function processOriginAllowed(origin) {
  if (!origin) return true; // Non-browser local clients (tests, CLI tools)
  if (origin === 'null' || origin.startsWith('file://')) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:')
      && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname);
  } catch {
    return false;
  }
}

function processControlAvailableFor(ws) {
  return processControlsEnabled && Boolean(ws && ws.cltOriginTrusted);
}

function netProbeAvailableFor(ws) {
  return netProbesEnabled && Boolean(ws && ws.cltOriginTrusted);
}

function helloMessage(ws) {
  const processControlAvailable = processControlAvailableFor(ws);
  const netProbeAvailable = netProbeAvailableFor(ws);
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
        ...(processControlAvailable ? ['process-controls'] : []),
        ...(netProbeAvailable ? ['net-probes'] : []),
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

function controlResultEnvelope(data) {
  return JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'control-result', ts: Date.now(), data });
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
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 300_000) {
      try { ws.send(helloMessage(ws)); } catch { /* close handler cleans up */ }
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

function normalizeProcessName(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/\.exe$/i, '') : '';
}

function sendControlResult(ws, data) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try { ws.send(controlResultEnvelope(data)); } catch { /* close handler cleans up */ }
}

function failProcessControl(entry, reason) {
  if (!entry) return;
  sendControlResult(entry.ws, {
    requestId: entry.requestId,
    action: 'kill-process',
    ok: false,
    pid: entry.pid,
    name: entry.name,
    reason,
  });
}

function failAllProcessControls(reason) {
  const pending = [];
  if (processControlCurrent) pending.push(processControlCurrent);
  pending.push(...processControlQueue.splice(0));
  processControlCurrent = null;
  processControlBusy = false;
  for (const entry of pending) failProcessControl(entry, reason);
}

function ensureProcessControlHelper() {
  if (!processControlsEnabled || closing) return null;
  if (processControlHelper && !processControlHelper.killed) return processControlHelper;
  let child;
  try {
    child = spawn(psExe, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', processControlPath,
      ...(processControlDryRun ? ['-DryRun'] : []),
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    if (values.verbose) console.error(`[companion] failed to start process-control helper: ${err.message}`);
    return null;
  }
  processControlHelper = child;
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const entry = processControlCurrent;
    if (!entry) return;
    let result = null;
    try { result = JSON.parse(line); } catch { result = null; }
    processControlCurrent = null;
    processControlBusy = false;
    if (!result || typeof result !== 'object') {
      failProcessControl(entry, 'helper-error');
    } else {
      const ok = result.ok === true;
      const reason = typeof result.reason === 'string' && /^[a-z-]{1,32}$/.test(result.reason) ? result.reason : 'kill-failed';
      sendControlResult(entry.ws, {
        requestId: entry.requestId,
        action: 'kill-process',
        ok,
        pid: entry.pid,
        name: entry.name,
        ...(ok ? {} : { reason }),
      });
      if (values.verbose) {
        console.log(`[companion] process control kill-process ${entry.pid} (${entry.name}) ${ok ? 'ok' : reason}${processControlDryRun ? ' (dry-run)' : ''}`);
      }
    }
    pumpProcessControls();
  });
  child.stderr.on('data', (chunk) => {
    if (values.verbose) process.stderr.write(chunk);
  });
  child.on('error', (err) => {
    if (processControlHelper === child) processControlHelper = null;
    if (values.verbose) console.error(`[companion] process-control helper error: ${err.message}`);
    failAllProcessControls('helper-error');
  });
  child.on('exit', () => {
    if (processControlHelper === child) processControlHelper = null;
    if (processControlCurrent || processControlQueue.length) {
      failAllProcessControls('helper-error');
    }
  });
  return child;
}

function pumpProcessControls() {
  if (processControlBusy) return;
  if (!processControlCurrent && !processControlQueue.length) return;
  if (!processControlsEnabled) {
    failAllProcessControls('disabled');
    return;
  }
  const proc = ensureProcessControlHelper();
  if (!proc || !proc.stdin || proc.stdin.destroyed) {
    failAllProcessControls('helper-error');
    return;
  }
  if (!processControlCurrent) processControlCurrent = processControlQueue.shift();
  processControlBusy = true;
  try {
    proc.stdin.write(`${JSON.stringify({
      requestId: processControlCurrent.requestId,
      action: 'kill-process',
      pid: processControlCurrent.pid,
      name: processControlCurrent.name,
    })}\n`);
  } catch {
    const entry = processControlCurrent;
    processControlCurrent = null;
    processControlBusy = false;
    failProcessControl(entry, 'helper-error');
    try { proc.kill(); } catch { /* ignore */ }
  }
}

function handleProcessControlRequest(ws, msg) {
  const numericPid = Number(msg.pid);
  const pid = Number.isSafeInteger(numericPid) ? numericPid : 0;
  const name = typeof msg.name === 'string'
    ? msg.name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80)
    : '';
  const requestId = typeof msg.requestId === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(msg.requestId)
    ? msg.requestId
    : '';
  const normalized = normalizeProcessName(name);
  const reject = (reason) => {
    sendControlResult(ws, {
      requestId,
      action: 'kill-process',
      ok: false,
      pid,
      name: name || 'unknown',
      reason,
    });
    if (values.verbose) console.warn(`[companion] process control rejected (${reason})`);
  };
  if (!processControlsEnabled) return reject('disabled');
  if (!processControlAvailableFor(ws)) return reject('forbidden-origin');
  if (!requestId) return reject('bad-request');
  if (!Number.isSafeInteger(numericPid) || pid < 4 || pid > 2147483647) return reject('invalid-pid');
  if (!normalized || normalized.length > 80) return reject('invalid-name');
  if (pid === process.pid || PROTECTED_PROCESS_NAMES.has(normalized)) return reject('protected');
  if (processControlBusy || processControlQueue.length >= 8) return reject('busy');
  processControlQueue.push({ ws, requestId, pid, name });
  pumpProcessControls();
}

function cleanNetProbeMetrics(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of ['sent', 'received', 'port', 'httpStatus']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) {
      out[key] = Math.max(0, Math.min(1_000_000, Math.round(raw[key])));
    }
  }
  for (const key of ['lossPct', 'minMs', 'avgMs', 'maxMs', 'jitterMs', 'durationMs', 'dnsMs', 'connectMs', 'tlsMs', 'ttfbMs', 'totalMs']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) {
      out[key] = Math.max(0, Math.min(3_600_000, raw[key]));
    }
  }
  if (Array.isArray(raw.addresses)) {
    out.addresses = raw.addresses
      .filter((item) => typeof item === 'string')
      .map((item) => item.slice(0, 64))
      .slice(0, 4);
  }
  return out;
}

function runNetProbeChild(ws, entry, child, options) {
  netProbeChild = child;
  let stdout = '';
  let finished = false;
  const finish = (ok, result, reason) => {
    if (finished) return;
    finished = true;
    if (netProbeTimer) {
      clearTimeout(netProbeTimer);
      netProbeTimer = null;
    }
    if (netProbeChild === child) netProbeChild = null;
    netProbeBusy = false;
    try { child.kill(); } catch { /* ignore */ }
    sendControlResult(ws, {
      requestId: entry.requestId,
      action: 'net-probe',
      ok,
      probe: entry.probe,
      target: entry.target,
      ...(ok ? { result } : { reason }),
    });
    if (values.verbose) console.log(`[companion] net probe ${entry.probe} ${ok ? 'ok' : reason}`);
  };
  child.stdout.on('data', (chunk) => { stdout = (stdout + chunk.toString('utf8')).slice(-12000); });
  child.stderr.on('data', (chunk) => {
    if (values.verbose) process.stderr.write(chunk);
  });
  child.on('error', () => finish(false, null, 'helper-error'));
  child.on('exit', (code) => {
    if (finished) return;
    if (options.kind === 'http') {
      const line = stdout.trim().split(/\r?\n/).pop() ?? '';
      const parts = line.split('\t');
      const nums = parts.map(Number);
      if (code !== 0 || parts.length < 6 || !nums.every(Number.isFinite) || nums[0] <= 0) {
        finish(false, null, 'http-failed');
        return;
      }
      finish(true, cleanNetProbeMetrics({
        httpStatus: nums[0],
        dnsMs: Math.round(nums[1] * 1000),
        connectMs: Math.round(nums[2] * 1000),
        tlsMs: Math.round(nums[3] * 1000),
        ttfbMs: Math.round(nums[4] * 1000),
        totalMs: Math.round(nums[5] * 1000),
      }), '');
      return;
    }
    const line = stdout.trim().split(/\r?\n/).map((item) => item.trim()).filter((item) => item.startsWith('{')).pop();
    let parsed = null;
    try { parsed = JSON.parse(line); } catch { parsed = null; }
    if (!parsed || typeof parsed !== 'object') {
      finish(false, null, 'helper-error');
      return;
    }
    if (parsed.ok !== true) {
      finish(false, null, typeof parsed.reason === 'string' && /^[a-z-]{1,32}$/.test(parsed.reason) ? parsed.reason : 'probe-failed');
      return;
    }
    finish(true, cleanNetProbeMetrics(parsed), '');
  });
  netProbeTimer = setTimeout(() => {
    try { child.kill(); } catch { /* ignore */ }
    finish(false, null, 'timeout');
  }, options.timeoutMs);
}

function handleNetProbeRequest(ws, msg) {
  const requestId = typeof msg.requestId === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(msg.requestId)
    ? msg.requestId
    : '';
  const probe = typeof msg.probe === 'string' ? msg.probe : '';
  const reject = (reason) => {
    sendControlResult(ws, {
      requestId,
      action: 'net-probe',
      ok: false,
      probe: NET_PROBE_KINDS.has(probe) ? probe : 'unknown',
      target: '',
      reason,
    });
    if (values.verbose) console.warn(`[companion] net probe rejected (${reason})`);
  };
  if (!netProbesEnabled) return reject('disabled');
  if (!netProbeAvailableFor(ws)) return reject('forbidden-origin');
  if (!requestId) return reject('bad-request');
  if (!NET_PROBE_KINDS.has(probe)) return reject('bad-request');
  if (netProbeBusy) return reject('busy');

  let target = '';
  if (probe === 'ping-gateway') {
    target = netProbeDryRun ? '192.0.2.1' : String(latest?.network?.gateway ?? '').trim();
    if (!/^[A-Za-z0-9.:_-]{1,120}$/.test(target)) return reject('no-gateway');
  } else if (probe === 'ping-public') {
    target = probeHost;
  } else if (probe === 'dns' || probe === 'tcp') {
    target = probeDns;
  } else {
    target = probeUrl;
  }
  if (probe === 'http' && !netProbeDryRun && !curlAvailable) return reject('unavailable');

  const entry = { requestId, probe, target };
  netProbeBusy = true;
  if (netProbeDryRun) {
    const mock = probe === 'dns'
      ? { addresses: ['192.0.2.10', '192.0.2.11'], durationMs: 12 }
      : probe === 'tcp'
        ? { port: 443, durationMs: 9 }
        : probe === 'http'
          ? { httpStatus: 200, dnsMs: 4, connectMs: 7, tlsMs: 12, ttfbMs: 38, totalMs: 44 }
          : { sent: 4, received: 4, lossPct: 0, minMs: 0.8, avgMs: 1.5, maxMs: 2.2, jitterMs: 0.4 };
    setTimeout(() => {
      netProbeBusy = false;
      if (closing) return;
      sendControlResult(ws, {
        requestId,
        action: 'net-probe',
        ok: true,
        probe,
        target,
        result: cleanNetProbeMetrics(mock),
      });
      if (values.verbose) console.log(`[companion] net probe ${probe} ok (dry-run)`);
    }, 90);
    return;
  }

  if (probe === 'http') {
    const args = [
      '--silent', '--show-error', '--output', process.platform === 'win32' ? 'NUL' : '/dev/null',
      '--connect-timeout', '4', '--max-time', '8',
      '--write-out', '%{http_code}\t%{time_namelookup}\t%{time_connect}\t%{time_appconnect}\t%{time_starttransfer}\t%{time_total}',
      target,
    ];
    let child;
    try {
      child = spawn(curlPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      netProbeBusy = false;
      reject('unavailable');
      return;
    }
    runNetProbeChild(ws, entry, child, { kind: 'http', timeoutMs: 11000 });
    return;
  }

  const action = probe === 'dns' ? 'dns' : probe === 'tcp' ? 'tcp' : 'ping';
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', netProbePath,
    '-Action', action,
    '-Target', target,
  ];
  if (action === 'tcp') args.push('-Port', '443');
  if (action === 'ping') args.push('-Count', '4', '-TimeoutMs', '1000');
  let child;
  try {
    child = spawn(psExe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    netProbeBusy = false;
    reject('helper-error');
    return;
  }
  runNetProbeChild(ws, entry, child, { kind: action, timeoutMs: action === 'ping' ? 12000 : 8000 });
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
    ? '[companion] cpu temperature: -- (AMD Ryzen temperature needs the full launcher / administrator mode)'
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
  try { processControlHelper?.kill(); } catch { /* ignore */ }
  if (netProbeTimer) { clearTimeout(netProbeTimer); netProbeTimer = null; }
  try { netProbeChild?.kill(); } catch { /* ignore */ }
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
    console.log('[companion] no data is uploaded; clipboard is never read. On-demand probes require a shared token and only run when requested.');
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
    if (processControlsRequested && !processControlsHelperPresent) {
      console.error(`[companion] process-control helper missing: ${processControlPath}; process controls disabled.`);
    } else if (processControlsRequested && !token) {
  console.error('[companion] process controls need a shared secret: add --token <secret> (start-companion.cmd generates one automatically); process controls disabled.');
    }
    const processStatus = processControlsEnabled
      ? `enabled${processControlDryRun ? ' (dry-run)' : ''} · token + allowed origin required`
      : processControlsRequested
        ? 'disabled (requires --token and process-control helper)'
        : 'off (opt-in with --allow-process-control --token)';
    console.log(`[companion] process controls: ${processStatus}`);
    if (!netProbeHelperPresent) {
      console.log('[companion] network probes: off (helper missing)');
    } else {
      console.log(`[companion] network probes: ${netProbesEnabled ? `on-demand${netProbeDryRun ? ' (dry-run)' : ''} · token required` : 'off (requires --token)'}`);
    }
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
    const requestOrigin = req?.headers?.origin ?? '';
    ws.cltOriginTrusted = processOriginAllowed(requestOrigin);
    if ((processControlsEnabled || netProbesEnabled) && !ws.cltOriginTrusted && values.verbose) {
      console.warn('[companion] privileged controls unavailable for this client origin');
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
          if (msg.action === 'kill-process') handleProcessControlRequest(ws, msg);
          else if (msg.action === 'net-probe') handleNetProbeRequest(ws, msg);
          else queueMediaControl(msg.action);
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
      ws.send(helloMessage(ws));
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

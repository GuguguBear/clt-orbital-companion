#!/usr/bin/env node
/**
 * Standalone launcher for the local AI Bridge (development / advanced use).
 * Normal users launch it through companion/server.mjs --ai-bridge (the 03
 * full-feature launcher does this automatically).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AI_BRIDGE_VERSION, startAiBridge } from './bridge.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const { values } = parseArgs({
  options: {
    port: { type: 'string', default: process.env.CLT_AI_PORT ?? '17891' },
    token: { type: 'string', default: process.env.CLT_AI_TOKEN ?? '' },
    'data-dir': { type: 'string', default: process.env.CLT_AI_DATA_DIR ?? '' },
    assistant: { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`CLT // ORBITAL AI Bridge (standalone) ${AI_BRIDGE_VERSION}

Usage: node ai/standalone.mjs [options]
  --port <port>       Loopback console/API port (default 17891)
  --token <secret>    Shared local token (default: CLT_AI_TOKEN, else .clt-process-token)
  --data-dir <dir>    Config/model cache directory (default: %APPDATA%\\CLT-ORBITAL)
  --assistant         Enable the desktop assistant voice (Windows hotkey/tray, local speech recognition and TTS)
  --verbose           Log connection and refresh diagnostics
  --help

The normal launcher is the 03 full-feature companion shortcut. The standalone
mode does not collect telemetry; it only hosts the vendor console and HUD state.
Provider API credentials are stored locally and are never sent to the wallpaper.`);
  process.exit(0);
}

const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('Invalid --port: expected an integer between 1024 and 65535.');
  process.exit(2);
}

let token = String(values.token ?? '').trim();
if (!token) {
  const tokenFile = resolve(root, '.clt-process-token');
  if (existsSync(tokenFile)) {
    const res = spawnSync(process.execPath, [resolve(root, 'companion', 'process-token.mjs')], { cwd: root, encoding: 'utf8' });
    if (res.status !== 0) {
      console.error('[ai] could not read the local shared token.');
      process.exit(1);
    }
    token = res.stdout.trim();
    console.log('[ai] using the local shared token from .clt-process-token (fits the companion launcher).');
  } else {
    console.error('[ai] no token supplied. Pass --token <secret> or run the full companion launcher 03 first.');
    process.exit(2);
  }
}
if (token.length < 16) {
  console.error('Invalid --token: use at least 16 characters. The companion launcher generates a strong token automatically.');
  process.exit(2);
}

let bridge;
try {
  bridge = await startAiBridge({
    port,
    token,
    dataDir: values['data-dir'] || undefined,
    verbose: values.verbose === true,
    assistant: values.assistant === true,
  });
} catch (err) {
  console.error(`[ai] could not start AI Bridge: ${err.message}`);
  process.exit(1);
}

console.log(`[ai] Open ${bridge.httpUrl ?? `http://127.0.0.1:${bridge.port}/`} and enter the local shared token.`);
console.log('[ai] Provider API keys are stored only on this computer. Ctrl+C to stop.');

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  try { await bridge.close(); } catch { /* ignore */ }
  process.exit(code);
}
process.on('SIGINT', () => { void stop(0); });
process.on('SIGTERM', () => { void stop(0); });
process.on('SIGBREAK', () => { void stop(0); });

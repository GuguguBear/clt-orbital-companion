#!/usr/bin/env node
/**
 * Print (and on first run create) the local shared token used by the full
 * companion launcher for process control and on-demand network diagnostics.
 * The token lives in `.clt-process-token` at the
 * repository root, which is ignored by git. It never leaves this computer.
 *
 * Usage: node companion/process-token.mjs
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tokenPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.clt-process-token');
let token = '';
try {
  token = readFileSync(tokenPath, 'utf8').trim();
} catch {
  token = '';
}
if (!/^[a-f0-9]{48}$/.test(token)) {
  token = randomBytes(24).toString('hex');
  try {
    writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    console.error(`[companion] could not write local token file: ${err.message}`);
    process.exit(1);
  }
}
process.stdout.write(token);

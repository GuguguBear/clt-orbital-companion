#!/usr/bin/env node
/**
 * Run the existing browser E2E suites against the native Rust backend.
 *
 * The suites keep using loopback mocks and temporary AI data directories; they
 * never read the user's AI configuration or contact real vendors. The release
 * binary is built separately by `npm run rust:build`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
const installed = join(localAppData, 'CLT-ORBITAL', 'bin', 'clt-backend.exe');
const binary = process.env.CLT_RUST_E2E_BIN
  ? resolve(process.env.CLT_RUST_E2E_BIN)
  : (existsSync(installed) ? installed : resolve(root, 'rust/target/release/clt-backend.exe'));
if (!existsSync(binary)) {
  console.error(`[rust-e2e] Native backend not found: ${binary}`);
  console.error('[rust-e2e] Run `npm run rust:build` first, or set CLT_RUST_E2E_BIN.');
  process.exit(2);
}
console.log(`[rust-e2e] native backend: ${binary}`);
for (const suite of ['tests/e2e/ai.mjs', 'tests/e2e/run.mjs']) {
  console.log(`\n[rust-e2e] running ${suite}`);
  const result = spawnSync(process.execPath, [suite], {
    cwd: root,
    env: { ...process.env, CLT_RUST_E2E_BIN: binary },
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`[rust-e2e] could not start ${suite}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[rust-e2e] ${suite} failed with exit code ${result.status}`);
    process.exit(result.status ?? 1);
  }
}
console.log('\n[rust-e2e] all native-backend browser suites passed.');

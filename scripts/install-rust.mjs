#!/usr/bin/env node
/**
 * Install the built native backend for the 03 full-feature launchers.
 *
 * The executable is copied to %LOCALAPPDATA%\CLT-ORBITAL\bin. Keeping the
 * runtime outside a potentially Low-integrity workspace/tool folder matters on
 * Windows: a low-labeled executable can fail Shell_NotifyIcon (Win32 error 5)
 * and other desktop integrations even when started by a normal user.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const source = resolve(root, 'rust/target/release/clt-backend.exe');
if (!existsSync(source)) {
  console.error(`[rust-install] Missing ${source}. Run \`npm run rust:build\` first.`);
  process.exit(2);
}
const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
const directory = join(localAppData, 'CLT-ORBITAL', 'bin');
const destination = join(directory, 'clt-backend.exe');
try {
  mkdirSync(directory, { recursive: true });
  copyFileSync(source, destination);
} catch (error) {
  console.error(`[rust-install] Could not install the native backend at ${destination}: ${error.message}`);
  console.error('[rust-install] If an installed companion is running, quit it from its tray menu first.');
  process.exit(1);
}
if (process.platform === 'win32') {
  // A Low mandatory label inherited from a sandboxed workspace breaks tray
  // registration/UIPI even when everything else works. The destination is
  // normally unlabeled or Medium; report the rare bad case explicitly.
  const acl = spawnSync('icacls', [destination], { encoding: 'utf8' });
  const text = `${acl.stdout ?? ''}\n${acl.stderr ?? ''}`;
  if (/Low Mandatory Level/i.test(text)) {
    console.error('[rust-install] Warning: the installed executable carries a Low integrity label.');
    console.error('[rust-install] Move it to an unlabeled user folder or ask an administrator to clear the label.');
  }
}
const version = spawnSync(destination, ['--version'], { encoding: 'utf8' });
const reported = String(version.stdout ?? '').trim();
console.log(`[rust-install] installed ${existsSync(destination) ? statSync(destination).size : 0} bytes to ${destination}`);
if (version.status === 0 && reported) console.log(`[rust-install] executable reports: ${reported}`);

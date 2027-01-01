#!/usr/bin/env node
/**
 * Install the built native Companion and make it directly launchable.
 *
 * The executable is copied to %LOCALAPPDATA%\CLT-ORBITAL\bin. Keeping the
 * runtime outside a potentially Low-integrity workspace/tool folder matters on
 * Windows: a low-labeled executable can fail Shell_NotifyIcon (Win32 error 5)
 * and other desktop integrations even when started by a normal user.
 *
 * The installed EXE is a Windows GUI-subsystem application. Double-clicking
 * it (or the CLT ORBITAL desktop shortcut) starts the tray + Companion Center
 * and requests UAC; the 03 cmd/VBS launchers remain only for compatibility.
 * Since the installed EXE lives outside the project tree, a validated
 * project-root.txt hint is written next to it so the app can find ai/admin.html.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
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
  const hintText = `${root}\r\n`;
  for (const hint of [join(directory, 'project-root.txt'), join(localAppData, 'CLT-ORBITAL', 'project-root.txt')]) {
    try {
      writeFileSync(hint, hintText, 'utf8');
    } catch (error) {
      console.error(`[rust-install] Warning: could not write the project-root hint ${hint}: ${error.message}`);
    }
  }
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
else console.error(`[rust-install] Warning: could not read the installed executable version (${version.error?.message ?? `exit ${version.status}`}).`);

if (process.platform === 'win32' && process.env.CLT_SKIP_SHORTCUT !== '1') {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'if ($env:CLT_SHORTCUT_DIR) { $desktop = $env:CLT_SHORTCUT_DIR } else { $desktop = [Environment]::GetFolderPath(\'Desktop\') }',
    'if (-not $desktop) { throw \'Desktop folder is unavailable\' }',
    'New-Item -ItemType Directory -Force -Path $desktop | Out-Null',
    "$path = Join-Path $desktop 'CLT ORBITAL.lnk'",
    '$shell = New-Object -ComObject WScript.Shell',
    '$shortcut = $shell.CreateShortcut($path)',
    '$shortcut.TargetPath = $env:CLT_SHORTCUT_TARGET',
    '$shortcut.WorkingDirectory = $env:CLT_SHORTCUT_WORKDIR',
    '$shortcut.IconLocation = $env:CLT_SHORTCUT_TARGET + \',0\'',
    "$shortcut.Description = 'CLT // ORBITAL Companion'",
    '$shortcut.Save()',
    'Write-Output $path',
  ].join('\n');
  const shortcut = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        CLT_SHORTCUT_TARGET: destination,
        CLT_SHORTCUT_WORKDIR: root,
      },
    },
  );
  const shortcutPath = String(shortcut.stdout ?? '').trim().split(/\r?\n/).pop();
  if (shortcut.status === 0) console.log(`[rust-install] desktop shortcut: ${shortcutPath || 'CLT ORBITAL.lnk'}`);
  else console.error(`[rust-install] Warning: could not create the desktop shortcut: ${String(shortcut.stderr ?? '').trim() || `exit ${shortcut.status}`}`);
}
console.log('[rust-install] Launch CLT // ORBITAL by double-clicking the installed clt-backend.exe or the CLT ORBITAL desktop shortcut; no cmd/VBS wrapper is needed.');
console.log('[rust-install] The 03 cmd/VBS launchers remain available for compatibility.');

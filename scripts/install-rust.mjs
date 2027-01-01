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
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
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
const appDirectory = join(localAppData, 'CLT-ORBITAL');
const uninstallDestination = join(appDirectory, 'uninstall.ps1');
let replacedRunningCopy = false;
try {
  mkdirSync(directory, { recursive: true });
  try {
    copyFileSync(source, destination);
  } catch (error) {
    if (process.platform !== 'win32' || !existsSync(destination)) throw error;
    // Windows permits renaming a running executable even though it cannot be
    // overwritten. Keep the old process alive, install the new version at the
    // stable path, and let the user quit/restart when convenient.
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
    const backup = join(directory, `clt-backend.old-${stamp}.exe`);
    renameSync(destination, backup);
    try {
      copyFileSync(source, destination);
    } catch (copyError) {
      try { renameSync(backup, destination); } catch { /* report the original error */ }
      throw copyError;
    }
    replacedRunningCopy = true;
    console.warn(`[rust-install] The previous executable was still running. The new version is installed at ${destination}.`);
    console.warn(`[rust-install] Quit the old CLT Companion tray, then start the shortcut again to use the new version. Old file: ${backup}`);
  }
  copyFileSync(resolve(root, 'scripts/uninstall-rust.ps1'), uninstallDestination);
  // Best-effort cleanup of earlier side-by-side copies. A still-running old
  // process keeps its own renamed file locked; that is harmless and it will
  // be removed by a later install.
  for (const name of readdirSync(directory)) {
    if (!/^clt-backend\.old-.*\.exe$/i.test(name)) continue;
    try {
      unlinkSync(join(directory, name));
    } catch { /* still running or locked */ }
  }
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
  const shortcutArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    resolve(root, 'scripts/create-shortcuts.ps1'),
    '-Target',
    destination,
    '-WorkingDirectory',
    root,
    '-UninstallScript',
    uninstallDestination,
  ];
  if (process.env.CLT_SHORTCUT_DIR) shortcutArgs.push('-DesktopDirectory', process.env.CLT_SHORTCUT_DIR);
  if (process.env.CLT_START_MENU_DIR) shortcutArgs.push('-StartMenuDirectory', process.env.CLT_START_MENU_DIR);
  const shortcut = spawnSync('powershell.exe', shortcutArgs, { encoding: 'utf8' });
  if (shortcut.status === 0) {
    const paths = String(shortcut.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const path of paths) console.log(`[rust-install] shortcut: ${path}`);
    if (paths.length === 0) console.log('[rust-install] shortcuts created: CLT ORBITAL (desktop + Start Menu) and Uninstall CLT ORBITAL');
  } else {
    console.error(`[rust-install] Warning: could not create all shortcuts: ${String(shortcut.stderr ?? '').trim() || `exit ${shortcut.status}`}`);
  }
}
console.log('[rust-install] Launch CLT // ORBITAL by double-clicking the installed clt-backend.exe or the CLT ORBITAL desktop shortcut; no cmd/VBS wrapper is needed.');
console.log('[rust-install] The 03 cmd/VBS launchers remain available for compatibility.');
console.log('[rust-install] Start Menu now lists CLT ORBITAL and Uninstall CLT ORBITAL. User settings and audit logs stay under %APPDATA%\\CLT-ORBITAL.');
console.log('[rust-install] Optional auto-start at logon can be enabled or disabled from the companion tray menu.');
if (replacedRunningCopy) {
  console.log('[rust-install] Restart the companion from the CLT ORBITAL shortcut to load the newly installed version.');
}

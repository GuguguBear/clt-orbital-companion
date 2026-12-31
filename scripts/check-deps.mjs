#!/usr/bin/env node
/**
 * Fast runtime dependency check used by the 03 launcher before it elevates.
 *
 * A previous release only checked node_modules/ws, so upgrading from v1.6
 * could skip the newly-added msedge-tts package and silently fall back to the
 * robot-like local voice. Compare every direct runtime dependency against the
 * installed package and the lockfile, then let the launcher run `npm install`
 * only when something is actually missing or stale.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function checkRuntimeDependencies(root) {
  const base = resolve(root);
  const pkgPath = join(base, 'package.json');
  const lockPath = join(base, 'package-lock.json');
  let pkg;
  let lock;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  } catch {
    return { ok: false, missing: [], mismatched: [{ name: 'package.json', installed: '', expected: 'readable' }] };
  }
  try {
    lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch {
    return { ok: false, missing: [], mismatched: [{ name: 'package-lock.json', installed: '', expected: 'readable' }] };
  }
  const dependencies = pkg && pkg.dependencies && typeof pkg.dependencies === 'object'
    ? pkg.dependencies
    : {};
  const missing = [];
  const mismatched = [];
  for (const name of Object.keys(dependencies).sort()) {
    const parts = name.split('/');
    const installedPath = join(base, 'node_modules', ...parts, 'package.json');
    if (!existsSync(installedPath)) {
      missing.push(name);
      continue;
    }
    let installed = '';
    try {
      installed = String(JSON.parse(readFileSync(installedPath, 'utf8')).version || '');
    } catch {
      missing.push(name);
      continue;
    }
    const lockEntry = lock.packages && lock.packages[`node_modules/${name}`];
    let expected = lockEntry && typeof lockEntry.version === 'string' ? lockEntry.version : '';
    if (!expected && lockEntry && lockEntry.link && typeof lockEntry.resolved === 'string') {
      const targetEntry = lock.packages[lockEntry.resolved];
      if (targetEntry && typeof targetEntry.version === 'string') expected = targetEntry.version;
    }
    if (expected && installed !== expected) {
      mismatched.push({ name, installed, expected });
    }
  }
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
}

function printProblems(result) {
  for (const name of result.missing) console.error(`[CLT] Missing runtime dependency: ${name}`);
  for (const item of result.mismatched) {
    if (!item.installed) console.error(`[CLT] Cannot read runtime dependency: ${item.name}`);
    else console.error(`[CLT] Runtime dependency version mismatch: ${item.name} installed=${item.installed || '?'} expected=${item.expected || '?'}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const rootIndex = args.indexOf('--root');
  if (rootIndex >= 0) {
    if (!args[rootIndex + 1]) {
      console.error('[CLT] --root needs a directory');
      process.exit(2);
    }
    root = resolve(args[rootIndex + 1]);
  }
  const result = checkRuntimeDependencies(root);
  if (result.ok) {
    console.log('CLT runtime dependencies: OK');
    return;
  }
  console.error('CLT runtime dependencies need npm install.');
  printProblems(result);
  process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test(
  'process-control helper dry-run verifies identity without terminating a disposable child process',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  async () => {
    const helper = resolve(root, 'companion/process-control.ps1');
    const runHelper = (args) => spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    const json = (res) => {
      const line = (res.stdout ?? '').trim().split(/\r?\n/).filter((item) => item.trim().startsWith('{')).pop();
      assert.ok(line, `helper did not emit JSON: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
      return JSON.parse(line);
    };
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    await new Promise((resolveSpawn, rejectSpawn) => {
      child.once('spawn', () => resolveSpawn());
      child.once('error', rejectSpawn);
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 180));
    try {
      const dry = runHelper(['-DryRun', '-TargetPid', String(child.pid), '-Name', 'node', '-RequestId', 'dry-ok']);
      assert.equal(dry.status, 0, `dry-run helper failed: ${dry.stdout ?? ''} ${dry.stderr ?? ''}`);
      const dryResult = json(dry);
      assert.deepEqual(
        { ok: dryResult.ok, reason: dryResult.reason, pid: dryResult.pid, name: dryResult.name, requestId: dryResult.requestId },
        { ok: true, reason: 'dry-run', pid: child.pid, name: 'node', requestId: 'dry-ok' },
      );
      assert.equal(child.exitCode, null, 'dry-run never terminates the disposable process');

      const mismatch = runHelper(['-DryRun', '-TargetPid', String(child.pid), '-Name', 'not-node']);
      assert.notEqual(mismatch.status, 0);
      assert.equal(json(mismatch).reason, 'name-mismatch');

      const protectedProc = runHelper(['-DryRun', '-TargetPid', '4', '-Name', 'System']);
      assert.notEqual(protectedProc.status, 0);
      assert.equal(json(protectedProc).reason, 'protected');
    } finally {
      try { child.kill(); } catch { /* ignore */ }
    }
  },
);

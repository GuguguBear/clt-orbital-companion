import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test(
  'network probe helper reports loopback ICMP metrics with bounded fields',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const helper = resolve(root, 'companion/net-probe.ps1');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', 'ping', '-Target', '127.0.0.1', '-Count', '2', '-TimeoutMs', '1000'],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    assert.equal(res.status, 0, `net-probe helper failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
    const line = (res.stdout ?? '').trim().split(/\r?\n/).filter((item) => item.trim().startsWith('{')).pop();
    assert.ok(line, 'helper emits one JSON line');
    const payload = JSON.parse(line);
    assert.equal(payload.ok, true);
    assert.equal(payload.kind, 'ping');
    assert.equal(payload.target, '127.0.0.1');
    assert.equal(payload.sent, 2);
    assert.equal(payload.received, 2);
    assert.equal(payload.lossPct, 0);
    assert.ok(payload.minMs !== null && payload.minMs >= 0 && payload.minMs <= 5000);
    assert.ok(payload.avgMs !== null && payload.avgMs >= 0 && payload.avgMs <= 5000);
    assert.ok(payload.maxMs !== null && payload.maxMs >= 0 && payload.maxMs <= 5000);
    assert.ok(payload.jitterMs !== null && payload.jitterMs >= 0 && payload.jitterMs <= 5000);
  },
);

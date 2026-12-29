import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test(
  'notifications helper self-test emits bounded notification-only events without Windows access',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const helper = resolve(root, 'companion/notifications.ps1');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-SelfTest'],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    assert.equal(res.status, 0, `notifications helper self-test failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
    const lines = (res.stdout ?? '').trim().split(/\r?\n/).filter((line) => line.startsWith('{'));
    assert.equal(lines.length, 1);
    const payload = JSON.parse(lines[0]);
    assert.equal(payload.type, 'events');
    assert.equal(payload.selfTest, true);
    assert.equal(payload.data.length, 3);
    const events = payload.data;

    assert.deepEqual(
      {
        id: events[0].id,
        ts: events[0].ts,
        bucket: events[0].bucket,
        app: events[0].app,
        title: events[0].title,
        body: events[0].body,
        severity: events[0].severity,
      },
      {
        id: 'win-selftest-abc123-1',
        ts: 1700000000000,
        bucket: 'notification',
        app: 'CLT Test App',
        title: 'Hello World',
        body: 'Body <tag> & "quoted" text',
        severity: 'info',
      },
    );
    assert.equal(/[\x00-\x1F\x7F]/.test(events[0].title + events[0].body), false);
    assert.equal(events[1].app, 'Windows');
    assert.equal(events[1].body, '');
    assert.equal(events[2].title.length, 200);
    assert.equal(events[2].body.length, 500);
    assert.equal(new Set(events.map((event) => event.id)).size, 3);
    assert.ok(events.every((event) => event.bucket === 'notification'));
  },
);

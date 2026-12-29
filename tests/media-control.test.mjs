import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test(
  'media-control helper dry-run accepts the whitelist and never injects keys',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const helper = resolve(root, 'companion/media-control.ps1');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-DryRun'],
      {
        input: 'prev\nnext\nplaypause\nmute\nvolup\nvoldown\nnot-a-real-action\n',
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20000,
      },
    );
    assert.equal(res.status, 0, `media-control helper failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
    assert.deepEqual(
      (res.stdout ?? '').trim().split(/\r?\n/),
      ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'err'],
      'only the six whitelisted media/volume actions are accepted',
    );
  },
);

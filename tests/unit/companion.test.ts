import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';

const root = process.cwd();

test(
  'AMD Ryzen Master temperature parser accepts real Celsius values and rejects unavailable sensors',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const helper = resolve(root, 'companion/amd-temp.ps1').replace(/'/g, "''");
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `. '${helper}'`,
      '$cases = @(',
      "  @{ Text = 'GetCurrentTemperature ............................. 51.27 Celsius'; Expected = 51.3 },",
      "  @{ Text = 'GetCurrentTemperature              47.50 Celsius'; Expected = 47.5 },",
      "  @{ Text = \"Platform init failed`r`nGetCurrentTemperature    47.80 Celsius\"; Expected = 47.8 },",
      "  @{ Text = 'GetCurrentTemperature Not supported'; Expected = $null },",
      "  @{ Text = 'GetCurrentTemperature 200 Celsius'; Expected = $null },",
      "  @{ Text = ''; Expected = $null },",
      "  @{ Text = 'getcurrenttemperature 45.00 celsius'; Expected = 45.0 }",
      ')',
      '$bad = 0',
      'foreach ($c in $cases) {',
      '  $v = ConvertFrom-AmDRyzenMasterTemperature -Text $c.Text',
      '  if ($null -eq $c.Expected) {',
      '    if ($null -ne $v) { $bad++; Write-Host "expected null, got $v for [$($c.Text)]" }',
      '  } elseif ($null -eq $v -or [math]::Abs([double]$v - [double]$c.Expected) -gt 0.0001) {',
      '    $bad++; Write-Host "expected $($c.Expected), got $v for [$($c.Text)]"',
      '  }',
      '}',
      'if ($bad -gt 0) { exit 3 }',
      'exit 0',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    assert.equal(res.status, 0, `PowerShell parser check failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);

    // The SDK's legacy single-value command is deprecated on current CLI builds
    // (it returns "Deprecated API. Use GetPMTableData"), so guard the newer call.
    const helperSource = readFileSync(resolve(root, 'companion/amd-temp.ps1'), 'utf8');
    assert.match(helperSource, /ArgumentList\s+@\('--api',\s*'GetPMTableData'\)/, 'AMD bridge must call the non-deprecated PM-table API');
    assert.doesNotMatch(helperSource, /ArgumentList\s+@\('--api',\s*'GetCurrentTemperature'\)/);
  },
);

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

test(
  'notifications helper self-test emits sanitized notification-only clt-hud events',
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
    assert.equal(lines.length, 1, 'self-test writes exactly one compact JSON line');
    const payload = JSON.parse(lines[0]);
    assert.equal(payload.type, 'events');
    assert.equal(payload.selfTest, true);
    assert.equal(Array.isArray(payload.data), true);
    assert.equal(payload.data.length, 3);
    const events = payload.data as Array<{
      id: string;
      ts: number;
      bucket: string;
      app: string;
      title: string;
      body: string;
      severity: string;
    }>;

    const [first, titleOnly, long] = events;
    assert.deepEqual(
      { id: first.id, bucket: first.bucket, app: first.app, title: first.title, body: first.body, severity: first.severity },
      {
        id: 'win-selftest-abc123-1',
        bucket: 'notification',
        app: 'CLT Test App',
        title: 'Hello World',
        body: 'Body <tag> & "quoted" text',
        severity: 'info',
      },
    );
    assert.equal(first.ts, 1700000000000);
    assert.equal(/[\x00-\x1F\x7F]/.test(first.title + first.body), false, 'control characters are stripped');
    assert.equal(titleOnly.app, 'Windows', 'empty app names have a neutral fallback');
    assert.equal(titleOnly.body, '');
    assert.equal(long.title.length, 200, 'titles are bounded');
    assert.equal(long.body.length, 500, 'bodies are bounded');
    assert.equal(new Set(events.map((e) => e.id)).size, 3, 'event IDs stay unique');
    assert.ok(events.every((e) => e.bucket === 'notification'), 'helper only emits notification events');
  },
);

test(
  'process-control helper dry-run verifies identity without terminating a disposable child process',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  async () => {
    const helper = resolve(root, 'companion/process-control.ps1');
    const runHelper = (args: string[]) => spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    const json = (res: ReturnType<typeof runHelper>) => {
      const line = (res.stdout ?? '').trim().split(/\r?\n/).filter((item) => item.trim().startsWith('{')).pop();
      assert.ok(line, `helper did not emit JSON: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
      return JSON.parse(line) as { ok: boolean; reason?: string; pid?: number; name?: string; requestId?: string };
    };
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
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

test(
  'companion keeps process control unadvertised and disabled unless explicitly enabled',
  { skip: process.platform !== 'win32' ? 'The companion server only runs on Windows' : false },
  async () => {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const srv = net.createServer();
      srv.once('error', rejectPort);
      srv.listen(0, '127.0.0.1', () => {
        const address = srv.address();
        const value = typeof address === 'object' && address ? address.port : 0;
        srv.close(() => resolvePort(value));
      });
    });
    const child = spawn(process.execPath, [
      'companion/server.mjs', '--port', String(port), '--interval', '10000', '--dry-run-controls',
    ], { cwd: root, stdio: 'ignore', windowsHide: true });
    try {
      let client: { ws: WebSocket; messages: Array<Record<string, any>> } | null = null;
      for (let attempt = 0; attempt < 60 && !client; attempt += 1) {
        client = await new Promise((resolveConnect) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
          const messages: Array<Record<string, any>> = [];
          ws.on('message', (raw) => {
            try { messages.push(JSON.parse(String(raw))); } catch { /* ignore malformed frames */ }
          });
          ws.once('open', () => resolveConnect({ ws, messages }));
          ws.once('error', () => resolveConnect(null));
        });
        if (!client) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      assert.ok(client, 'companion server became reachable');
      if (!client) return;
      for (let i = 0; i < 40 && !client.messages.some((msg) => msg.type === 'hello'); i += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const hello = client.messages.find((msg) => msg.type === 'hello');
      assert.ok(hello, 'hello received');
      assert.equal(hello.data.capabilities.includes('process-controls'), false, 'opt-in capability stays absent by default');
      assert.equal(hello.data.capabilities.includes('net-probes'), false, 'network probes stay absent without a token');
      client.ws.send(JSON.stringify({
        protocol: 'clt-hud', v: 1, type: 'control', action: 'kill-process', pid: 4, name: 'System', requestId: 'off-1',
      }));
      for (let i = 0; i < 40 && !client.messages.some((msg) => msg.type === 'control-result'); i += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const result = client.messages.find((msg) => msg.type === 'control-result');
      assert.ok(result, 'process-control rejection is explicit');
      assert.equal(result.data.ok, false);
      assert.equal(result.data.reason, 'disabled', 'default companion refuses kill-process requests');
      client.ws.close();
    } finally {
      try { child.kill(); } catch { /* ignore */ }
    }
  },
);

test(
  'companion refuses to enable process control without a shared token',
  { skip: process.platform !== 'win32' ? 'The companion server only runs on Windows' : false },
  async () => {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const srv = net.createServer();
      srv.once('error', rejectPort);
      srv.listen(0, '127.0.0.1', () => {
        const address = srv.address();
        const value = typeof address === 'object' && address ? address.port : 0;
        srv.close(() => resolvePort(value));
      });
    });
    const child = spawn(process.execPath, [
      'companion/server.mjs', '--port', String(port), '--interval', '10000', '--dry-run-controls', '--allow-process-control',
    ], { cwd: root, stdio: 'ignore', windowsHide: true });
    try {
      let client: { ws: WebSocket; messages: Array<Record<string, any>> } | null = null;
      for (let attempt = 0; attempt < 60 && !client; attempt += 1) {
        client = await new Promise<{ ws: WebSocket; messages: Array<Record<string, any>> } | null>((resolveConnect) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
          const messages: Array<Record<string, any>> = [];
          ws.on('message', (raw) => {
            try { messages.push(JSON.parse(String(raw))); } catch { /* ignore malformed frames */ }
          });
          ws.once('open', () => resolveConnect({ ws, messages }));
          ws.once('error', () => resolveConnect(null));
        });
        if (!client) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      assert.ok(client, 'companion server became reachable');
      if (!client) return;
      for (let i = 0; i < 40 && !client.messages.some((msg) => msg.type === 'hello'); i += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const hello = client.messages.find((msg) => msg.type === 'hello');
      assert.ok(hello, 'hello received');
      assert.equal(hello.data.capabilities.includes('process-controls'), false, 'process control needs a token even when the flag is present');
      assert.equal(hello.data.capabilities.includes('net-probes'), false, 'network probes need a token as well');
      client.ws.send(JSON.stringify({
        protocol: 'clt-hud', v: 1, type: 'control', action: 'kill-process', pid: 4, name: 'System', requestId: 'no-token-1',
      }));
      for (let i = 0; i < 40 && !client.messages.some((msg) => msg.type === 'control-result'); i += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const result = client.messages.find((msg) => msg.type === 'control-result');
      assert.ok(result, 'unauthenticated process-control attempt is rejected explicitly');
      assert.equal(result.data.ok, false);
      assert.equal(result.data.reason, 'disabled', 'missing token keeps process control disabled');
      client.ws.close();
    } finally {
      try { child.kill(); } catch { /* ignore */ }
    }
  },
);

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
    const payload = JSON.parse(line) as {
      ok: boolean; kind: string; target: string; sent: number; received: number; lossPct: number;
      minMs: number | null; avgMs: number | null; maxMs: number | null; jitterMs: number | null;
    };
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

test(
  '03 launches the installed Rust tray launcher while the legacy PowerShell launcher remains valid and ASCII',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const launcher = readFileSync(resolve(root, 'companion/start-elevated.ps1'), 'utf8');
    const cmd = readFileSync(resolve(root, '03-启动完整功能伴侣.cmd'), 'utf8');
    const vbs = readFileSync(resolve(root, '03-启动完整功能伴侣-托盘.vbs'), 'utf8');
    assert.equal(/[^\x00-\x7F]/.test(launcher), false, 'PowerShell launcher remains pure ASCII for Windows PowerShell 5.1');
    assert.equal(/[^\x00-\x7F]/.test(vbs), false, 'VBS launcher content remains ASCII');
    assert.match(launcher, /param\(\[switch\]\$Tray\)/);
    assert.match(launcher, /Open AI Console/);
    assert.match(launcher, /Copy Shared Token/);
    assert.match(launcher, /Open Logs Folder/);
    assert.match(launcher, /Restart Companion/);
    assert.match(launcher, /Quit CLT Companion/);
    assert.match(launcher, /'--local-events'/);
    assert.match(launcher, /Rotate-CompanionLogs/);
    assert.match(launcher, /'--parent-pid'/);
    assert.match(launcher, /LOCALAPPDATA/);
    assert.match(cmd, /wscript\.exe \/\/B \/\/NoLogo/);
    assert.match(cmd, /rust:build \^&\^& npm run rust:install/);
    assert.match(cmd, /exit \/b 0/);
    assert.doesNotMatch(cmd, /powershell|start-elevated\.ps1|server\.mjs/i, '03 no longer starts PowerShell or Node');
    assert.match(vbs, /CLT-ORBITAL\\bin\\clt-backend\.exe/);
    assert.match(vbs, /--tray/);
    assert.doesNotMatch(vbs, /powershell|start-elevated\.ps1/i, 'the VBS launcher no longer starts PowerShell');
    const helper = resolve(root, 'companion/start-elevated.ps1').replace(/'/g, "''");
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${helper}',[ref]$null,[ref]$e); if($e.Count){ $e | ForEach-Object { Write-Output $_.Message }; exit 1 }; Write-Output 'syntax-ok'`],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    assert.equal(res.status, 0, `tray launcher syntax check failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
    assert.match(res.stdout ?? '', /syntax-ok/);
  },
);

test(
  'event log helper self-test emits security-only clt-hud events without reading Windows logs',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const helper = resolve(root, 'companion/eventlog.ps1');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-SelfTest'],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    assert.equal(res.status, 0, `eventlog helper self-test failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);
    const lines = (res.stdout ?? '').trim().split(/\r?\n/).filter((line) => line.startsWith('{'));
    assert.equal(lines.length, 2, 'self-test writes a ready line and one events line');
    const ready = JSON.parse(lines[0]) as { type: string; buckets: string[]; selfTest: boolean };
    assert.equal(ready.type, 'ready');
    assert.equal(ready.selfTest, true);
    assert.deepEqual(ready.buckets, ['security']);
    const payload = JSON.parse(lines[1]) as {
      type: string;
      selfTest: boolean;
      data: Array<{ id: string; ts: number; bucket: string; app: string; title: string; body: string; severity: string }>;
    };
    assert.equal(payload.type, 'events');
    assert.equal(payload.selfTest, true);
    assert.equal(payload.data.length, 2);
    assert.deepEqual(payload.data.map((event) => event.bucket), ['security', 'security']);
    assert.deepEqual(payload.data.map((event) => event.severity), ['warning', 'critical']);
    assert.equal(payload.data[0].ts, 1700000000000);
    assert.ok(payload.data.every((event) => event.app === 'Windows Event Log'));
    assert.equal(new Set(payload.data.map((event) => event.id)).size, 2);
    assert.ok(payload.data.every((event) => event.title.length > 0 && event.title.length <= 220));
    assert.ok(payload.data.every((event) => event.body.length > 0 && event.body.length <= 600));
  },
);

test(
  'companion advertises real local events in test mode and forwards security events',
  { skip: process.platform !== 'win32' ? 'The companion server only runs on Windows' : false },
  async () => {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const srv = net.createServer();
      srv.once('error', rejectPort);
      srv.listen(0, '127.0.0.1', () => {
        const address = srv.address();
        const value = typeof address === 'object' && address ? address.port : 0;
        srv.close(() => resolvePort(value));
      });
    });
    const child = spawn(process.execPath, [
      'companion/server.mjs', '--port', String(port), '--interval', '10000', '--local-events-test',
    ], { cwd: root, stdio: 'ignore', windowsHide: true });
    try {
      let client: { ws: WebSocket; messages: Array<Record<string, any>> } | null = null;
      for (let attempt = 0; attempt < 60 && !client; attempt += 1) {
        client = await new Promise((resolveConnect) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
          const messages: Array<Record<string, any>> = [];
          ws.on('message', (raw) => {
            try { messages.push(JSON.parse(String(raw))); } catch { /* ignore malformed frames */ }
          });
          ws.once('open', () => resolveConnect({ ws, messages }));
          ws.once('error', () => resolveConnect(null));
        });
        if (!client) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      assert.ok(client, 'companion server became reachable');
      if (!client) return;
      for (let i = 0; i < 40 && !client.messages.some((msg) => msg.type === 'hello'); i += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const hello = client.messages.find((msg) => msg.type === 'hello');
      assert.ok(hello, 'hello received');
      assert.equal(hello.data.capabilities.includes('local-events'), true);
      assert.equal(hello.data.capabilities.includes('event-log'), false, 'test mode does not claim a real event-log helper');
      assert.equal(hello.data.eventBuckets.includes('security'), true, 'local events cover the security bucket');
      client.ws.send(JSON.stringify({
        protocol: 'clt-hud', v: 1, type: 'test-local-event',
        app: 'CLT E2E', title: 'Local test alert', body: 'Telemetry warning', severity: 'warning',
      }));
      for (let i = 0; i < 40 && !client.messages.some((msg) => msg.type === 'events'); i += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const events = client.messages.find((msg) => msg.type === 'events');
      assert.ok(events, 'events envelope received');
      const event = events.data[0];
      assert.equal(event.bucket, 'security');
      assert.equal(event.app, 'CLT E2E');
      assert.equal(event.title, 'Local test alert');
      assert.equal(event.body, 'Telemetry warning');
      assert.equal(event.severity, 'warning');
      assert.ok(Number.isFinite(event.ts));
      assert.match(event.id, /^test-local-/);
      client.ws.close();
    } finally {
      try { child.kill(); } catch { /* ignore */ }
    }
  },
);

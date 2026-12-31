import test from 'node:test';
import assert from 'node:assert/strict';
import { TelemetrySmoother } from '../../src/runtime/telemetrySmoother';
import { emptySnapshot } from '../../src/runtime/uiState';
import { mediaElapsedSeconds, mediaProgress, traceWindowSeconds } from '../../src/runtime/uiFormat';
import type { MediaState, TelemetrySnapshot } from '../../src/shared/types';

function numericSnapshot(cpu: number): TelemetrySnapshot {
  const snapshot = emptySnapshot(1_000, 'zh');
  snapshot.source = 'sim';
  snapshot.host.hostname = 'SMOOTH-TEST';
  snapshot.host.uptimeSec = 100;
  snapshot.metrics = {
    ...snapshot.metrics,
    cpuLoad: cpu,
    cpuTemp: 50,
    gpuLoad: cpu / 2,
    memUsedPct: 40 + cpu / 10,
    memUsedBytes: 4_000_000_000 + cpu * 1_000_000,
    memTotalBytes: 16_000_000_000,
    netDownBps: cpu * 1_000_000,
    netUpBps: cpu * 500_000,
    netLatencyMs: 10 + cpu / 4,
    netJitterMs: 1 + cpu / 10,
    processCount: 100 + cpu,
    portCount: 20 + cpu / 10,
  };
  snapshot.processes = [
    { pid: 1, name: 'Alpha.exe', cpu: 10 + cpu / 10, memPct: 1, memMb: 100 + cpu },
    { pid: 2, name: 'Beta.exe', cpu: 20 + cpu / 10, memPct: 2, memMb: 200 + cpu },
  ];
  snapshot.network = {
    iface: 'TEST0',
    mode: 'direct',
    detail: 'loopback',
    ports: [
      { port: 443, proto: 'TCP', count: 2 },
      { port: 5353, proto: 'UDP', count: 1 },
    ],
  };
  return snapshot;
}

test('telemetry smoother glides numerical fields while discrete metadata updates immediately', () => {
  const smoother = new TelemetrySmoother(emptySnapshot(0, 'zh'));
  const first = numericSnapshot(20);
  first.processes = [{ pid: 1, name: 'Alpha.exe', cpu: 10, memPct: 1, memMb: 100 }];
  first.network.ports = [{ port: 443, proto: 'TCP', count: 2 }];
  smoother.setTarget(first);
  assert.equal(smoother.display.metrics.cpuLoad, 20, 'first real sample initializes instantly');
  assert.equal(smoother.display.source, 'sim');

  const second = numericSnapshot(80);
  second.host.hostname = 'SMOOTH-TEST-NEXT';
  second.network.iface = 'TEST1';
  second.network.ports = [{ port: 443, proto: 'TCP', count: 6 }];
  smoother.setTarget(second);

  assert.equal(smoother.display.metrics.cpuLoad, 20, 'new target must not jump on arrival');
  assert.equal(smoother.display.host.hostname, 'SMOOTH-TEST-NEXT', 'labels are not interpolated');
  assert.equal(smoother.display.network.iface, 'TEST1');
  assert.equal(smoother.display.processes[0].cpu, 10);
  assert.equal(smoother.display.network.ports[0].count, 2);

  smoother.advance(0.05, true);
  assert.ok(smoother.display.metrics.cpuLoad > 20 && smoother.display.metrics.cpuLoad < 80);
  assert.ok(smoother.display.metrics.netDownBps > first.metrics.netDownBps);
  assert.ok(smoother.display.processes[0].cpu > 10 && smoother.display.processes[0].cpu < second.processes[0].cpu);
  assert.ok(smoother.display.network.ports[0].count > 2 && smoother.display.network.ports[0].count < 6);

  for (let i = 0; i < 400; i++) smoother.advance(1 / 60, true);
  assert.equal(smoother.display.metrics.cpuLoad, 80);
  assert.equal(smoother.display.metrics.netDownBps, second.metrics.netDownBps);
  assert.equal(smoother.display.processes[0].cpu, second.processes[0].cpu);
  assert.equal(smoother.display.network.ports[0].count, 6);
  assert.notEqual(smoother.display.ts, 0);
});

test('telemetry smoothing is frame-rate independent and static mode snaps to the target', () => {
  const a = new TelemetrySmoother(emptySnapshot(0, 'zh'));
  const b = new TelemetrySmoother(emptySnapshot(0, 'zh'));
  a.setTarget(numericSnapshot(10));
  b.setTarget(numericSnapshot(10));
  const target = numericSnapshot(90);
  a.setTarget(target);
  b.setTarget(target);

  for (let i = 0; i < 18; i++) a.advance(1 / 60, true);
  for (let i = 0; i < 9; i++) b.advance(1 / 30, true);
  assert.ok(a.display.metrics.cpuLoad > 20 && a.display.metrics.cpuLoad < 90);
  assert.ok(Math.abs(a.display.metrics.cpuLoad - b.display.metrics.cpuLoad) < 1e-6, 'same elapsed time gives the same curve');
  assert.ok(Math.abs(a.display.metrics.gpuLoad! - b.display.metrics.gpuLoad!) < 1e-6);

  const beforeSnap = a.display.metrics.cpuLoad;
  a.advance(0.001, false);
  assert.equal(a.display.metrics.cpuLoad, 90);
  assert.notEqual(a.display.metrics.cpuLoad, beforeSnap);
  assert.equal(a.display.metrics.gpuLoad, 45);
});

test('telemetry smoother preserves process identity, handles reordering and nullable sensors', () => {
  const smoother = new TelemetrySmoother(emptySnapshot(0, 'zh'));
  const first = numericSnapshot(20);
  first.metrics.cpuTemp = 50;
  first.metrics.gpuLoad = null;
  first.processes = [
    { pid: 1, name: 'Alpha.exe', cpu: 10, memPct: 1, memMb: 100 },
    { pid: 2, name: 'Beta.exe', cpu: 20, memPct: 2, memMb: 200 },
  ];
  smoother.setTarget(first);
  assert.equal(smoother.display.metrics.cpuTemp, 50);
  assert.equal(smoother.display.metrics.gpuLoad, null);

  const second = numericSnapshot(40);
  second.metrics.cpuTemp = null;
  second.metrics.gpuLoad = 30;
  second.processes = [
    { pid: 2, name: 'Beta.exe', cpu: 80, memPct: 2, memMb: 400 },
    { pid: 1, name: 'Alpha.exe', cpu: 70, memPct: 1, memMb: 300 },
    { pid: 3, name: 'Gamma.exe', cpu: 5, memPct: 1, memMb: 50 },
  ];
  smoother.setTarget(second);
  assert.equal(smoother.display.metrics.cpuTemp, null, 'missing sensor becomes -- immediately');
  assert.equal(smoother.display.metrics.gpuLoad, 30, 'first available reading is not tweened from zero');
  assert.deepEqual(smoother.display.processes.map((p) => p.name), ['Beta.exe', 'Alpha.exe', 'Gamma.exe']);
  assert.equal(smoother.display.processes[0].cpu, 20, 'reordered row keeps its previous smoothed value');
  assert.equal(smoother.display.processes[1].cpu, 10);
  assert.equal(smoother.display.processes[2].cpu, 5, 'new row starts at its real value');
  smoother.advance(0.05, true);
  assert.ok(smoother.display.processes[0].cpu > 20 && smoother.display.processes[0].cpu < 80);
  assert.ok(smoother.display.processes[1].cpu > 10 && smoother.display.processes[1].cpu < 70);

  const third = numericSnapshot(40);
  third.metrics.cpuTemp = 60;
  smoother.setTarget(third);
  assert.equal(smoother.display.metrics.cpuTemp, 60, 'sensor recovery appears at its real reading');
});

test('trace window warms up with available samples and caps at sixty seconds', () => {
  assert.equal(traceWindowSeconds(0), 60);
  assert.equal(traceWindowSeconds(1), 1);
  assert.equal(traceWindowSeconds(59), 15);
  assert.equal(traceWindowSeconds(240), 60);
  assert.equal(traceWindowSeconds(2_000), 60);
});

test('media progress advances continuously while playing and holds while paused', () => {
  const media: MediaState = {
    enabled: true,
    available: true,
    title: 'Oscilloscope',
    artist: 'Test',
    album: '',
    contentType: 'music',
    cover: '',
    primaryColor: '#ffffff',
    secondaryColor: '#999999',
    tertiaryColor: '#333333',
    state: 1,
    position: 10,
    duration: 100,
    positionAt: 1_000,
  };
  assert.equal(mediaElapsedSeconds(media, 1_500), 10.5);
  assert.equal(mediaProgress(media, 1_500), 0.105);
  assert.equal(mediaElapsedSeconds({ ...media, state: 2 }, 1_500), 10);
  assert.equal(mediaProgress({ ...media, state: 2 }, 1_500), 0.1);
  assert.equal(mediaProgress({ ...media, position: 250 }, 1_500), 1, 'progress is clamped at the end');
});

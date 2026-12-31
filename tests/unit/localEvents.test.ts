import test from 'node:test';
import assert from 'node:assert/strict';
// The companion is plain ESM JavaScript (it runs without a TypeScript build).
// @ts-expect-error plain-JS companion module has no declaration file
import { HealthEventMonitor } from '../../companion/localEvents.mjs';

const live = (metrics: Record<string, number | null>) => ({ source: 'live', metrics });

test('local health monitor emits real sustained-threshold alerts, latches them and ignores simulated snapshots', () => {
  const monitor = new HealthEventMonitor({ language: 'zh' });
  assert.deepEqual(monitor.ingest({ source: 'sim', metrics: { cpuLoad: 99 } }, 100_000), [], 'simulated data never creates a real alert');
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 95 }), 100_000), [], 'one sample is not sustained');
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 96 }), 102_000), [], 'two samples are not enough for CPU load');
  const events = monitor.ingest(live({ cpuLoad: 95 }), 104_000);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.bucket, 'security');
  assert.equal(event.app, 'CLT Monitor');
  assert.equal(event.severity, 'warning');
  assert.equal(event.title, 'CPU 持续高负载 · 95%');
  assert.equal(event.body, '连续 3 个采样高于 90% 阈值。');
  assert.match(event.id, /^local-health-cpu-load-/);
  assert.equal(event.ts, 104_000);
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 99 }), 106_000), [], 'the same episode is latched');
  monitor.ingest(live({ cpuLoad: 60 }), 108_000);
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 99 }), 110_000), [], 'a new episode restarts the sample count');
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 99 }), 112_000), [], 'still one sample in the new episode');
  assert.equal(monitor.ingest(live({ cpuLoad: 99 }), 114_000).length, 0, 'cooldown suppresses an immediate repeat episode');
  // Exercise the remaining real sensor rules, including the disk critical severity.
  const mixed = { cpuTemp: 89, memUsedPct: 93, diskUsedPct: 96 };
  assert.deepEqual(monitor.ingest(live(mixed), 116_000), [], 'temperature and disk need two samples; memory needs three');
  const twoEvents = monitor.ingest(live(mixed), 118_000);
  assert.equal(twoEvents.length, 2);
  assert.equal(twoEvents[0].title, 'CPU 温度偏高 · 89°C');
  assert.equal(twoEvents[0].severity, 'warning');
  assert.equal(twoEvents[1].title, '磁盘剩余空间不足 · 已用 96%');
  assert.equal(twoEvents[1].severity, 'critical');
  const memoryEvent = monitor.ingest(live(mixed), 120_000);
  assert.equal(memoryEvent.length, 1);
  assert.equal(memoryEvent[0].title, '内存占用过高 · 93%');
  assert.equal(memoryEvent[0].app, 'CLT Monitor');
  assert.ok([...twoEvents, ...memoryEvent].every((event) => event.bucket === 'security'));
});

test('local health monitor resets sample counts after a telemetry gap and retries after cooldown', () => {
  const monitor = new HealthEventMonitor({ language: 'en', now: () => 0 });
  for (const ts of [1_000, 3_000]) monitor.ingest(live({ cpuLoad: 96 }), ts);
  // A gap longer than gapResetMs discards the partial count; only new samples count.
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 96 }), 70_000), []);
  assert.deepEqual(monitor.ingest(live({ cpuLoad: 96 }), 72_000), []);
  const first = monitor.ingest(live({ cpuLoad: 96 }), 74_000);
  assert.equal(first.length, 1);
  assert.equal(first[0].title, 'Sustained CPU load · 96%');
  assert.equal(first[0].body, '3 consecutive samples above the 90% threshold.');
  monitor.ingest(live({ cpuLoad: 60 }), 76_000);
  let firedAt = 0;
  for (let ts = 500_000; ts <= 1_200_000; ts += 2_000) {
    const result = monitor.ingest(live({ cpuLoad: 95 }), ts);
    if (result.length) {
      firedAt = ts;
      break;
    }
  }
  // Cooldown is ten minutes from the event at 74_000 ms, so the first allowed
  // repeat episode is at 674_000 ms once three fresh samples have accumulated.
  assert.equal(firedAt, 674_000);
});

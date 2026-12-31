import test from 'node:test';
import assert from 'node:assert/strict';
import { isWithinQuietHours } from '../../src/runtime/HudEngine';
import { EventStore, countRecent, eventMatchesSlot, parseKeywordList } from '../../src/runtime/eventStore';
import { TriggerEngine, eventConditionMatches } from '../../src/runtime/triggerEngine';
import { AudioAnalyzer } from '../../src/runtime/audio';
import { parseCompanionMessage, sanitizeEvents, sanitizeSnapshot } from '../../src/runtime/protocol';
import { Simulator } from '../../src/runtime/simulator';
import { clonedDefaultConfig } from './helpers';
import { createSlotRuntime } from '../../src/runtime/slotRuntime';
import { emptySnapshot } from '../../src/runtime/uiState';
import { formatLinkSpeed, networkQualityScore } from '../../src/runtime/uiFormat';
import { validateConfig } from '../../src/shared/config';
import type { HudEvent, SlotBinding, TelemetrySnapshot, Trigger } from '../../src/shared/types';

function makeEvent(patch: Partial<HudEvent> = {}): HudEvent {
  return {
    id: Math.random().toString(36).slice(2),
    ts: Date.now(),
    bucket: 'im',
    app: '微信',
    title: '设计评审群',
    body: '新版圆环稿已上传',
    severity: 'info',
    origin: 'sim',
    ...patch,
  };
}

test('quiet hours handle daytime, overnight wraparound, equal bounds and invalid values', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 29, h, m, 0, 0).getTime();
  assert.equal(isWithinQuietHours(at(23, 30), { enabled: true, start: '23:00', end: '07:00' }), true);
  assert.equal(isWithinQuietHours(at(3, 0), { enabled: true, start: '23:00', end: '07:00' }), true);
  assert.equal(isWithinQuietHours(at(7, 0), { enabled: true, start: '23:00', end: '07:00' }), false);
  assert.equal(isWithinQuietHours(at(22, 59), { enabled: true, start: '23:00', end: '07:00' }), false);
  assert.equal(isWithinQuietHours(at(13, 0), { enabled: true, start: '12:00', end: '14:00' }), true);
  assert.equal(isWithinQuietHours(at(15, 0), { enabled: true, start: '12:00', end: '14:00' }), false);
  assert.equal(isWithinQuietHours(at(13, 0), { enabled: false, start: '12:00', end: '14:00' }), false);
  assert.equal(isWithinQuietHours(at(13, 0), { enabled: true, start: '12:00', end: '12:00' }), false);
  assert.equal(isWithinQuietHours(at(13, 0), { enabled: true, start: 'bad', end: '14:00' }), false);
  assert.equal(isWithinQuietHours(at(23, 58), { enabled: true, start: '00:00', end: '23:59' }), true);
  assert.equal(isWithinQuietHours(at(23, 59), { enabled: true, start: '00:00', end: '23:59' }), false);
  assert.equal(isWithinQuietHours(at(23, 59), { enabled: true, start: '00:00', end: '00:00' }), false);
});

test('EventStore keeps bounded per-bucket rings and a consistent recent feed', () => {
  const store = new EventStore(16);
  for (let i = 0; i < 20; i++) {
    store.add(makeEvent({ id: `im-${i}`, bucket: 'im', ts: 1000 + i }));
  }
  assert.equal(store.byBucket('im').length, 16);
  assert.equal(store.byBucket('im')[0].id, 'im-19');
  assert.equal(store.byBucket('im')[15].id, 'im-4');
  assert.equal(store.all().length, 16);
  assert.equal(store.stats().evicted, 4);

  store.add(makeEvent({ id: 'mail-1', bucket: 'mail', app: 'Outlook', ts: 2000 }));
  store.add(makeEvent({ id: 'cal-1', bucket: 'calendar', app: '日历', ts: 3000 }));
  assert.deepEqual(store.all().slice(0, 3).map((e) => e.id), ['cal-1', 'mail-1', 'im-19']);
  assert.equal(store.all().at(-1)?.id, 'im-4');

  const removed = store.removeWhere((e) => e.app === '微信');
  assert.equal(removed, 16);
  assert.equal(store.byBucket('im').length, 0);
  assert.deepEqual(store.all().map((e) => e.id), ['cal-1', 'mail-1']);
  store.add(makeEvent({ id: 'im-9', bucket: 'im', ts: 3100 }));
  const found = store.find('im-9');
  assert.ok(found);
  store.update('im-9', { pinnedUntil: 999999, severity: 'critical' });
  assert.equal(store.find('im-9')?.severity, 'critical');
  assert.equal(store.find('nope'), undefined);
  store.configure(16);
  store.clear();
  assert.equal(store.stats().total, 0);
});

test('countRecent and keyword parsing', () => {
  const events = [makeEvent({ ts: 3000 }), makeEvent({ ts: 1500 }), makeEvent({ ts: 1000 })];
  assert.equal(countRecent(events, 3500, 2000), 2);
  assert.equal(countRecent(events, 3500, 1499), 1);
  assert.equal(countRecent(events, 3500, 100), 0);
  assert.equal(countRecent([], 3500, 100), 0);
  assert.deepEqual(parseKeywordList('失败, 紧急，Critical、Outage\n'), ['失败', '紧急', 'Critical', 'Outage']);
});

test('eventMatchesSlot maps buckets with keywords/regex, slotId associations and process apps', () => {
  const ev = makeEvent({ bucket: 'im', app: '微信', title: '设计评审群 · 新消息', body: '圆环稿 v2 已上传' });
  const bucketSlot: Pick<SlotBinding, 'id' | 'sourceType' | 'bucket' | 'keywords' | 'regex' | 'enabled'> = { id: 'im', sourceType: 'bucket', bucket: 'im', keywords: [], regex: '', enabled: true };
  assert.equal(eventMatchesSlot(ev, bucketSlot), true);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, bucket: 'mail' }), false);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, enabled: false }), false);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, keywords: ['飞书', 'Slack'] }), false);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, keywords: ['微信'] }), true);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, regex: '圆环稿\\s+v\\d' }), true);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, regex: '不存在的模式' }), false);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, regex: '([' }), false);
  assert.equal(eventMatchesSlot(ev, { ...bucketSlot, keywords: ['微信'], regex: '不存在的模式' }), false, 'both filters must pass');
  assert.equal(eventMatchesSlot(makeEvent({ bucket: 'system', slotId: 'cpu' }), { id: 'cpu', sourceType: 'metric', enabled: true }), true);
  assert.equal(eventMatchesSlot(makeEvent({ bucket: 'system', slotId: 'gpu' }), { id: 'cpu', sourceType: 'metric', enabled: true }), false);
  assert.equal(eventMatchesSlot(makeEvent({ app: 'Code.exe' }), { id: 'p', sourceType: 'process', processName: 'code', enabled: true }), true);
  assert.equal(eventMatchesSlot(ev, { id: 'p', sourceType: 'process', processName: 'Code.exe', enabled: true }), false);
});

test('TriggerEngine implements metric forMs, cooldown, recovery and trigger-local stats', () => {
  const cfg = clonedDefaultConfig();
  const engine = new TriggerEngine(cfg.triggers);
  const snap = emptySnapshot(1, 'zh');
  snap.metrics.cpuLoad = 86;
  snap.metrics.gpuLoad = 10;
  snap.metrics.netLatencyMs = 20;
  // CPU trigger holds for 1200 ms with cooldown 15000 ms.
  assert.equal(engine.evaluateMetrics(snap, 1000, 'zh').length, 0);
  assert.equal(engine.evaluateMetrics(snap, 2000, 'zh').length, 0);
  const fires = engine.evaluateMetrics(snap, 2500, 'zh');
  assert.equal(fires.length, 1);
  assert.equal(fires[0].trigger.id, 'rule-cpu');
  assert.equal(fires[0].effects.alert, 'warning');
  assert.match(fires[0].detail ?? '', /> 85/);
  assert.equal(engine.evaluateMetrics(snap, 3000, 'zh').length, 0, 'cooldown suppresses immediate re-fire');
  assert.equal(engine.evaluateMetrics(snap, 16000, 'zh').length, 0, 'needs a fresh forMs window after firing');
  assert.equal(engine.evaluateMetrics(snap, 17500, 'zh').length, 1);
  assert.equal(engine.stats()['rule-cpu'].count, 2);
  // Recovery resets the sustained window.
  snap.metrics.cpuLoad = 20;
  engine.evaluateMetrics(snap, 50000, 'zh');
  snap.metrics.cpuLoad = 90;
  assert.equal(engine.evaluateMetrics(snap, 51000, 'zh').length, 0);
  assert.equal(engine.evaluateMetrics(snap, 52500, 'zh').length, 1);
  // Other triggers unaffected.
  snap.metrics.gpuLoad = 95;
  snap.metrics.netLatencyMs = 180;
  assert.equal(engine.evaluateMetrics(snap, 54000, 'zh').length, 0);
  const fires2 = engine.evaluateMetrics(snap, 57000, 'zh');
  assert.deepEqual(fires2.map((f) => f.trigger.id).sort(), ['rule-gpu', 'rule-latency']);
});

test('event conditions and triggers support contains-any, equals, regex, bucket filter and cooldown', () => {
  const ev = makeEvent({ bucket: 'mail', app: 'Outlook', title: '发布流水线', body: 'Build Critical failure, 请紧急处理' });
  assert.equal(eventConditionMatches({ type: 'event', field: 'text', op: 'contains', value: '失败, 紧急, Critical' }, ev), true);
  assert.equal(eventConditionMatches({ type: 'event', field: 'text', op: 'contains', value: '成功, 完成' }, ev), false);
  assert.equal(eventConditionMatches({ type: 'event', field: 'text', op: 'contains', value: '   ' }, ev), false);
  assert.equal(eventConditionMatches({ type: 'event', field: 'app', op: 'equals', value: 'outlook' }, ev), true);
  assert.equal(eventConditionMatches({ type: 'event', field: 'app', op: 'equals', value: 'Out' }, ev), false);
  assert.equal(eventConditionMatches({ type: 'event', field: 'body', op: 'regex', value: 'build\\s+critical' }, ev), true);
  assert.equal(eventConditionMatches({ type: 'event', field: 'body', op: 'regex', value: '(' }, ev), false);
  assert.equal(eventConditionMatches({ type: 'event', field: 'text', op: 'contains', value: '紧急', bucket: 'im' }, ev), false);
  assert.equal(eventConditionMatches({ type: 'event', field: 'text', op: 'contains', value: '紧急', bucket: 'mail' }, ev), true);

  const trigger: Trigger = {
    id: 'kw', name: 'Critical keywords', enabled: true,
    when: { type: 'event', field: 'text', op: 'contains', value: '失败, Critical' },
    target: 'auto', then: { pulse: 1, elevate: 0.8, holdMs: 6000, pinMs: 9000, alert: 'critical' }, cooldownMs: 3500,
  };
  const disabled = { ...trigger, id: 'off', enabled: false };
  const engine = new TriggerEngine([trigger, disabled]);
  const first = engine.evaluateEvent(ev, 1000);
  assert.equal(first.length, 1);
  assert.equal(first[0].effects.alert, 'critical');
  assert.equal(engine.evaluateEvent(ev, 2000).length, 0, 'cooldown');
  assert.equal(engine.evaluateEvent(ev, 4500).length, 1);
  assert.equal(engine.stats().kw.count, 2);
  assert.equal(engine.stats().off.count, 0);
});

test('AudioAnalyzer auto-gains, clamps reactivity, and decays to idle without new data', () => {
  const a = new AudioAnalyzer();
  const audio = new Float32Array(128);
  for (let i = 0; i < 64; i++) {
    audio[i] = (i < 8 ? 0.9 : i < 30 ? 0.35 : 0.08) * (1 - i / 110);
    audio[i + 64] = audio[i] * 0.8;
  }
  for (let k = 0; k < 30; k++) a.update(audio, 1000 + k * 33, 1000 + k * 33, 0.033, 1);
  assert.equal(a.active, true);
  assert.ok(a.energy > 0.05 && a.energy <= 1.5);
  assert.ok(a.bass > 0 && a.mid > 0 && a.high >= 0);
  for (let i = 0; i < 64; i++) assert.ok(a.bands[i] >= 0 && a.bands[i] <= 1, `band ${i} clamped`);
  // Reactivity 0 silences the spectrum target.
  for (let k = 0; k < 80; k++) a.update(audio, 2000 + k * 33, 2000 + k * 33, 0.033, 0);
  assert.equal(a.active, false);
  assert.ok(a.energy < 0.02);
  for (let i = 0; i < 64; i++) assert.ok(a.bands[i] < 0.02, `band ${i} decayed`);
  // Stale audio (more than 520 ms old) also counts as silence.
  a.reset();
  a.update(audio, 1000, 5000, 0.033, 1);
  assert.equal(a.active, false);
  assert.ok(a.energy < 0.01);
  // Reactivity scales the target and clamps at 1.
  const b = new AudioAnalyzer();
  for (let k = 0; k < 40; k++) b.update(audio, 1000 + k * 33, 1000 + k * 33, 0.033, 2);
  for (let i = 0; i < 64; i++) assert.ok(b.bands[i] >= 0 && b.bands[i] <= 1);
  assert.equal(b.active, true);
});

test('Companion protocol parser and sanitizers reject malformed data and clamp hostile input', () => {
  assert.equal(parseCompanionMessage('not json'), null);
  assert.equal(parseCompanionMessage(JSON.stringify({ protocol: 'other', v: 1, type: 'snapshot' })), null);
  assert.equal(parseCompanionMessage(JSON.stringify({ protocol: 'clt-hud', v: 2, type: 'snapshot' })), null);
  assert.ok(parseCompanionMessage(JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'pong', ts: 1 })));
  assert.equal(parseCompanionMessage('x'.repeat(700_000)), null);

  const huge = {
    ts: -5,
    source: 'sim',
    host: { hostname: 'A'.repeat(500), os: 42, cpuModel: 'X'.repeat(500), cores: 99999, threads: -4, totalMemBytes: 1e20, account: 'u', ip: '1.2.3.4' },
    metrics: { cpuLoad: 999, gpuLoad: -20, memUsedPct: 250, memTotalBytes: 1000, memUsedBytes: 500, diskReadBps: -5, netDownBps: 1e30, netLatencyMs: 50000, netJitterMs: -2, batteryPct: 150, processCount: 9999999, portCount: -3, cpuTemp: 1000 },
    processes: Array.from({ length: 80 }, (_, i) => ({
      pid: i + 1, name: 'p'.repeat(300), cpu: 500, memPct: -1, memMb: 1e12,
      path: i === 0 ? `C:\\Users\\someone\\${'x'.repeat(400)}.exe` : undefined,
      startedAt: i === 0 ? 123456 : 'not-a-number',
    })),
    network: {
      iface: 'N'.repeat(300), mode: 'hacked', detail: 'D'.repeat(300),
      ports: Array.from({ length: 40 }, (_, i) => ({ port: 70000 + i, proto: 'tcp', count: 99999 })),
      adapter: 'A'.repeat(300), ipv4: '192.0.2.10', prefixLength: 999, gateway: 'G'.repeat(200),
      dns: ['192.0.2.53', 42, 'x'.repeat(100)], linkSpeedMbps: 99999999, linkStatus: 'U'.repeat(60),
      rxBytes: 1e30, txBytes: -50, rxPackets: 1e30, txPackets: 7, rxPps: 1e30, txPps: -1,
      rxErrors: 1e30, txErrors: 2, rxDropped: 1e30, txDropped: 3, utilPct: 500, lossPct: -3,
      latencyMinMs: 90000, latencyAvgMs: -1, latencyMaxMs: 4.5, latencyTarget: 'T'.repeat(300),
      tcpConnections: 1e30, tcpEstablished: -1, tcpListen: 12, tcpTimeWait: 4, tcpOther: 3, udpEndpoints: 1e30,
    },
    activeWindow: { app: 'A'.repeat(300), title: 'T'.repeat(500) },
  };
  const snap = sanitizeSnapshot(huge, 12345);
  assert.ok(snap);
  if (!snap) return;
  assert.equal(snap.source, 'live');
  assert.equal(snap.ts, 12345);
  assert.equal(snap.host.hostname.length, 80);
  assert.equal(snap.host.os, 'Unknown');
  assert.equal(snap.metrics.cpuLoad, 100);
  assert.equal(snap.metrics.gpuLoad, 0);
  assert.equal(snap.metrics.memUsedPct, 100);
  assert.equal(snap.metrics.netDownBps, 100 * 1024 ** 3);
  assert.equal(snap.metrics.netLatencyMs, 10000);
  assert.equal(snap.metrics.batteryPct, 100);
  assert.equal(snap.processes.length, 40);
  assert.equal(snap.processes[0].name.length, 80);
  assert.equal(snap.processes[0].path?.length, 260, 'executable path is length-bounded');
  assert.equal(snap.processes[0].startedAt, 123456);
  assert.equal(snap.processes[1].path, '');
  assert.equal(snap.processes[1].startedAt, null);
  assert.equal(snap.network.mode, 'unknown');
  assert.equal(snap.network.ports.length, 16);
  assert.equal(snap.network.ports[0].port, 65535);
  assert.equal(snap.network.adapter?.length, 160);
  assert.equal(snap.network.gateway?.length, 64);
  assert.deepEqual(snap.network.dns, ['192.0.2.53', 'x'.repeat(64)], 'DNS addresses are filtered, bounded and capped');
  assert.equal(snap.network.prefixLength, 128);
  assert.equal(snap.network.linkSpeedMbps, 1_000_000);
  assert.equal(snap.network.linkStatus?.length, 24);
  assert.equal(snap.network.rxBytes, 1e15);
  assert.equal(snap.network.txBytes, 0);
  assert.equal(snap.network.utilPct, 100);
  assert.equal(snap.network.lossPct, 0);
  assert.equal(snap.network.latencyMinMs, 10000);
  assert.equal(snap.network.latencyAvgMs, 0);
  assert.equal(snap.network.latencyTarget?.length, 120);
  assert.equal(snap.network.tcpConnections, 200000);
  assert.equal(snap.network.tcpEstablished, 0);
  assert.equal(snap.network.udpEndpoints, 200000);
  assert.equal(snap.activeWindow?.title.length, 160);
  assert.equal(sanitizeSnapshot({ metrics: null }, 1), null);
  assert.equal(sanitizeSnapshot(null, 1), null);
  // A minimal valid snapshot fills sensible zeros/defaults.
  const minimal = sanitizeSnapshot({ metrics: { cpuLoad: 12.5, memTotalBytes: 1024, memUsedPct: 50 } }, 1);
  assert.ok(minimal && minimal.metrics.cpuLoad === 12.5 && minimal.metrics.memUsedBytes === 512);
  assert.equal(minimal?.metrics.gpuLoad, null);

  const events = sanitizeEvents([
    { id: 'a', bucket: 'im', app: 'App', title: 'T', body: 'B', severity: 'critical', ts: 9999999999999, dueAt: -5 },
    { id: 'b', bucket: 'reserve', app: 'X', title: 'X', body: 'X' },
    { id: 'c', bucket: 'not-a-bucket', app: 'App', title: '', body: '', severity: 'nope', ts: 'bad' },
    'not an object',
    ...Array.from({ length: 40 }, (_, i) => ({ id: `z${i}`, bucket: 'im', title: 't', body: 'b' })),
  ], 1_000_000);
  assert.ok(events.length <= 32);
  assert.equal(events[0].origin, 'companion');
  assert.equal(events[0].id, 'c-a');
  assert.equal(events[0].severity, 'critical');
  assert.equal(events[0].ts, 1_060_000);
  assert.equal(events.filter((e) => e.bucket === 'reserve').length, 0);
  assert.equal(events[1].bucket, 'notification');
  assert.equal(events[1].title, 'Signal');
});

test('Simulator produces smooth in-range telemetry, backlog, periodic events and critical alerts', () => {
  const sim = new Simulator('zh');
  const backlog = sim.start(1_000_000, true);
  assert.equal(backlog.length, 6);
  assert.equal(backlog.every((e) => e.origin === 'sim' && e.id.startsWith('sim-')), true);
  assert.ok(backlog.some((e) => e.bucket === 'calendar' && (e.dueAt ?? 0) > 1_000_000));
  assert.deepEqual(sim.start(1_000_000, false), []);
  const events: HudEvent[] = [];
  let snaps = 0;
  let last: TelemetrySnapshot | null = null;
  for (let i = 0; i < 160; i++) {
    const step = sim.advance(1_000_000 + i * 250, 0.25, 'zh');
    if (step.snapshotDue) {
      snaps += 1;
      last = step.snapshot;
      assert.equal(step.snapshot.source, 'sim');
      assert.ok(step.snapshot.metrics.cpuLoad >= 0 && step.snapshot.metrics.cpuLoad <= 100);
      assert.ok(step.snapshot.metrics.memUsedPct >= 0 && step.snapshot.metrics.memUsedPct <= 100);
      assert.ok((step.snapshot.metrics.netLatencyMs ?? 0) >= 0);
      assert.ok(step.snapshot.processes.length > 0);
      assert.equal(step.snapshot.processes[0].cpu >= step.snapshot.processes[step.snapshot.processes.length - 1].cpu, true);
    }
    events.push(...step.events);
  }
  assert.ok(snaps >= 38);
  assert.ok(events.length >= 4, 'events generated over 40 simulated seconds');
  assert.ok(events.some((e) => e.bucket === 'build' || e.bucket === 'security'), 'normal rotation includes build/security');
  assert.ok(events.some((e) => e.severity === 'critical'), 'periodic critical alert delivered within 40 s');
  assert.ok(events.some((e) => ['im', 'mail', 'notification', 'calendar', 'clipboard'].includes(e.bucket)));
  assert.equal(new Set(events.map((e) => e.id)).size, events.length, 'event ids unique');
  assert.ok(last && last.host.hostname.length > 0);
  // English simulator emits English event templates.
  const simEn = new Simulator('en');
  simEn.start(1, false);
  let enEvents: HudEvent[] = [];
  for (let i = 0; i < 60 && !enEvents.length; i++) enEvents = enEvents.concat(simEn.advance(1000 + i * 250, 0.25, 'en').events);
  assert.ok(enEvents.length > 0);
  assert.ok(!/[\u4e00-\u9fff]/.test(`${enEvents[0].app} ${enEvents[0].title} ${enEvents[0].body}`), 'English templates have no CJK');
});

test('slot runtime defaults are coherent', () => {
  const slot = createSlotRuntime(clonedDefaultConfig().slots[0], 0);
  assert.equal(slot.binding.id, 'cpu');
  assert.equal(slot.label, 'CPU');
  assert.equal(slot.activity, 0);
  assert.equal(slot.muted, false);
  assert.equal(slot.colorRole, 'primary');
  assert.equal(slot.source.type, 'metric');
});

test('network link quality and rate formatting stay bounded and deterministic', () => {
  const snap = emptySnapshot(0, 'zh');
  snap.network.mode = 'direct';
  snap.network.linkStatus = 'Up';
  snap.metrics.netLatencyMs = 10;
  snap.metrics.netJitterMs = 0;
  snap.network.lossPct = 0;
  assert.equal(networkQualityScore(snap, false), 100);
  snap.network.lossPct = 8;
  snap.metrics.netLatencyMs = 220;
  snap.metrics.netJitterMs = 25;
  const degraded = networkQualityScore(snap, false);
  assert.ok(degraded >= 5 && degraded < 40, 'latency/jitter/loss degrade the heuristic score');
  snap.network.linkStatus = 'Disconnected';
  assert.equal(networkQualityScore(snap, false), 10, 'a down link caps the score');
  assert.equal(networkQualityScore(snap, true), 0, 'offline display state has no link score');
  assert.equal(formatLinkSpeed(null), '--');
  assert.equal(formatLinkSpeed(0), '--');
  assert.equal(formatLinkSpeed(100), '100 Mbps');
  assert.equal(formatLinkSpeed(2500), '2.5 Gbps');
  assert.equal(formatLinkSpeed(10000), '10 Gbps');
});

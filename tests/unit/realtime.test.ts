import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultConfig, realtime64Slots, SLOT_PRESETS, SLOT_PRESET_IDS } from '../../src/shared/defaults';
import { validateSlots } from '../../src/shared/config';
import { slotSourceIdentity, uniqueSlotSourceCount } from '../../src/shared/liveSources';
import { normalizeRawProperties, mapWeProperties } from '../../src/platform/mapProperties';
import { sanitizeSnapshot } from '../../src/runtime/protocol';
import { applySlotPack, FULL_PRESETS } from '../../src/studio/presets';

test('realtime64 is exactly 64 distinct, real, non-reserve channels', () => {
  assert.ok((SLOT_PRESET_IDS as readonly string[]).includes('realtime64'));
  const slots = realtime64Slots();
  assert.equal(slots.length, 64);
  assert.equal(new Set(slots.map((s) => s.id)).size, 64, 'slot ids are unique');
  assert.equal(new Set(slots.map((s) => s.label)).size, 64, 'slot labels are unique');
  assert.equal(new Set(slots.map((s) => s.short)).size, 64, 'short labels are unique');
  assert.equal(slots.filter((s) => s.sourceType === 'bucket' || s.sourceType === 'process').length, 0);
  assert.equal(slots.some((s) => s.bucket === 'reserve'), false);
  const metric = slots.filter((s) => s.sourceType === 'metric');
  const core = slots.filter((s) => s.sourceType === 'core');
  const rank = slots.filter((s) => s.sourceType === 'cpuRank');
  assert.equal(metric.length, 14);
  assert.equal(core.length, 16);
  assert.equal(rank.length, 34);
  assert.deepEqual(metric.map((s) => s.metric).sort(), [
    'cpu.load', 'disk.read', 'disk.usedPct', 'disk.write', 'gpu.load', 'gpu.mem', 'mem.usedPct',
    'net.down', 'net.jitter', 'net.latency', 'net.up', 'ports.count', 'proc.count', 'system.uptime',
  ].sort());
  // Null-on-many-hosts sensors (temperatures, battery) are deliberately not part of the live proof.
  assert.equal(metric.some((s) => s.metric === 'cpu.temp' || s.metric === 'gpu.temp' || s.metric === 'battery.level'), false);
  assert.deepEqual(core.map((s) => s.coreIndex), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.deepEqual(rank.map((s) => s.processRank), Array.from({ length: 34 }, (_, i) => i + 1));
  // Every measurement identity differs: no slot charts the same real source twice.
  assert.equal(new Set(slots.map(slotSourceIdentity)).size, 64);
  assert.equal(uniqueSlotSourceCount(slots), 64);
  // Flow graph: every target is the core or another channel of this pack.
  const ids = new Set(slots.map((s) => s.id));
  for (const slot of slots) {
    assert.ok(slot.flowTarget === 'core' || ids.has(slot.flowTarget), `${slot.id} flowTarget`);
    assert.notEqual(slot.flowTarget, slot.id);
  }
  const parsed = validateSlots(JSON.parse(JSON.stringify(slots)));
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.errors.join('; '));
});

test('config validation accepts core/cpuRank bindings and rejects out-of-range indices', () => {
  const base = createDefaultConfig().slots[0];
  const core = validateSlots([{ ...base, id: 'c1', sourceType: 'core', coreIndex: 16 }]);
  assert.equal(core.ok, true);
  assert.equal(core.ok && core.value[0].coreIndex, 16);
  assert.equal(core.ok && 'metric' in core.value[0], false, 'irrelevant fields are stripped');
  const rank = validateSlots([{ ...base, id: 'r1', sourceType: 'cpuRank', processRank: 40 }]);
  assert.equal(rank.ok, true);
  assert.equal(rank.ok && rank.value[0].processRank, 40);
  for (const bad of [
    { ...base, sourceType: 'core' },
    { ...base, sourceType: 'core', coreIndex: 0 },
    { ...base, sourceType: 'core', coreIndex: 65 },
    { ...base, sourceType: 'core', coreIndex: 1.5 },
    { ...base, sourceType: 'cpuRank' },
    { ...base, sourceType: 'cpuRank', processRank: 0 },
    { ...base, sourceType: 'cpuRank', processRank: 41 },
  ]) {
    assert.equal(validateSlots([bad]).ok, false);
  }
});

test('the realtime64 Wallpaper Engine pack forces 64 sectors and disables simulation', () => {
  const raw = normalizeRawProperties({
    slot_preset: 'realtime64',
    slot_count: 24,
    simulation_fallback: true,
  });
  const { config, warnings } = mapWeProperties(raw, 'zh');
  assert.deepEqual(warnings, []);
  assert.equal(config.appearance.ring.slotCount, 64);
  assert.equal(config.slots.length, 64);
  assert.equal(config.companion.fallbackSimulation, false);
  assert.equal(uniqueSlotSourceCount(config.slots), 64);
  assert.equal(config.slots.filter((s) => s.sourceType === 'core').length, 16);
  assert.equal(config.slots.filter((s) => s.sourceType === 'cpuRank').length, 34);
  // Other packs keep their old count and simulation option.
  const other = mapWeProperties(normalizeRawProperties({ slot_preset: 'telemetry', slot_count: 24 }), 'zh').config;
  assert.equal(other.appearance.ring.slotCount, 24);
  assert.equal(other.companion.fallbackSimulation, true);
  const minimal = mapWeProperties(normalizeRawProperties({ slot_preset: 'minimal', slot_count: 40 }), 'zh').config;
  assert.equal(minimal.appearance.ring.slotCount, 12);
});

test('custom slot JSON still overrides bindings but realtime64 stays 64-wide and strict', () => {
  const custom = [
    { ...createDefaultConfig().slots[0], id: 'mine', label: 'MINE', short: 'MY' },
    { ...createDefaultConfig().slots[1], id: 'mine2', label: 'MINE2', short: 'M2' },
  ];
  const { config } = mapWeProperties(normalizeRawProperties({
    slot_preset: 'realtime64',
    slot_count: 24,
    simulation_fallback: true,
    slots_json: JSON.stringify(custom),
  }), 'zh');
  assert.equal(config.appearance.ring.slotCount, 64);
  assert.equal(config.companion.fallbackSimulation, false);
  assert.equal(config.slots.length, 64);
  assert.equal(config.slots[0].id, 'mine');
  // Remaining sectors are honest reserve channels, never fabricated telemetry.
  assert.equal(config.slots.slice(2).every((s) => s.bucket === 'reserve'), true);
});

test('Studio realtime64 pack and full preset are unique and strict', () => {
  const pack = applySlotPack(createDefaultConfig(), 'realtime64');
  assert.equal(pack.appearance.ring.slotCount, 64);
  assert.equal(pack.companion.fallbackSimulation, false);
  assert.equal(pack.slots.length, 64);
  assert.equal(uniqueSlotSourceCount(pack.slots), 64);
  const preset = FULL_PRESETS.find((p) => p.id === 'realtime-matrix-64');
  assert.ok(preset, 'realtime matrix full preset exists');
  const built = preset!.build();
  assert.equal(built.appearance.ring.slotCount, 64);
  assert.equal(built.slots.length, 64);
  assert.equal(uniqueSlotSourceCount(built.slots), 64);
  assert.equal(built.companion.fallbackSimulation, false);
  assert.deepEqual(built.slots, SLOT_PRESETS.realtime64());
});

test('protocol sanitizes per-core loads to at most 64 finite percentages', () => {
  const snap = sanitizeSnapshot({
    metrics: {
      cpuLoad: 12,
      cpuCoreLoads: [10, 150, -5, 'x', null, 99.5, Number.NaN],
    },
  }, 1);
  assert.ok(snap);
  assert.deepEqual(snap!.metrics.cpuCoreLoads, [10, 100, 0, 99.5]);
  const many = sanitizeSnapshot({
    metrics: { cpuLoad: 1, cpuCoreLoads: Array.from({ length: 100 }, () => 2) },
  }, 1);
  assert.equal(many!.metrics.cpuCoreLoads.length, 64);
  const missing = sanitizeSnapshot({ metrics: { cpuLoad: 1 } }, 1);
  assert.deepEqual(missing!.metrics.cpuCoreLoads, []);
});

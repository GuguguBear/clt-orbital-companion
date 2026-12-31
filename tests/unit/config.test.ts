import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateConfig,
  validateSlots,
  validateTriggers,
  parseSlotsJson,
  parseTriggersJson,
} from '../../src/shared/config';
import {
  cloneConfig,
  createDefaultConfig,
  defaultTriggers,
  ensureSlotCapacity,
  minimalSlots,
  PALETTES,
  signalSlots,
  telemetrySlots,
} from '../../src/shared/defaults';
import { configToJson, configToYaml, parseConfigText } from '../../src/shared/configIo';
import { FULL_PRESETS } from '../../src/studio/presets';
import { ARCHITECTURES, ARCHITECTURE_IDS } from '../../src/shared/architecture';

test('default config validates and carries complete sections', () => {
  const cfg = createDefaultConfig();
  const res = validateConfig(cfg);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.version, 1);
  assert.equal(res.value.slots.length, 24);
  assert.equal(res.value.appearance.ring.slotCount, 24);
  assert.equal(res.value.appearance.architecture, 'orbital');
  assert.equal(res.value.triggers.length, 4);
  assert.equal(res.value.aggregator.criticalFloor, true);
  assert.equal(res.value.companion.port, 17890);
});

test('all slot presets have unique ids and expected sizes', () => {
  const tele = telemetrySlots();
  const sig = signalSlots();
  const min = minimalSlots();
  assert.equal(tele.length, 24);
  assert.equal(sig.length, 24);
  assert.equal(min.length, 12);
  for (const slots of [tele, sig, min]) {
    assert.equal(new Set(slots.map((s) => s.id)).size, slots.length);
    const res = validateSlots(slots);
    assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
    for (const s of slots) {
      if (s.flowTarget !== 'core') assert.ok(slots.some((x) => x.id === s.flowTarget), `flow target ${s.flowTarget} exists`);
    }
  }
});

test('ensureSlotCapacity appends unique reserve channels without mutating input', () => {
  const src = minimalSlots();
  const out = ensureSlotCapacity(src, 64);
  assert.equal(src.length, 12);
  assert.equal(out.length, 64);
  assert.equal(new Set(out.map((s) => s.id)).size, 64);
  for (const s of out.slice(12)) {
    assert.equal(s.sourceType, 'bucket');
    assert.equal(s.bucket, 'reserve');
  }
  assert.equal(validateSlots(out).ok, true);
  // If earlier IDs collide with generated aux names, capacity still reaches target with unique ids.
  const colliding = [{ ...src[0], id: 'aux-13' }, ...src];
  const filled = ensureSlotCapacity(colliding, 20);
  assert.equal(new Set(filled.map((s) => s.id)).size, filled.length);
  assert.ok(filled.length >= 20);
});

test('validateConfig rejects out-of-range / malformed fields', () => {
  const base = () => cloneConfig(createDefaultConfig());
  const cases: Array<[string, (c: ReturnType<typeof base>) => void]> = [
    ['slotCount too low', (c) => { c.appearance.ring.slotCount = 8; }],
    ['slotCount fractional', (c) => { c.appearance.ring.slotCount = 24.5; }],
    ['bad theme', (c) => { (c.appearance as unknown as { theme: string }).theme = 'neon'; }],
    ['bad architecture', (c) => { (c.appearance as unknown as { architecture: string }).architecture = 'floating-cards'; }],
    ['bad color', (c) => { c.appearance.colors.primary = 'silver'; }],
    ['bad display font', (c) => { (c.appearance.fonts as unknown as { display: string }).display = 'Comic Sans'; }],
    ['bad direction', (c) => { (c.appearance.ring as unknown as { rotationDirection: string }).rotationDirection = 'left'; }],
    ['duplicate slot ids', (c) => { c.slots[1].id = c.slots[0].id; }],
    ['invalid regex', (c) => { c.slots[10].regex = '(['; }],
    ['empty slot label', (c) => { c.slots[0].label = ''; }],
    ['bad mask mode', (c) => { (c.privacy as unknown as { maskNotifications: string }).maskNotifications = 'x'; }],
    ['bad trigger metric', (c) => { c.triggers[0].when = { type: 'metric', metric: 'invalid.metric' as never, op: 'gt', value: 1, forMs: 0 }; }],
    ['bad trigger op', (c) => { (c.triggers[1].when as unknown as { op: string }).op = 'approx'; }],
    ['bad quiet time', (c) => { c.quietHours.start = '25:00'; }],
    ['bad port', (c) => { c.companion.port = 70000; }],
    ['bad ring buffer', (c) => { c.aggregator.ringSizePerSlot = 8; }],
    ['bad version', (c) => { (c as unknown as { version: number }).version = 2; }],
    ['trigger cooldown negative', (c) => { c.triggers[0].cooldownMs = -1; }],
  ];
  for (const [name, mutate] of cases) {
    const cfg = base();
    mutate(cfg);
    const res = validateConfig(cfg);
    assert.equal(res.ok, false, `${name} should be rejected`);
  }
});

test('eleven distinct architecture themes validate and round-trip through config', () => {
  assert.ok(ARCHITECTURES.length >= 11, 'at least eleven structural themes are offered');
  assert.equal(new Set(ARCHITECTURE_IDS).size, ARCHITECTURES.length, 'architecture ids are unique');
  assert.equal(new Set(ARCHITECTURES.map((a) => a.zh)).size, ARCHITECTURES.length, 'Chinese names are distinct');
  assert.equal(new Set(ARCHITECTURES.map((a) => a.en)).size, ARCHITECTURES.length, 'English names are distinct');
  assert.equal(new Set(ARCHITECTURES.map((a) => `${a.descZh}|${a.descEn}`)).size, ARCHITECTURES.length, 'every architecture describes a distinct layout');
  for (const id of ARCHITECTURE_IDS) {
    const cfg = cloneConfig(createDefaultConfig());
    cfg.appearance.architecture = id;
    const res = validateConfig(cfg);
    assert.equal(res.ok, true, `${id} validates`);
    if (res.ok) assert.equal(res.value.appearance.architecture, id);
  }
  const partial = validateConfig({ version: 1, appearance: { theme: 'frost' } });
  assert.equal(partial.ok, true);
  if (partial.ok) assert.equal(partial.value.appearance.architecture, 'orbital', 'older configs without architecture default to orbital');
});

test('partial config merges defaults and applies matching theme palette', () => {
  const res = validateConfig({ version: 1, appearance: { theme: 'frost' }, quietHours: { enabled: true } });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.deepEqual(res.value.appearance.colors, PALETTES.frost);
  assert.equal(res.value.quietHours.enabled, true);
  assert.equal(res.value.quietHours.start, '23:00');
  assert.equal(res.value.slots.length, 24);
  const noVersion = validateConfig({ appearance: { theme: 'gold' } });
  assert.equal(noVersion.ok, true);
  if (noVersion.ok) assert.ok(noVersion.warnings.some((w) => w.includes('version')));
});

test('slot flow targets pointing at missing slots degrade to core', () => {
  const cfg = cloneConfig(createDefaultConfig());
  cfg.slots[0].flowTarget = 'does-not-exist';
  cfg.slots[1].flowTarget = cfg.slots[1].id;
  const res = validateConfig(cfg);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.slots[0].flowTarget, 'core');
  assert.equal(res.value.slots[1].flowTarget, 'core');
});

test('slot + trigger JSON parsers validate and report friendly errors', () => {
  const okSlots = parseSlotsJson(JSON.stringify(telemetrySlots().slice(0, 3)));
  assert.equal(okSlots.ok, true);
  const badSlots = parseSlotsJson('{not json}');
  assert.equal(badSlots.ok, false);
  if (!badSlots.ok) assert.match(badSlots.errors[0], /JSON 解析失败/);
  const empty = parseSlotsJson('   ');
  assert.equal(empty.ok, false);
  const okTriggers = parseTriggersJson(JSON.stringify(defaultTriggers()));
  assert.equal(okTriggers.ok, true);
  const badTriggers = parseTriggersJson('[{"id":"x"}]');
  assert.equal(badTriggers.ok, false);
  if (!badTriggers.ok) assert.ok(badTriggers.errors.length > 0);
});

test('trigger validation handles metric forMs bounds, event regex and effects', () => {
  const base = defaultTriggers()[0];
  const invalidRegex = { ...base, when: { type: 'event' as const, field: 'text' as const, op: 'regex' as const, value: '(' } };
  assert.equal(validateTriggers([invalidRegex]).ok, false);
  const badPulse = { ...base, then: { ...base.then, pulse: 1.5 } };
  assert.equal(validateTriggers([badPulse]).ok, false);
  const badFor = { ...base, when: { ...base.when, forMs: -1 } };
  assert.equal(validateTriggers([badFor]).ok, false);
  const dup = [base, { ...base }];
  assert.equal(validateTriggers(dup).ok, false);
});

test('JSON and YAML export/import round-trip including all preset variants', () => {
  const configs = [createDefaultConfig(), ...FULL_PRESETS.map((p) => p.build())];
  for (const cfg of configs) {
    const jsonRound = parseConfigText(configToJson(cfg));
    assert.equal(jsonRound.ok, true);
    if (jsonRound.ok) assert.deepEqual(jsonRound.config, validateConfig(cfg).ok ? (validateConfig(cfg) as { value: unknown }).value : cfg);
    const yamlRound = parseConfigText(configToYaml(cfg));
    assert.equal(yamlRound.ok, true);
    if (yamlRound.ok) {
      const res = validateConfig(cfg);
      if (res.ok) assert.deepEqual(yamlRound.config, res.value);
    }
  }
});

test('parseConfigText rejects empty, invalid JSON/YAML and non-objects', () => {
  assert.equal(parseConfigText('').ok, false);
  assert.equal(parseConfigText('{ nope }').ok, false);
  assert.equal(parseConfigText('- a\n- b\n').ok, false);
  assert.equal(parseConfigText('hello: world').ok, false);
  assert.equal(parseConfigText(configToJson(createDefaultConfig()).replace('"slotCount": 24', '"slotCount": 200')).ok, false);
});

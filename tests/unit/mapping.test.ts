import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyRawProperties,
  mapWeProperties,
  normalizeRawProperties,
  splitList,
} from '../../src/platform/mapProperties';
import { cloneConfig, createDefaultConfig, ensureSlotCapacity, minimalSlots, signalSlots, telemetrySlots } from '../../src/shared/defaults';
import { hexToWeColor, weColorToHex } from '../../src/shared/color';
import { configToWeSuggestions, configToWeSuggestionJson } from '../../src/shared/weSuggest';
import { FULL_PRESETS } from '../../src/studio/presets';
import { ARCHITECTURE_IDS } from '../../src/shared/architecture';
import type { HudConfig } from '../../src/shared/types';

function mappedSubset(c: HudConfig): Record<string, unknown> {
  return {
    appearance: c.appearance,
    slots: c.slots.slice(0, c.appearance.ring.slotCount),
    slotCount: c.appearance.ring.slotCount,
    privacy: c.privacy,
    triggers: c.triggers,
    quietHours: c.quietHours,
    aggregator: { ...c.aggregator, criticalFloor: true },
    companion: c.companion,
  };
}

test('empty properties map to the default runtime config', () => {
  const { config, warnings } = mapWeProperties(emptyRawProperties(), 'zh');
  assert.deepEqual(warnings, []);
  assert.equal(config.appearance.theme, 'silver');
  assert.equal(config.appearance.architecture, 'orbital');
  assert.equal(config.appearance.ring.slotCount, 24);
  assert.equal(config.slots.length, 24);
  assert.equal(config.triggers.length, 4);
  assert.equal(config.triggers[0].name, '处理器负载越限');
  assert.equal(config.aggregator.windowSec, 5);
  assert.equal(config.companion.port, 17890);
  assert.equal(config.quietHours.enabled, false);
});

test('suggestion round-trip reproduces all mapped fields for default, Studio presets and custom colors', () => {
  const configs: HudConfig[] = [createDefaultConfig(), ...FULL_PRESETS.map((p) => p.build())];
  const custom = cloneConfig(createDefaultConfig());
  custom.appearance.theme = 'custom';
  custom.appearance.architecture = 'bento';
  custom.appearance.colors = { primary: '#123456', accent: '#abcdef', alert: '#ff00aa' };
  custom.quietHours = { enabled: true, start: '22:30', end: '06:15' };
  custom.companion = { enabled: true, port: 19001, token: 'local secret', fallbackSimulation: false };
  custom.aggregator = { windowSec: 9, uiThrottleMs: 400, ringSizePerSlot: 128, criticalFloor: true };
  custom.privacy.redactKeywords = ['预算', 'Aether'];
  custom.appearance.ring.slotCount = 37;
  custom.slots = ensureSlotCapacity(custom.slots, 37);
  custom.slots[0].enabled = false;
  custom.slots[3].colorOverride = 'accent';
  custom.slots[4].flowTarget = 'gpu';
  custom.triggers[0].enabled = false;
  custom.triggers[1].when = { type: 'event', field: 'body', op: 'regex', value: 'urgent|立即', bucket: 'im' };
  configs.push(custom);

  for (const cfg of configs) {
    const suggestion = configToWeSuggestions(cfg);
    // UI text fields are not part of the mapped runtime state; suggestions use raw keys only.
    assert.equal('slots_json' in suggestion, true);
    assert.equal('rules_json' in suggestion, true);
    const json = configToWeSuggestionJson(cfg);
    assert.equal(JSON.parse(json).slot_count, cfg.appearance.ring.slotCount);
    const { config: round, warnings } = mapWeProperties(normalizeRawProperties(suggestion), 'zh');
    assert.deepEqual(warnings, [], `no warnings for ${cfg.meta.name}`);
    assert.deepEqual(mappedSubset(round), mappedSubset(cfg), `round-trip fields for ${cfg.meta.name}`);
  }
});

test('layout architecture maps independently from the colour theme for every option', () => {
  for (const id of ARCHITECTURE_IDS) {
    const raw = normalizeRawProperties({ layout_theme: id, theme: 'violet' });
    const { config, warnings } = mapWeProperties(raw, 'zh');
    assert.deepEqual(warnings, []);
    assert.equal(config.appearance.architecture, id, `${id} selected`);
    assert.equal(config.appearance.theme, 'violet', 'palette remains independent');
    assert.equal(configToWeSuggestions(config).layout_theme, id);
  }
  const bad = mapWeProperties(normalizeRawProperties({ layout_theme: 'floating-cards' }), 'zh').config;
  assert.equal(bad.appearance.architecture, 'orbital', 'unknown layout falls back to the default');
});

test('color conversion round-trips 0..1 WE colors and 8-bit hex values', () => {
  for (const hex of ['#000000', '#ffffff', '#edf1f5', '#9bcfeb', '#ff6b57', '#123456', '#abcdef', '#ff00aa', '#010203']) {
    const we = hexToWeColor(hex);
    const parts = we.split(' ').map(Number);
    assert.equal(parts.length, 3);
    assert.ok(parts.every((n) => n >= 0 && n <= 1));
    assert.equal(weColorToHex(we, '#000000'), hex, `${hex} → "${we}" → hex`);
  }
  assert.equal(weColorToHex('0.929 0.945 0.961', '#000000'), '#edf1f5');
  assert.equal(weColorToHex('bad', '#123456'), '#123456');
  assert.equal(weColorToHex('1 0 0', '#000000'), '#ff0000');
});

test('theme palettes win unless theme is custom', () => {
  const raw = normalizeRawProperties({ theme: 'frost', primary_color: '1 0 0' });
  const { config } = mapWeProperties(raw, 'zh');
  assert.equal(config.appearance.theme, 'frost');
  assert.equal(config.appearance.colors.primary, '#e8f4ff');
  const custom = mapWeProperties(normalizeRawProperties({ theme: 'custom', primary_color: '1 0 0', accent_color: '0 1 0', alert_color: '0 0 1' }), 'zh').config;
  assert.equal(custom.appearance.colors.primary, '#ff0000');
  assert.equal(custom.appearance.colors.accent, '#00ff00');
  assert.equal(custom.appearance.colors.alert, '#0000ff');
});

test('slot count 12–64, minimal pack cap, and preset capacity behave correctly', () => {
  const low = mapWeProperties(normalizeRawProperties({ slot_count: 1 }), 'zh').config;
  assert.equal(low.appearance.ring.slotCount, 12);
  const high = mapWeProperties(normalizeRawProperties({ slot_count: 999 }), 'zh').config;
  assert.equal(high.appearance.ring.slotCount, 64);
  assert.equal(high.slots.length, 64);
  assert.equal(new Set(high.slots.map((s) => s.id)).size, 64);
  const minAt40 = mapWeProperties(normalizeRawProperties({ slot_preset: 'minimal', slot_count: 40 }), 'zh').config;
  assert.equal(minAt40.appearance.ring.slotCount, 12);
  assert.deepEqual(minAt40.slots, minimalSlots());
  const signal = mapWeProperties(normalizeRawProperties({ slot_preset: 'signal', slot_count: 24 }), 'zh').config;
  assert.equal(signal.slots[0].id, 'notify');
  const sigHigh = mapWeProperties(normalizeRawProperties({ slot_preset: 'signal', slot_count: 30 }), 'zh').config;
  assert.equal(sigHigh.appearance.ring.slotCount, 30);
  assert.equal(sigHigh.slots[24].bucket, 'reserve');
});

test('custom slots_json and rules_json override packs and built-in rules; invalid JSON falls back with warnings', () => {
  const customSlots = signalSlots().slice(0, 5);
  customSlots[0].label = '我的IM';
  const raw = normalizeRawProperties({ slot_count: 24, slot_preset: 'telemetry', slots_json: JSON.stringify(customSlots) });
  const { config, warnings } = mapWeProperties(raw, 'zh');
  assert.deepEqual(warnings, []);
  assert.equal(config.appearance.ring.slotCount, 12);
  assert.equal(config.slots.length, 12);
  assert.equal(config.slots[0].label, '我的IM');
  assert.equal(config.slots[10].bucket, 'reserve');
  const badSlots = mapWeProperties(normalizeRawProperties({ slots_json: '[{"id":"!"}]' }), 'zh');
  assert.equal(badSlots.warnings.length, 1);
  assert.match(badSlots.warnings[0], /自定义槽位 JSON 无效/);
  assert.equal(badSlots.config.slots.length, 24);

  const customRules = [{ id: 'r1', name: 'Test rule', enabled: true, when: { type: 'event', field: 'app', op: 'equals', value: 'Code.exe' }, target: 'auto', then: { pulse: 1, elevate: 1, holdMs: 1000, pinMs: 2000, alert: 'critical' }, cooldownMs: 0 }];
  const rules = mapWeProperties(normalizeRawProperties({ rules_json: JSON.stringify(customRules) }), 'zh');
  assert.deepEqual(rules.warnings, []);
  assert.equal(rules.config.triggers.length, 1);
  assert.equal(rules.config.triggers[0].id, 'r1');
  const badRules = mapWeProperties(normalizeRawProperties({ rules_json: '{oops' }), 'zh');
  assert.ok(badRules.warnings[0].includes('自定义触发器 JSON 无效'));
  assert.equal(badRules.config.triggers.length, 4);
});

test('built-in rule properties build the expected trigger set and localized names', () => {
  const disabled = mapWeProperties(normalizeRawProperties({ rule_cpu_enabled: false, rule_gpu_enabled: false, rule_latency_enabled: false, rule_keywords: '' }), 'zh').config;
  assert.equal(disabled.triggers.length, 0);
  const custom = mapWeProperties(normalizeRawProperties({ rule_cpu_threshold: 70, rule_gpu_threshold: 150, rule_latency_threshold: 10, rule_keywords: '紧急, Alert' }), 'zh').config;
  assert.equal(custom.triggers.length, 4);
  const cpu = custom.triggers.find((t) => t.id === 'rule-cpu');
  assert.ok(cpu && cpu.when.type === 'metric' && cpu.when.value === 70);
  const gpu = custom.triggers.find((t) => t.id === 'rule-gpu');
  assert.ok(gpu && gpu.when.type === 'metric' && gpu.when.value === 99);
  const lat = custom.triggers.find((t) => t.id === 'rule-latency');
  assert.ok(lat && lat.when.type === 'metric' && lat.when.value === 40);
  const kw = custom.triggers.find((t) => t.id === 'rule-keywords');
  assert.ok(kw && kw.when.type === 'event' && kw.when.value === '紧急, Alert');
  const en = mapWeProperties(normalizeRawProperties({}), 'en').config;
  assert.equal(en.triggers[0].name, 'CPU overload');
});

test('privacy lists, aggregator, quiet hours and companion inputs are normalized', () => {
  const raw = normalizeRawProperties({
    blacklist_apps: '微信, Outlook，1Password; Slack',
    redact_keywords: '预算、Aether, 预算',
    mask_notifications: 'bogus',
    quiet_hours_enabled: true,
    quiet_hours_start: '25:99',
    quiet_hours_end: '06:30',
    companion_enabled: true,
    companion_port: '99999',
    companion_token: 'x'.repeat(200),
    simulation_fallback: false,
    event_window: 99,
    ui_throttle_ms: 1,
    ring_buffer_size: 5000,
  });
  const { config, warnings } = mapWeProperties(raw, 'en');
  assert.deepEqual(config.privacy.blacklistApps, ['微信', 'Outlook', '1Password; Slack']);
  assert.deepEqual(config.privacy.redactKeywords, ['预算', 'Aether']);
  assert.equal(config.privacy.maskNotifications, 'partial');
  assert.equal(config.quietHours.start, '23:00');
  assert.equal(config.quietHours.end, '06:30');
  assert.ok(warnings.some((w) => w.includes('Quiet hours')));
  assert.ok(warnings.some((w) => w.includes('Invalid companion port')));
  assert.equal(config.companion.port, 17890);
  assert.equal(config.companion.token.length, 128);
  assert.equal(config.companion.fallbackSimulation, false);
  assert.equal(config.aggregator.windowSec, 30);
  assert.equal(config.aggregator.uiThrottleMs, 100);
  assert.equal(config.aggregator.ringSizePerSlot, 512);
  assert.equal(splitList('a, b，c、d\nE').join('|'), 'a|b|c|d|E');
});

test('invalid/missing raw properties never throw and always produce a valid config', () => {
  const weird: Record<string, unknown> = {
    theme: { evil: true }, slot_count: 'abc', rotation_speed: NaN, ring_scale: 'big', motion_level: null,
    show_left_rail: 'yes', slots_json: 42, rules_json: [], companion_port: {}, font_scale: 'x',
    primary_color: 123, event_window: 'NaN',
  };
  const { config, warnings } = mapWeProperties(normalizeRawProperties(weird), 'zh');
  assert.equal(config.appearance.theme, 'silver');
  assert.equal(config.appearance.ring.slotCount, 24);
  assert.equal(config.appearance.ring.rotationSpeed, 0.35);
  assert.equal(config.appearance.modules.leftRail, true);
  assert.equal(warnings.length, 0);
  // Arbitrary text in custom slots JSON yields a warning but still a valid normalized config.
  const bad = mapWeProperties(normalizeRawProperties({ slots_json: 'not-json' }), 'zh');
  assert.equal(bad.warnings.length, 1);
  assert.equal(bad.config.appearance.ring.slotCount, 24);
});

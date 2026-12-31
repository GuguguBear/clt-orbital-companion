import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { buildProjectJson, getPropertyDefaults, WE_PROPERTY_SPECS } from '../../src/shared/weProperties';
import { createDefaultConfig } from '../../src/shared/defaults';
import { configToJson } from '../../src/shared/configIo';
import { FULL_PRESETS } from '../../src/studio/presets';

const root = process.cwd();
const project = JSON.parse(readFileSync(resolve(root, 'project.json'), 'utf8')) as Record<string, any>;
const schema = JSON.parse(readFileSync(resolve(root, 'schema/hud-config.schema.json'), 'utf8')) as Record<string, any>;

test('project.json is generated from the single source of truth and has only allowed keys', () => {
  assert.deepEqual(project, JSON.parse(JSON.stringify(buildProjectJson())));
  const allowedTop = new Set(['title', 'description', 'type', 'file', 'tags', 'contentrating', 'ratingsex', 'ratingviolence', 'general']);
  for (const key of Object.keys(project)) assert.ok(allowedTop.has(key), `top-level key ${key} is allowed`);
  for (const forbidden of ['preview', 'version', 'workshopid', 'workshopurl']) assert.equal(forbidden in project, false, `${forbidden} is managed by Wallpaper Engine`);
  const allowedGeneral = new Set(['supportsaudioprocessing', 'properties', 'localization']);
  for (const key of Object.keys(project.general)) assert.ok(allowedGeneral.has(key), `general.${key} is allowed`);
  assert.equal(project.type, 'web');
  assert.equal(project.file, 'index.html');
  assert.deepEqual(project.tags, ['Sci-Fi']);
  assert.equal(project.tags.length, 1);
  assert.equal(project.contentrating, 'Everyone');
  assert.equal(project.ratingsex, 'none');
  assert.equal(project.ratingviolence, 'none');
  assert.equal(project.general.supportsaudioprocessing, true);
  assert.ok(project.title.length > 0 && project.title.length <= 128);
  assert.ok(project.description.length > 0);
});

test('general.properties structure follows the Wallpaper Engine property schema', () => {
  const props = project.general.properties as Record<string, any>;
  const reserved = new Set(['volume', 'rate', 'alignment', 'alignmentposition', 'alignmentx', 'alignmenty', 'alignmentz', 'cameraparallax', 'schemecolor', 'audioprocessing', 'alignmentfliph']);
  const keys = Object.keys(props);
  const seenOrder = new Set<number>();
  let openGroups = 0;
  let minOrder = Infinity;
  for (const spec of WE_PROPERTY_SPECS) {
    assert.ok(spec.key in props, `spec ${spec.key} exists in general.properties`);
  }
  for (const [key, def] of Object.entries(props)) {
    assert.match(key, /^[a-z][a-z0-9_]*$/, `key ${key} uses lowercase letters, digits and underscores`);
    assert.equal(reserved.has(key), false, `${key} is not a reserved WE key`);
    assert.equal(key.startsWith('wec_') || key.startsWith('wcc_'), false);
    assert.equal(typeof def.order, 'number');
    assert.equal(seenOrder.has(def.order), false, `order ${def.order} is unique`);
    seenOrder.add(def.order);
    minOrder = Math.min(minOrder, def.order);
    if (def.type === 'groupend') {
      assert.equal(openGroups > 0, true, `groupend ${key} closes a group`);
      assert.equal('text' in def, false, 'groupend has no text');
      assert.equal('value' in def, false, 'groupend has no value');
      assert.equal('condition' in def, false, 'groupend has no condition');
      openGroups -= 1;
      continue;
    }
    assert.ok(openGroups <= 1, `property ${key} cannot be nested inside multiple groups`);
    assert.equal(typeof def.text, 'string');
    assert.match(def.text, /^user_/, `text of ${key} uses a translation token`);
    if (def.type === 'group') {
      assert.equal(openGroups, 0, `group ${key} must not be nested inside another group`);
      openGroups += 1;
      assert.equal(def.value, '');
      assert.ok(project.general.localization['en-us'][def.text]);
      assert.ok(project.general.localization['zh-chs'][def.text]);
      continue;
    }
    if (def.type === 'text') {
      assert.ok(['none', 'success', 'info', 'warning', 'danger'].includes(def.alerttype));
      assert.equal(def.value, '');
      assert.ok(project.general.localization['en-us'][def.text]);
      assert.ok(project.general.localization['zh-chs'][def.text]);
      continue;
    }
    assert.ok(['bool', 'color', 'slider', 'combo', 'textinput'].includes(def.type), `type of ${key}`);
    if (def.type === 'combo') {
      assert.equal(typeof def.value, 'string', `combo ${key} default is a string`);
      assert.ok(Array.isArray(def.options) && def.options.length > 0, `combo ${key} has options`);
      const values = def.options.map((o: any) => {
        assert.equal(typeof o.value, 'string', `combo ${key} option value must be a string`);
        assert.match(o.label, /^user_/);
        assert.ok(project.general.localization['en-us'][o.label]);
        assert.ok(project.general.localization['zh-chs'][o.label]);
        return o.value;
      });
      assert.ok(values.includes(def.value), `combo ${key} default equals an option value`);
      assert.equal(new Set(values).size, values.length, `combo ${key} option values unique`);
    } else if (def.type === 'slider') {
      assert.equal(typeof def.min, 'number');
      assert.equal(typeof def.max, 'number');
      assert.ok(def.min < def.max);
      assert.equal(typeof def.fraction, 'boolean');
      assert.equal(typeof def.value, 'number');
      assert.ok(def.value >= def.min && def.value <= def.max, `slider ${key} default in range`);
      if (def.fraction === false) {
        assert.equal('precision' in def, false, `integer slider ${key} has no precision`);
        assert.equal('step' in def, false, `integer slider ${key} has no step`);
      } else {
        assert.ok([1, 2, 3, 4].includes(def.precision), `slider ${key} precision in 1..4`);
        assert.ok([1, 0.1, 0.01, 0.001].includes(def.step), `slider ${key} step valid`);
        assert.ok(def.step >= 10 ** -(def.precision - 1) - 1e-12, `slider ${key} step matches precision`);
      }
    } else if (def.type === 'color') {
      const parts = String(def.value).split(' ').map(Number);
      assert.equal(parts.length, 3, `color ${key} is "r g b"`);
      assert.ok(parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 1), `color ${key} components 0..1`);
    } else if (def.type === 'bool') {
      assert.equal(typeof def.value, 'boolean');
    } else if (def.type === 'textinput') {
      assert.equal(typeof def.value, 'string');
    }
    if (def.condition) {
      assert.doesNotMatch(def.condition, /\$/, 'conditions cannot use $');
      const refs = Array.from(String(def.condition).matchAll(/([a-z][a-z0-9_]*)\.value/g)).map((m) => m[1]);
      assert.ok(refs.length > 0, `condition on ${key} references properties`);
      for (const ref of refs) {
        assert.ok(ref in props, `condition ref ${ref} exists`);
        assert.ok(['bool', 'slider', 'combo', 'color', 'textinput'].includes(props[ref].type), `condition ref ${ref} is an input property`);
      }
    }
  }
  assert.equal(openGroups, 0, 'groups are all closed');
  assert.equal(minOrder, 100, 'properties start at 100');
  const sorted = [...seenOrder].sort((a, b) => a - b);
  assert.equal(sorted[sorted.length - 1] - sorted[0] + 1, sorted.length, 'orders are contiguous');
});

test('localization covers every language token in both English and Simplified Chinese', () => {
  const loc = project.general.localization;
  assert.ok(loc['en-us']);
  assert.ok(loc['zh-chs']);
  const props = project.general.properties as Record<string, any>;
  const tokens = new Set<string>();
  for (const def of Object.values(props)) {
    if (def.text) tokens.add(def.text);
    for (const opt of def.options ?? []) tokens.add(opt.label);
  }
  for (const token of tokens) {
    assert.ok(loc['en-us'][token], `en-us has ${token}`);
    assert.ok(loc['zh-chs'][token], `zh-chs has ${token}`);
  }
  for (const lang of Object.keys(loc)) {
    for (const key of Object.keys(loc[lang])) assert.match(key, /^user_/, `${lang} only uses user_ tokens`);
  }
  // Groups and option labels are localized in both languages (not identical everywhere).
  const changed = Array.from(tokens).filter((t) => loc['en-us'][t] !== loc['zh-chs'][t]);
  assert.ok(changed.length > tokens.size * 0.8, 'most labels are translated');
});

test('defaults helper matches project.json defaults', () => {
  const defaults = getPropertyDefaults();
  assert.equal(defaults.theme, 'silver');
  assert.equal(defaults.layout_theme, 'orbital');
  assert.equal(defaults.slot_count, 24);
  assert.equal(defaults.filament_density, 1);
  assert.equal(defaults.fps, undefined);
  assert.equal(defaults.companion_port, '17890');
  for (const [key, value] of Object.entries(defaults)) {
    assert.equal(project.general.properties[key].value, value, `default ${key}`);
  }
});

test('hud-config JSON Schema compiles and accepts default + every Studio preset', () => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const configs = [createDefaultConfig(), ...FULL_PRESETS.map((p) => p.build())];
  for (const cfg of configs) {
    const ok = validate(JSON.parse(configToJson(cfg)));
    assert.equal(ok, true, `schema should accept "${cfg.meta.name}": ${JSON.stringify(validate.errors)}`);
  }
  const bad = JSON.parse(configToJson(createDefaultConfig()));
  bad.appearance.ring.slotCount = 65;
  assert.equal(validate(bad), false);
  bad.appearance.ring.slotCount = 24;
  bad.appearance.architecture = 'floating-cards';
  assert.equal(validate(bad), false, 'unknown architecture is rejected by the schema');
  bad.appearance.architecture = 'orbital';
  bad.triggers[0].then.pulse = 2;
  assert.equal(validate(bad), false);
  bad.triggers[0].then.pulse = 0.5;
  bad.slots[0].sourceType = 'metric';
  delete bad.slots[0].metric;
  assert.equal(validate(bad), false);
});

test('project color properties round-trip through the documented 0..1 format', () => {
  const props = project.general.properties as Record<string, any>;
  for (const key of ['primary_color', 'accent_color', 'alert_color']) {
    const parts = String(props[key].value).split(' ').map(Number);
    assert.equal(parts.length, 3);
    assert.ok(parts.every((n) => n >= 0 && n <= 1));
  }
});

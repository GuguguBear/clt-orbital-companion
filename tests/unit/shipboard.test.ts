import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PALETTES, THEME_IDS, createDefaultConfig } from '../../src/shared/defaults';
import { validateConfig } from '../../src/shared/config';
import {
  AI_CONSOLE_SKIN_KEY,
  APP_THEME_CHOICES,
  SHIPBOARD_PALETTES,
  SHIPBOARD_THEMES,
  SHIP_THEME_IDS,
  SKIN_IDS,
  STUDIO_SKIN_KEY,
  shipboardCssVars,
  studioShipboardStyle,
} from '../../src/shared/shipboard';
import { WE_PROPERTY_SPECS, buildProjectJson, getPropertyDefaults } from '../../src/shared/weProperties';
import { mapWeProperties, normalizeRawProperties } from '../../src/platform/mapProperties';
import { configToWeSuggestions } from '../../src/shared/weSuggest';

const root = process.cwd();
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('shipboard theme family exposes three original ship series with independent palettes', () => {
  assert.deepEqual(SKIN_IDS, ['orbital', 'shipboard']);
  assert.deepEqual(SHIP_THEME_IDS, ['oxide', 'harbour', 'drift']);
  for (const id of SHIP_THEME_IDS) {
    const spec = SHIPBOARD_THEMES[id];
    assert.equal(spec.id, id);
    assert.ok(spec.code && spec.zh && spec.en && spec.noteZh && spec.noteEn);
    assert.deepEqual(PALETTES[id], spec.palette);
    assert.deepEqual(SHIPBOARD_PALETTES[id], spec.palette);
    assert.ok(THEME_IDS.includes(id));
    for (const [key, value] of Object.entries(spec.tokens)) {
      assert.match(value, /^#[0-9a-f]{6}$/, `${id}.${key} is a hex colour`);
    }
  }
  assert.equal(new Set(SHIP_THEME_IDS.map((id) => SHIPBOARD_THEMES[id].tokens.identity)).size, 3);
  assert.deepEqual(APP_THEME_CHOICES.map((choice) => choice.id), ['orbital', ...SHIP_THEME_IDS]);
  assert.equal(STUDIO_SKIN_KEY, 'cltOrbitalStudio.v1.skin');
  assert.equal(AI_CONSOLE_SKIN_KEY, 'clt.ai.skin');
});

test('shipboard semantic tokens keep WCAG text/status contrast on every ship series', () => {
  for (const id of SHIP_THEME_IDS) {
    const t = SHIPBOARD_THEMES[id].tokens;
    assert.ok(contrast(t.ink, t.bg) >= 12, `${id}: ink on background`);
    assert.ok(contrast(t.ink, t.panel) >= 12, `${id}: ink on panel`);
    assert.ok(contrast(t.muted, t.panel) >= 6, `${id}: muted ink on panel`);
    assert.ok(contrast(t.instrument, t.panel) >= 6, `${id}: instrument on panel`);
    assert.ok(contrast(t.identityBright, t.panel) >= 4.5, `${id}: identity on panel`);
    assert.ok(contrast(t.ok, t.panel) >= 4.5, `${id}: OK on panel`);
    assert.ok(contrast(t.warn, t.panel) >= 4.5, `${id}: caution on panel`);
    assert.ok(contrast(t.critical, t.panel) >= 4.5, `${id}: critical on panel`);
  }
  // Identity colours are not status colours: the three series must differ in
  // identity but keep the same green/amber/red semantic values.
  const statuses = SHIP_THEME_IDS.map((id) => {
    const t = SHIPBOARD_THEMES[id].tokens;
    return [t.ok, t.warn, t.critical].join('|');
  });
  assert.equal(new Set(statuses).size, 3, 'each series carries its own calibrated status set');
  for (const id of SHIP_THEME_IDS) {
    const t = SHIPBOARD_THEMES[id].tokens;
    assert.notEqual(t.identityBright, t.critical, `${id}: identity must not equal critical`);
  }
});

test('appearance skin and ship palettes validate, default safely and round-trip through WE properties', () => {
  assert.equal(createDefaultConfig().appearance.skin, 'orbital');
  assert.equal(createDefaultConfig().appearance.theme, 'silver');
  assert.equal(getPropertyDefaults().skin, 'orbital');
  for (const id of SHIP_THEME_IDS) {
    const cfg = validateConfig({ version: 1, appearance: { skin: 'shipboard', theme: id } });
    assert.equal(cfg.ok, true, `${id} validates`);
    if (!cfg.ok) continue;
    assert.equal(cfg.value.appearance.skin, 'shipboard');
    assert.equal(cfg.value.appearance.theme, id);
    assert.deepEqual(cfg.value.appearance.colors, SHIPBOARD_PALETTES[id]);
    assert.equal(configToWeSuggestions(cfg.value).skin, 'shipboard');
    assert.equal(configToWeSuggestions(cfg.value).theme, id);
  }
  const legacy = validateConfig({ version: 1, appearance: { theme: 'frost' } });
  assert.equal(legacy.ok, true);
  if (legacy.ok) assert.equal(legacy.value.appearance.skin, 'orbital', 'older configs without skin keep ORBITAL');
  const bad = validateConfig({ version: 1, appearance: { skin: 'neon' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.ok === false && bad.errors.some((e) => e.includes('appearance.skin')));

  const raw = normalizeRawProperties({ skin: 'shipboard', theme: 'harbour' });
  const mapped = mapWeProperties(raw, 'zh').config;
  assert.equal(mapped.appearance.skin, 'shipboard');
  assert.equal(mapped.appearance.theme, 'harbour');
  assert.equal(mapped.appearance.colors.accent, SHIPBOARD_PALETTES.harbour.accent);
  const again = mapWeProperties(normalizeRawProperties(configToWeSuggestions(mapped)), 'zh').config.appearance;
  assert.equal(again.skin, 'shipboard');
  assert.equal(again.theme, 'harbour');
});

test('WE project exposes the skin selector and three ship palettes with localized labels', () => {
  const spec = WE_PROPERTY_SPECS.find((s) => s.key === 'skin');
  assert.ok(spec);
  assert.equal(spec?.type, 'combo');
  assert.deepEqual(spec?.options?.map((o) => o.value), ['orbital', 'shipboard']);
  const theme = WE_PROPERTY_SPECS.find((s) => s.key === 'theme');
  assert.deepEqual(theme?.options?.map((o) => o.value), ['silver', 'frost', 'gold', 'ember', 'violet', 'oxide', 'harbour', 'drift', 'custom']);
  const project = buildProjectJson() as Record<string, any>;
  const loc = project.general.localization;
  for (const code of ['en-us', 'zh-chs', 'ru-ru', 'ja-jp', 'zh-cht']) {
    assert.match(loc[code].user_skin, /skin|皮肤|оформ|スキン|外觀/i);
    assert.match(loc[code].user_theme_opt_5, /OXIDE/);
    assert.match(loc[code].user_theme_opt_6, /HARBOUR/);
    assert.match(loc[code].user_theme_opt_7, /DRIFT/);
    assert.ok(loc[code].user_theme_opt_8 && !/OXIDE|HARBOUR|DRIFT/.test(loc[code].user_theme_opt_8));
  }
  const vars = shipboardCssVars('oxide', PALETTES.oxide);
  assert.equal(vars['--clt-accent'], SHIPBOARD_THEMES.oxide.tokens.instrument);
  assert.equal(vars['--clt-sb-identity'], SHIPBOARD_THEMES.oxide.tokens.identity);
  assert.equal(vars['--clt-sb-bg-rgb'], '5, 9, 15');
  const studio = studioShipboardStyle('harbour');
  assert.equal(studio['--st-accent'], SHIPBOARD_THEMES.harbour.tokens.instrument);
  assert.equal(studio['--st-sb-identity'], SHIPBOARD_THEMES.harbour.tokens.identity);
  assert.deepEqual(studioShipboardStyle('orbital'), {});
});

test('Shipboard CSS is scoped to the new skin and the AI console mirrors the shared tokens', () => {
  const hud = read('src/styles/shipboard.css');
  const studio = read('src/studio/shipboard.css');
  const adminCss = read('ai/admin.css');
  const adminHtml = read('ai/admin.html');
  const adminJs = read('ai/admin.js');
  assert.match(hud, /\.clt-root\[data-skin="shipboard"\]/);
  assert.match(studio, /\.st-root\[data-skin="shipboard"\]/);
  assert.match(adminCss, /html\[data-skin="shipboard"\]/);
  assert.ok(!/font-size:\s*(?:[0-9]|1[01])px/.test(hud + studio), 'shipboard CSS introduces no sub-12px font sizes');
  assert.match(adminHtml, /id="aiThemeSelect"/);
  assert.match(adminJs, /function applyConsoleTheme/);
  assert.match(adminJs, /clt\.ai\.skin/);
  for (const id of SHIP_THEME_IDS) {
    const t = SHIPBOARD_THEMES[id].tokens;
    assert.match(adminJs, new RegExp(`'${id}'`), `AI console knows ${id}`);
    const blockStart = adminCss.indexOf(`html[data-skin="shipboard"][data-variant="${id}"]`);
    assert.ok(blockStart >= 0, `AI CSS has the ${id} block`);
    const blockEnd = adminCss.indexOf('}', blockStart);
    const block = adminCss.slice(blockStart, blockEnd);
    assert.ok(block.includes(`--bg: ${t.bg}`), `${id} bg mirrored`);
    assert.ok(block.includes(`--ship-panel: ${t.panel}`), `${id} panel mirrored`);
    assert.ok(block.includes(`--ship-identity: ${t.identity}`), `${id} identity mirrored`);
    assert.ok(block.includes(`--ship-instrument: ${t.instrument}`), `${id} instrument mirrored`);
    assert.ok(block.includes(`--ship-ok: ${t.ok}`), `${id} ok mirrored`);
    assert.ok(block.includes(`--ship-warn: ${t.warn}`), `${id} warn mirrored`);
    assert.ok(block.includes(`--ship-critical: ${t.critical}`), `${id} critical mirrored`);
  }
});

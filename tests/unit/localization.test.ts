import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ARCHITECTURES } from '../../src/shared/architecture';
import { STR, SLOT_LABEL_EN, createT, localizeSlotText, languageFromWe } from '../../src/shared/i18n';
import {
  LANGUAGE_META,
  LOCALE_SOURCE,
  SUPPORTED_LANGUAGES,
  TRANSLATED_LOCALES,
  WE_LOCALE_CODES,
  WE_LOCALE_VARIANTS,
  getTranslatedPack,
  languageToBcp47,
  type LocalePack,
} from '../../src/shared/locales';
import { BUCKET_DEFS, METRIC_DEFS } from '../../src/shared/metrics';
import { SUPPORT_LINKS } from '../../src/shared/support';
import { APP_VERSION } from '../../src/shared/version';
import { hudDisplayFontStack, hudMonoFontStack } from '../../src/shared/fonts';
import {
  WE_PROPERTY_SPECS,
  buildLocalization,
  buildProjectJson,
} from '../../src/shared/weProperties';
import { EVENT_TEMPLATES, Simulator } from '../../src/runtime/simulator';

const root = process.cwd();

function leaves(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => leaves(item, `${prefix}[${index}]`));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      leaves(item, prefix ? `${prefix}.${key}` : key),
    );
  }
  throw new Error(`Unsupported locale value at ${prefix}`);
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{[A-Za-z0-9_]+\}/g)].map((match) => match[0]).sort();
}

test('twelve Steam languages are exposed with WE/navigator mapping and safe English fallback', () => {
  assert.deepEqual(SUPPORTED_LANGUAGES, ['en', 'zh', 'ru', 'es', 'pt', 'de', 'ja', 'fr', 'pl', 'ko', 'tr', 'zh-tw']);
  assert.equal(new Set(SUPPORTED_LANGUAGES).size, 12);
  assert.equal(LANGUAGE_META.length, 12);
  assert.deepEqual(LANGUAGE_META.map((meta) => meta.id), [...SUPPORTED_LANGUAGES]);
  assert.equal(WE_LOCALE_CODES.length, 14);
  assert.deepEqual(
    WE_LOCALE_CODES,
    ['en-us', 'zh-chs', 'ru-ru', 'es-es', 'es-419', 'pt-br', 'pt-pt', 'de-de', 'ja-jp', 'fr-fr', 'pl-pl', 'ko-kr', 'tr-tr', 'zh-cht'],
  );

  for (const variant of WE_LOCALE_VARIANTS) {
    assert.equal(languageFromWe(variant.code), variant.lang, `WE code ${variant.code}`);
    assert.equal(languageFromWe(variant.code.toUpperCase()), variant.lang, `case-insensitive ${variant.code}`);
  }
  assert.equal(languageFromWe('zh_CN'), 'zh');
  assert.equal(languageFromWe('zh-Hans'), 'zh');
  assert.equal(languageFromWe('zh-TW'), 'zh-tw');
  assert.equal(languageFromWe('zh-HK'), 'zh-tw');
  assert.equal(languageFromWe('zh-Hant'), 'zh-tw');
  assert.equal(languageFromWe('es-MX'), 'es');
  assert.equal(languageFromWe('pt-PT'), 'pt');
  assert.equal(languageFromWe('en-GB'), 'en');
  assert.equal(languageFromWe('ar-sa'), 'en', 'unsupported WE languages fall back to English');
  assert.equal(languageFromWe('th-th'), 'en');
  assert.equal(languageFromWe(''), 'en');
  assert.equal(languageFromWe(null), 'en');
  assert.equal(languageToBcp47('zh-tw'), 'zh-TW');
  assert.equal(languageToBcp47('ja'), 'ja-JP');
  assert.equal(languageToBcp47('ru'), 'ru-RU');
  assert.match(hudDisplayFontStack('ja', 'Orbitron'), /"Yu Gothic UI"/);
  assert.match(hudMonoFontStack('ja', 'JetBrains Mono'), /"Yu Gothic UI"/);
  assert.match(hudDisplayFontStack('zh', 'Rajdhani'), /"Microsoft YaHei UI"/);
  assert.match(hudDisplayFontStack('zh-tw', 'Rajdhani'), /"Microsoft JhengHei UI"/);
  assert.match(hudDisplayFontStack('ko', 'Orbitron'), /"Malgun Gothic"/);
  assert.match(hudDisplayFontStack('ru', 'Rajdhani'), /"Segoe UI"/);
  assert.match(hudMonoFontStack('pl', 'Share Tech Mono'), /"Segoe UI"/);
});

test('every translated locale covers the complete English catalog, arrays and placeholders', () => {
  const source = LOCALE_SOURCE;
  assert.deepEqual(Object.keys(TRANSLATED_LOCALES).sort(), ['de', 'es', 'fr', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'zh-tw']);

  const sourceLeaves = leaves(source).sort(([a], [b]) => a.localeCompare(b));
  for (const [lang, pack] of Object.entries(TRANSLATED_LOCALES) as Array<[string, LocalePack]>) {
    const packLeaves = leaves(pack).sort(([a], [b]) => a.localeCompare(b));
    assert.deepEqual(packLeaves.map(([path]) => path), sourceLeaves.map(([path]) => path), `${lang} has every key and array slot`);
    const byPath = new Map(packLeaves);
    let translated = 0;
    let comparable = 0;
    for (const [path, sourceText] of sourceLeaves) {
      const text = byPath.get(path);
      assert.equal(typeof text, 'string', `${lang}:${path} is a string`);
      assert.ok((text ?? '').trim().length > 0, `${lang}:${path} is non-empty`);
      assert.deepEqual(placeholders(text ?? ''), placeholders(sourceText), `${lang}:${path} placeholders match English`);
      if (path !== 'ui.brand') {
        comparable += 1;
        if (text !== sourceText) translated += 1;
      }
    }
    assert.ok(
      translated / comparable > 0.55,
      `${lang} is actually translated (${translated}/${comparable} values differ from English)`,
    );
    for (const link of SUPPORT_LINKS) {
      assert.equal(pack.we.user_support_note.split(link.url).length - 1, 1, `${lang} has ${link.url} exactly once`);
    }
  }

  // The catalog file is what translators edit; fail if runtime strings drift from it.
  assert.deepEqual(
    source.ui,
    Object.fromEntries(Object.entries(STR).map(([key, entry]) => [key, entry.en])),
    'UI source catalog matches runtime English strings',
  );
  assert.deepEqual(
    source.metrics,
    Object.fromEntries(METRIC_DEFS.map((def) => [def.key, { label: def.label.en, hint: def.hint.en }])),
  );
  assert.deepEqual(source.buckets, Object.fromEntries(BUCKET_DEFS.map((def) => [def.key, def.label.en])));
  assert.deepEqual(source.slots, SLOT_LABEL_EN);
  assert.deepEqual(
    source.architectures,
    Object.fromEntries(ARCHITECTURES.map((arch) => [arch.id, arch.en])),
  );
  assert.deepEqual(source.sim, Object.fromEntries(
    Object.entries(EVENT_TEMPLATES).flatMap(([bucket, templates]) =>
      templates.map((tpl, index) => [`${bucket}.${index}`, [tpl.app.en, tpl.title.en, tpl.body.en]]),
    ),
  ));
});

test('runtime helpers use the selected locale, localize data labels and simulated events, and replace placeholders', () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const t = createT(lang);
    const pack = getTranslatedPack(lang);
    assert.ok(t('link_linked'));
    const warning = t('warn_invalid_slots_json', { error: 'boom' });
    assert.match(warning, /boom/);
    assert.doesNotMatch(warning, /\{[a-z]+\}/);
    if (pack) {
      assert.equal(t('link_linked'), pack.ui.link_linked, `${lang} UI helper`);
      assert.equal(t('ai_phase_answering'), pack.ui.ai_phase_answering, `${lang} AI helper`);
      assert.equal(t('slot_event_count', { count: 3, seconds: 5 }), pack.ui.slot_event_count.replace('{count}', '3').replace('{seconds}', '5'));
      for (const metric of METRIC_DEFS) {
        assert.equal(metric.label[lang], pack.metrics[metric.key].label, `${lang} metric label ${metric.key}`);
        assert.equal(metric.hint[lang], pack.metrics[metric.key].hint, `${lang} metric hint ${metric.key}`);
      }
      for (const bucket of BUCKET_DEFS) {
        assert.equal(bucket.label[lang], pack.buckets[bucket.key], `${lang} bucket ${bucket.key}`);
      }
      const slotKey = Object.keys(SLOT_LABEL_EN)[0];
      const [label, short] = slotKey.split('|');
      assert.deepEqual(
        localizeSlotText({ label, short }, lang),
        { label: pack.slots[slotKey][0], short: pack.slots[slotKey][1] },
        `${lang} slot labels`,
      );
    }

    const events = new Simulator(lang).start(10_000, true);
    const build = events.find((event) => event.bucket === 'build');
    assert.ok(build, `${lang} simulator build event`);
    const base = EVENT_TEMPLATES.build[0];
    const expected = pack
      ? pack.sim['build.0']
      : lang === 'zh'
        ? [base.app.zh, base.title.zh, base.body.zh]
        : [base.app.en, base.title.en, base.body.en];
    assert.equal(build?.app, expected[0], `${lang} simulated app`);
    assert.equal(build?.title, expected[1], `${lang} simulated title`);
    assert.equal(build?.body, expected[2].replaceAll('{version}', APP_VERSION), `${lang} simulated build body uses APP_VERSION`);
    assert.ok(build?.body.includes(`v${APP_VERSION}`));
    assert.equal(build?.body.includes('{version}'), false);
  }
});

test('WE localization covers all supported languages, keeps support links, and exposes localized labels', () => {
  const loc = buildLocalization();
  assert.deepEqual(Object.keys(loc), [...WE_LOCALE_CODES]);
  const project = buildProjectJson() as Record<string, any>;
  const props = project.general.properties as Record<string, any>;
  const labelTokens = new Set<string>();
  for (const spec of WE_PROPERTY_SPECS) {
    if (spec.label) labelTokens.add(`user_${spec.key}`);
    spec.options?.forEach((_, index) => labelTokens.add(`user_${spec.key}_opt_${index}`));
  }
  assert.equal(labelTokens.size, 113);
  for (const code of WE_LOCALE_CODES) {
    assert.deepEqual(Object.keys(loc[code]).sort(), [...labelTokens].sort(), `${code} has every WE label token`);
    for (const token of labelTokens) assert.ok(loc[code][token].trim(), `${code} ${token} is non-empty`);
    const note = loc[code].user_support_note;
    for (const link of SUPPORT_LINKS) {
      assert.equal(note.split(link.url).length - 1, 1, `${code} support note has ${link.url} exactly once`);
      assert.ok(note.includes(`[${link.label}](${link.url})`), `${code} uses clickable Markdown for ${link.label}`);
    }
    assert.match(note, /\*\*/, `${code} keeps Markdown emphasis`);
    assert.equal(note.includes('{'), false);
  }
  assert.equal(Object.keys(props).length, 79, 'general.properties includes the SKINBOARD skin and support description');
  assert.equal(WE_PROPERTY_SPECS.length, 79);
  assert.equal(WE_PROPERTY_SPECS.filter((spec) => ['bool', 'color', 'slider', 'combo', 'textinput'].includes(spec.type)).length, 59, 'editable input count includes the new skin selector');
  assert.equal(WE_PROPERTY_SPECS.filter((spec) => spec.type === 'text').length, 6);
  assert.equal(props.support_note.type, 'text');
  assert.equal(props.support_note.alerttype, 'info');
  assert.equal(props.support_note.value, '');
  assert.equal(props.support_note.text, 'user_support_note');
  for (const link of SUPPORT_LINKS) {
    assert.ok(String(project.description).includes(link.url), `project description mentions ${link.url}`);
  }
  assert.ok(loc['en-us'].user_support_note.startsWith('**Support CLT // ORBITAL**'));
  assert.ok(loc['zh-chs'].user_support_note.startsWith('**支持 CLT // ORBITAL**'));
  for (const [code, block] of Object.entries(loc)) {
    if (code !== 'en-us') assert.notEqual(block.user_support_note, loc['en-us'].user_support_note, `${code} has a translated support note`);
  }
  for (const code of ['es-419', 'pt-pt']) {
    const base = code.startsWith('es') ? 'es-es' : 'pt-br';
    assert.deepEqual(loc[code], loc[base], `${code} reuses its language translation`);
  }

  // Non-WE surfaces: anchors are real links, and README lists both public URLs.
  const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
  const admin = readFileSync(resolve(root, 'ai/admin.html'), 'utf8');
  const studioData = readFileSync(resolve(root, 'src/studio/tabs/DataTab.tsx'), 'utf8');
  for (const link of SUPPORT_LINKS) {
    assert.ok(readme.includes(link.url), `README includes ${link.url}`);
    assert.ok(admin.includes(`href="${link.url}" target="_blank" rel="noopener noreferrer"`), `AI console exposes ${link.url} safely`);
  }
  assert.match(studioData, /SUPPORT_LINKS/);
  assert.match(studioData, /target="_blank"/);
  assert.match(studioData, /rel="noopener noreferrer"/);
  for (const link of SUPPORT_LINKS) {
    assert.equal(admin.split(link.url).length - 1, 2, `AI gate and sidebar both expose ${link.url}`);
  }
});

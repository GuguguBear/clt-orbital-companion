/**
 * Export the English translation source catalog used by the locale packages.
 * Run after changing user-facing strings, then update the translated JSON files
 * and run the localization unit tests.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ARCHITECTURES } from '../src/shared/architecture';
import { SLOT_LABEL_EN, STR } from '../src/shared/i18n';
import { BUCKET_DEFS, METRIC_DEFS } from '../src/shared/metrics';
import { WE_PROPERTY_SPECS, buildLocalization } from '../src/shared/weProperties';
import { EVENT_TEMPLATES } from '../src/runtime/simulator';

const ui = Object.fromEntries(Object.entries(STR).map(([key, entry]) => [key, entry.en]));
const metrics = Object.fromEntries(
  METRIC_DEFS.map((def) => [def.key, { label: def.label.en, hint: def.hint.en }]),
);
const buckets = Object.fromEntries(BUCKET_DEFS.map((def) => [def.key, def.label.en]));
const architectures = Object.fromEntries(ARCHITECTURES.map((a) => [a.id, a.en]));
const we = buildLocalization()['en-us'];
const sim = Object.fromEntries(
  Object.entries(EVENT_TEMPLATES).flatMap(([bucket, templates]) =>
    templates.map((tpl, index) => [`${bucket}.${index}`, [tpl.app.en, tpl.title.en, tpl.body.en]]),
  ),
);

// Guard against adding a WE spec without a translation token.
const tokens = new Set<string>();
for (const spec of WE_PROPERTY_SPECS) {
  if (spec.label) tokens.add(`user_${spec.key}`);
  spec.options?.forEach((_, index) => tokens.add(`user_${spec.key}_opt_${index}`));
}
for (const token of tokens) {
  if (!(token in we)) throw new Error(`Missing English WE token: ${token}`);
}

const out = { ui, metrics, buckets, slots: SLOT_LABEL_EN, architectures, we, sim };
const target = resolve(process.cwd(), 'src/locales/source.en.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
console.log(
  `[clt] locale source written: ${Object.keys(ui).length} UI keys, ${Object.keys(metrics).length} metrics, ` +
    `${Object.keys(we).length} WE tokens, ${Object.keys(sim).length} simulation templates`,
);

#!/usr/bin/env node
/**
 * Merge CLT // ORBITAL's user properties + localization into a project.json that
 * Wallpaper Engine generated when you imported index.html via "Create Wallpaper".
 *
 * Why: WE owns project.json (it adds schemecolor, preview/version/workshop fields).
 * The official workflow expects properties to be added to that file, not replaced.
 *
 * Usage (close the Wallpaper Engine editor first!):
 *   node scripts/merge-we-project.mjs "C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\projects\myprojects\CLT Orbital\project.json"
 *
 * - Creates a timestamped backup next to the target file.
 * - Preserves every key WE wrote (file, title, preview, version, workshopid, schemecolor, flip, …).
 * - Adds/updates only `general.properties`, `general.localization`, `general.supportsaudioprocessing`.
 * - Fills title/description/tags/rating defaults only when those fields are absent or empty.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { force: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false } },
});
if (values.help || positionals.length !== 1) {
  console.log('Usage: node scripts/merge-we-project.mjs "<path to Wallpaper Engine project.json>" [--force]');
  process.exit(values.help ? 0 : 2);
}
const targetPath = resolve(positionals[0]);
const oursPath = resolve(root, 'project.json');
if (!existsSync(targetPath)) {
  console.error(`Target project.json not found: ${targetPath}`);
  process.exit(1);
}
let theirs;
let ours;
try {
  theirs = JSON.parse(readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, ''));
  ours = JSON.parse(readFileSync(oursPath, 'utf8').replace(/^\uFEFF/, ''));
} catch (err) {
  console.error(`Cannot parse project.json: ${err.message}`);
  process.exit(1);
}
if (typeof theirs !== 'object' || theirs === null || Array.isArray(theirs)) {
  console.error('Target project.json is not an object.');
  process.exit(1);
}
if (theirs.file && !String(theirs.file).endsWith('.html')) {
  console.error(`Target project is not a web wallpaper (file = ${JSON.stringify(theirs.file)}). This helper only merges web wallpapers.`);
  process.exit(1);
}
if (theirs.type && theirs.type !== 'web' && !values.force) {
  console.error(`Target type is ${JSON.stringify(theirs.type)}, expected "web". Use --force only if you are sure.`);
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = `${targetPath}.bak-${stamp}`;
copyFileSync(targetPath, backup);

theirs.general = theirs.general && typeof theirs.general === 'object' ? theirs.general : {};
// Preserve WE-owned entries in general.properties (notably schemecolor, flip/color/audio props).
theirs.general.properties = { ...(theirs.general.properties ?? {}), ...(ours.general.properties ?? {}) };
theirs.general.localization = { ...(theirs.general.localization ?? {}), ...(ours.general.localization ?? {}) };
theirs.general.supportsaudioprocessing = true;
if (!theirs.title) theirs.title = ours.title;
if (!theirs.description) theirs.description = ours.description;
if (!Array.isArray(theirs.tags) || theirs.tags.length === 0) theirs.tags = ours.tags;
if (!theirs.contentrating) theirs.contentrating = ours.contentrating;
if (!theirs.ratingsex) theirs.ratingsex = ours.ratingsex;
if (!theirs.ratingviolence) theirs.ratingviolence = ours.ratingviolence;

writeFileSync(targetPath, JSON.stringify(theirs, null, 2) + '\n', 'utf8');
console.log(`[clt] Merged properties + localization into:\n      ${targetPath}`);
console.log(`      Backup: ${backup}`);
console.log(`      Properties: ${Object.keys(ours.general.properties).length} · Languages: ${Object.keys(ours.general.localization).join(', ')}`);
console.log('      Reopen the project in Wallpaper Engine (File > Quit was required while editing).');

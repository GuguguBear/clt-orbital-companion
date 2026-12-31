import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pkg from '../../package.json';
import lock from '../../package-lock.json';
import { APP_VERSION, APP_VERSION_LABEL } from '../../src/shared/version';

test('the user-visible version is single-sourced from package.json and wired into HUD, Studio, Companion and AI surfaces', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package.json uses semantic versioning');
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(APP_VERSION_LABEL, `v${pkg.version}`);
  const lockPackages = (lock as { packages?: Record<string, { version?: string }> }).packages;
  assert.equal(lock.version, pkg.version, 'package-lock root version matches package.json');
  assert.equal(lockPackages?.['']?.version, pkg.version, 'package-lock workspace entry matches package.json');

  const topbar = readFileSync(new URL('../../src/runtime/components/TopBar.tsx', import.meta.url), 'utf8');
  const footer = readFileSync(new URL('../../src/runtime/components/Footer.tsx', import.meta.url), 'utf8');
  const simulator = readFileSync(new URL('../../src/runtime/simulator.ts', import.meta.url), 'utf8');
  const studio = readFileSync(new URL('../../src/studio/App.tsx', import.meta.url), 'utf8');
  assert.match(topbar, /APP_VERSION/);
  assert.match(footer, /APP_VERSION/);
  assert.match(simulator, /APP_VERSION/);
  assert.match(studio, /APP_VERSION/);
  assert.ok(!/V1\.0\.0|v1\.0\.0/.test(topbar + footer + simulator + studio), 'no hard-coded product version remains in user-visible runtime sources');

  const aiHtml = readFileSync(new URL('../../ai/admin.html', import.meta.url), 'utf8');
  assert.match(aiHtml, /__CLT_VERSION__/, 'the AI console receives the version from the bridge at serve time');
  const companion = readFileSync(new URL('../../companion/server.mjs', import.meta.url), 'utf8');
  assert.match(companion, /package\.json/, 'the companion reads the shared package version');
  assert.ok(!/const VERSION = '1\.0\.0'/.test(companion));
});

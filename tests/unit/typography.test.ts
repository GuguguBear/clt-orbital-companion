import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();

test('every stylesheet font-size has a 12px floor or is a fixed size >= 12px', () => {
  let checked = 0;
  for (const file of ['src/styles/runtime.css', 'src/styles/shipboard.css', 'src/studio/studio.css', 'src/studio/shipboard.css']) {
    const css = readFileSync(resolve(root, file), 'utf8');
    for (const match of css.matchAll(/font-size:\s*([^;}{]+?);/g)) {
      const value = match[1].trim();
      checked += 1;
      const fixed = /^(\d+(?:\.\d+)?)px$/.exec(value);
      if (fixed) {
        assert.ok(Number(fixed[1]) >= 12, `${file}: fixed font-size ${value} must be >= 12px`);
        continue;
      }
      assert.match(
        value,
        /^max\(12px,/,
        `${file}: font-size "${value}" must be wrapped as max(12px, …) so it can never render below the floor`,
      );
    }
  }
  assert.ok(checked > 200, `expected the two stylesheets to contain >200 font-size declarations, checked ${checked}`);
});

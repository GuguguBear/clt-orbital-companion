import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('README and docs local Markdown links and screenshot targets exist', () => {
  const markdownFiles = [
    join(root, 'README.md'),
    ...readdirSync(join(root, 'docs'))
      .filter((name) => name.endsWith('.md'))
      .sort()
      .map((name) => join(root, 'docs', name)),
  ];
  const missing: string[] = [];
  let checked = 0;
  for (const file of markdownFiles) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
      let raw = match[1].trim();
      if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1);
      const target = raw.split(/\s+/)[0];
      if (!target || /^(?:https?:|mailto:|#)/i.test(target)) continue;
      const pathPart = decodeURIComponent(target.split('#')[0].split('?')[0]);
      if (!pathPart) continue;
      checked += 1;
      if (!existsSync(resolve(dirname(file), pathPart))) {
        missing.push(`${file} -> ${target}`);
      }
    }
  }
  assert.deepEqual(missing, [], 'no local README/docs link or screenshot reference may be broken');
  assert.ok(checked >= 130, `expected the release docs to contain local links, only checked ${checked}`);
});

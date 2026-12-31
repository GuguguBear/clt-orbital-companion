import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

function runNode(args) {
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

/* 1 — single source of truth → project.json + JSON Schema */
runNode(['--import', 'tsx', 'scripts/generate-project.ts']);
runNode(['--import', 'tsx', 'scripts/generate-schema.ts']);

/* 2 — runtime bundle → wallpaper/ */
console.log('\n[clt] building Wallpaper Engine runtime…');
await build({ configFile: resolve(root, 'vite.wallpaper.config.ts'), mode: 'production' });
writeFileSync(resolve(root, 'wallpaper/index.html'), readFileSync(resolve(root, 'static/wallpaper.html'), 'utf8'));
cpSync(resolve(root, 'project.json'), resolve(root, 'wallpaper/project.json'));

/* 3 — Preset Studio (separate authoring bundle, never shipped inside wallpaper/) */
if (existsSync(resolve(root, 'src/studio/main.tsx'))) {
  console.log('\n[clt] building Preset Studio…');
  await build({ configFile: resolve(root, 'vite.studio.config.ts'), mode: 'production' });
  writeFileSync(resolve(root, 'studio/index.html'), readFileSync(resolve(root, 'static/studio.html'), 'utf8'));
} else {
  console.log('[clt] studio source not present yet, skipping studio build');
}

/* 4 — sanity: no root-absolute URLs in the built HTML */
for (const file of ['wallpaper/index.html', 'studio/index.html']) {
  const abs = resolve(root, file);
  if (!existsSync(abs)) continue;
  const html = readFileSync(abs, 'utf8');
  if (/(?:src|href)="\/(?!\/)/.test(html)) {
    console.error(`[clt] ERROR: root-absolute reference found in ${file}`);
    process.exit(1);
  }
}
console.log('\n[clt] build complete → wallpaper/ (and studio/ when present)');

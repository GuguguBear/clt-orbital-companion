#!/usr/bin/env node
/**
 * Find the most recently imported web project inside Wallpaper Engine's
 * `projects/myprojects/` folder and merge our user properties into its project.json.
 *
 * Close the Wallpaper Engine editor first. Override the search directory with
 * CLT_WE_PROJECTS_DIR (useful for non-default Steam library locations/tests).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  process.env.CLT_WE_PROJECTS_DIR,
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\wallpaper_engine\\projects\\myprojects',
  'C:\\Program Files\\Steam\\steamapps\\common\\wallpaper_engine\\projects\\myprojects',
  'D:\\SteamLibrary\\steamapps\\common\\wallpaper_engine\\projects\\myprojects',
  'E:\\SteamLibrary\\steamapps\\common\\wallpaper_engine\\projects\\myprojects',
].filter(Boolean);
const dir = candidates.find((p) => existsSync(p));
if (!dir) {
  console.error('未找到 Wallpaper Engine 的 projects\\myprojects 目录。');
  console.error('请确认已安装 Wallpaper Engine，并且已用编辑器 Create Wallpaper 导入过 wallpaper\\index.html。');
  console.error('如安装在其它 Steam 库，可设置环境变量 CLT_WE_PROJECTS_DIR 指向 projects\\myprojects 后再运行。');
  process.exit(1);
}
let entries = [];
try {
  entries = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const file = join(dir, d.name, 'project.json');
      if (!existsSync(file)) return null;
      try {
        const json = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        return { file, mtime: statSync(file).mtimeMs, json };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
} catch (err) {
  console.error(`读取 ${dir} 失败：${err.message}`);
  process.exit(1);
}
if (!entries.length) {
  console.error(`在 ${dir} 中没有找到已导入的项目。`);
  console.error('请先在 Wallpaper Engine 编辑器点击 Create Wallpaper，选择本项目的 wallpaper\\index.html 并确认导入；然后 File > Quit 关闭编辑器，再运行本脚本。');
  process.exit(1);
}
const webEntries = entries.filter((e) => e.json && (e.json.type === 'web' || String(e.json.file || '').endsWith('.html')));
const pick = (webEntries.length ? webEntries : entries)[0];
console.log(`将合并到最近修改的项目：\n  ${pick.file}\n`);
console.log('请确认 Wallpaper Engine 编辑器已经完全关闭（File > Quit）。\n');
const res = spawnSync(process.execPath, [resolve(root, 'scripts/merge-we-project.mjs'), pick.file], { cwd: root, stdio: 'inherit' });
process.exit(res.status ?? 1);

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildProjectJson } from '../src/shared/weProperties';

const out = resolve(process.cwd(), 'project.json');
const json = JSON.stringify(buildProjectJson(), null, 2) + '\n';
writeFileSync(out, json, 'utf8');
console.log(`[clt] project.json written (${(json.length / 1024).toFixed(1)} KB, ${Object.keys(buildProjectJson().general as object).length} groups)`);

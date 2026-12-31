import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { validateConfig, type ValidationErr } from './config';
import type { HudConfig } from './types';

export function configToJson(config: HudConfig): string {
  const out = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
  delete out.$schema;
  return JSON.stringify(out, null, 2) + '\n';
}

export function configToYaml(config: HudConfig): string {
  const out = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
  delete out.$schema;
  return stringifyYaml(out, { lineWidth: 110, indent: 2 });
}

export function parseConfigText(text: string): { ok: true; config: HudConfig; warnings: string[] } | ValidationErr {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { ok: false, errors: ['导入内容为空'] };
  let parsed: unknown;
  try {
    if (trimmed.startsWith('{')) parsed = JSON.parse(trimmed);
    else parsed = parseYaml(trimmed);
  } catch (err) {
    return { ok: false, errors: [`解析失败：${(err as Error).message}`] };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, errors: ['文件必须包含一个对象（HudConfig）'] };
  }
  const known = new Set(['$schema', 'version', 'meta', 'appearance', 'slots', 'privacy', 'triggers', 'quietHours', 'aggregator', 'companion']);
  if (!Object.keys(parsed).some((key) => known.has(key))) {
    return { ok: false, errors: ['文件不包含任何可识别的配置字段（需要 version / appearance / slots / …）'] };
  }
  const res = validateConfig(parsed);
  if (!res.ok) return res;
  return { ok: true, config: res.value, warnings: res.warnings };
}

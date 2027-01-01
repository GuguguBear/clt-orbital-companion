import { isHexColor } from './color';
import {
  cloneConfig,
  createDefaultConfig,
  defaultAppearance,
  FONT_DISPLAY_OPTIONS,
  FONT_MONO_OPTIONS,
  PALETTES,
  SLOT_PRESETS,
  SLOT_PRESET_IDS,
  THEME_IDS,
  type SlotPresetId,
} from './defaults';
import { isArchitectureId } from './architecture';
import { BUCKET_KEYS, METRIC_KEYS } from './metrics';
import { MAX_CORE_SOURCES, MAX_PROCESS_RANKS } from './liveSources';
import type {
  AppearanceConfig,
  BucketKey,
  EventCondition,
  HudConfig,
  MetricCondition,
  MetricKey,
  Palette,
  QuietHours,
  SlotBinding,
  ThemeId,
  Trigger,
} from './types';

export interface ValidationOk<T> {
  ok: true;
  value: T;
  warnings: string[];
}
export interface ValidationErr {
  ok: false;
  errors: string[];
}
export type ValidationResult<T> = ValidationOk<T> | ValidationErr;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isObject(base) || !isObject(override)) {
    return (override === undefined ? base : override) as T;
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = (base as Record<string, unknown>)[key];
    if (isObject(current) && isObject(value)) {
      out[key] = deepMerge(current, value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out as T;
}

function pushIf(errors: string[], cond: boolean, message: string): void {
  if (cond) errors.push(message);
}

function checkNumber(
  errors: string[],
  value: unknown,
  path: string,
  min: number,
  max: number,
  integer = false,
): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${path} 必须是数字`);
    return false;
  }
  if (value < min || value > max) {
    errors.push(`${path} 必须在 ${min}–${max} 之间`);
    return false;
  }
  if (integer && !Number.isInteger(value)) {
    errors.push(`${path} 必须是整数`);
    return false;
  }
  return true;
}

const isStringArray = (v: unknown, maxLen = 64, maxItem = 96): v is string[] =>
  Array.isArray(v) &&
  v.length <= maxLen &&
  v.every((x) => typeof x === 'string' && x.length <= maxItem);

const trimList = (list: string[]): string[] =>
  Array.from(new Set(list.map((s) => s.trim()).filter(Boolean))).slice(0, 48);

export function validateSlots(input: unknown): ValidationResult<SlotBinding[]> {
  const errors: string[] = [];
  if (!Array.isArray(input)) return { ok: false, errors: ['slots 必须是数组'] };
  if (input.length < 1 || input.length > 96) errors.push('slots 长度必须在 1–96 之间');
  const seen = new Set<string>();
  const out: SlotBinding[] = [];
  input.forEach((raw, i) => {
    const p = `slots[${i}]`;
    if (!isObject(raw)) {
      errors.push(`${p} 必须是对象`);
      return;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id)) errors.push(`${p}.id 只能包含字母、数字、连字符和下划线`);
    if (seen.has(id)) errors.push(`${p}.id 重复：${id}`);
    seen.add(id);
    const label = typeof raw.label === 'string' ? raw.label.trim() : '';
    if (!label || label.length > 24) errors.push(`${p}.label 长度应为 1–24`);
    const short = typeof raw.short === 'string' ? raw.short.trim() : '';
    if (!short || short.length > 8) errors.push(`${p}.short 长度应为 1–8`);
    const sourceType = raw.sourceType;
    const validSourceType = sourceType === 'metric' || sourceType === 'bucket' || sourceType === 'process'
      || sourceType === 'core' || sourceType === 'cpuRank';
    if (!validSourceType) {
      errors.push(`${p}.sourceType 必须是 metric / bucket / process / core / cpuRank`);
    }
    const metric = typeof raw.metric === 'string' && METRIC_KEYS.includes(raw.metric as MetricKey)
      ? (raw.metric as MetricKey)
      : undefined;
    const bucket = typeof raw.bucket === 'string' && BUCKET_KEYS.includes(raw.bucket as BucketKey)
      ? (raw.bucket as BucketKey)
      : undefined;
    const processName = typeof raw.processName === 'string' ? raw.processName.trim().slice(0, 80) : undefined;
    const coreIndex = typeof raw.coreIndex === 'number' && Number.isInteger(raw.coreIndex) ? raw.coreIndex : undefined;
    const processRank = typeof raw.processRank === 'number' && Number.isInteger(raw.processRank) ? raw.processRank : undefined;
    if (sourceType === 'metric' && !metric) errors.push(`${p}.metric 无效`);
    if (sourceType === 'bucket' && !bucket) errors.push(`${p}.bucket 无效`);
    if (sourceType === 'process' && !processName) errors.push(`${p}.processName 不能为空`);
    if (sourceType === 'core' && (coreIndex === undefined || coreIndex < 1 || coreIndex > MAX_CORE_SOURCES)) {
      errors.push(`${p}.coreIndex 必须是 1–${MAX_CORE_SOURCES} 的整数`);
    }
    if (sourceType === 'cpuRank' && (processRank === undefined || processRank < 1 || processRank > MAX_PROCESS_RANKS)) {
      errors.push(`${p}.processRank 必须是 1–${MAX_PROCESS_RANKS} 的整数`);
    }
    const keywords = Array.isArray(raw.keywords)
      ? raw.keywords.filter((k): k is string => typeof k === 'string').map((k) => k.trim()).filter(Boolean).slice(0, 24)
      : [];
    const regex = typeof raw.regex === 'string' ? raw.regex.slice(0, 256) : '';
    if (regex) {
      try {
        new RegExp(regex);
      } catch {
        errors.push(`${p}.regex 不是合法正则表达式`);
      }
    }
    const group = typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim().slice(0, 24) : 'signal';
    const flowTarget = typeof raw.flowTarget === 'string' && raw.flowTarget.trim() ? raw.flowTarget.trim() : 'core';
    const colorOverride =
      raw.colorOverride === 'primary' || raw.colorOverride === 'accent' || raw.colorOverride === 'alert'
        ? raw.colorOverride
        : 'auto';
    out.push({
      id,
      label,
      short,
      enabled: raw.enabled !== false,
      sourceType: validSourceType ? sourceType : 'metric',
      ...(sourceType === 'metric' ? { metric } : {}),
      ...(sourceType === 'bucket' ? { bucket } : {}),
      ...(sourceType === 'process' ? { processName } : {}),
      ...(sourceType === 'core' ? { coreIndex } : {}),
      ...(sourceType === 'cpuRank' ? { processRank } : {}),
      group,
      keywords,
      regex,
      flowTarget,
      colorOverride,
    });
  });
  // Flow targets that point to hidden/removed slots degrade gracefully to the core.
  for (const slot of out) {
    if (slot.flowTarget !== 'core' && (slot.flowTarget === slot.id || !seen.has(slot.flowTarget))) {
      slot.flowTarget = 'core';
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out, warnings: [] };
}

export function validateTriggers(input: unknown): ValidationResult<Trigger[]> {
  const errors: string[] = [];
  if (!Array.isArray(input)) return { ok: false, errors: ['triggers 必须是数组'] };
  if (input.length > 64) errors.push('triggers 最多 64 条');
  const seen = new Set<string>();
  const out: Trigger[] = [];
  input.forEach((raw, i) => {
    const p = `triggers[${i}]`;
    if (!isObject(raw)) {
      errors.push(`${p} 必须是对象`);
      return;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id)) errors.push(`${p}.id 不合法`);
    if (seen.has(id)) errors.push(`${p}.id 重复：${id}`);
    seen.add(id);
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 48) : '';
    if (!name) errors.push(`${p}.name 不能为空`);
    const w = raw.when;
    let when: MetricCondition | EventCondition | null = null;
    if (!isObject(w)) {
      errors.push(`${p}.when 必须是对象`);
    } else if (w.type === 'metric') {
      const token = w.op;
      const opOk = token === 'gt' || token === 'gte' || token === 'lt' || token === 'lte';
      if (!opOk) errors.push(`${p}.when.op 必须是 gt/gte/lt/lte`);
      if (!METRIC_KEYS.includes(w.metric as MetricKey)) errors.push(`${p}.when.metric 无效`);
      const valueOk = typeof w.value === 'number' && Number.isFinite(w.value);
      if (!valueOk) errors.push(`${p}.when.value 必须是数字`);
      const forMs = typeof w.forMs === 'number' ? w.forMs : 0;
      if (!Number.isFinite(forMs) || forMs < 0 || forMs > 600000) errors.push(`${p}.when.forMs 必须在 0–600000 之间`);
      if (opOk && valueOk && METRIC_KEYS.includes(w.metric as MetricKey)) {
        when = { type: 'metric', metric: w.metric as MetricKey, op: token, value: w.value as number, forMs: Math.round(forMs) };
      }
    } else if (w.type === 'event') {
      const fieldOk = ['text', 'app', 'title', 'body', 'bucket'].includes(String(w.field));
      const opOk = ['contains', 'equals', 'regex'].includes(String(w.op));
      const value = typeof w.value === 'string' ? w.value.slice(0, 500) : w.value;
      if (!fieldOk) errors.push(`${p}.when.field 无效`);
      if (!opOk) errors.push(`${p}.when.op 无效`);
      if (typeof value !== 'string') errors.push(`${p}.when.value 必须是字符串`);
      if (w.op === 'regex' && typeof value === 'string' && value) {
        try {
          new RegExp(value);
        } catch {
          errors.push(`${p}.when.value 不是合法正则`);
        }
      }
      let bucket: BucketKey | undefined;
      if (w.bucket !== undefined && w.bucket !== '') {
        if (BUCKET_KEYS.includes(w.bucket as BucketKey)) bucket = w.bucket as BucketKey;
        else errors.push(`${p}.when.bucket 无效`);
      }
      if (fieldOk && opOk && typeof value === 'string') {
        when = {
          type: 'event',
          field: w.field as EventCondition['field'],
          op: w.op as EventCondition['op'],
          value,
          ...(bucket ? { bucket } : {}),
        };
      }
    } else {
      errors.push(`${p}.when.type 必须是 metric / event`);
    }
    const t = raw.then;
    let then: Trigger['then'] | null = null;
    if (!isObject(t)) {
      errors.push(`${p}.then 必须是对象`);
    } else {
      const pulse = typeof t.pulse === 'number' ? t.pulse : 0;
      const elevate = typeof t.elevate === 'number' ? t.elevate : 0;
      const holdMs = typeof t.holdMs === 'number' ? Math.round(t.holdMs) : 4000;
      const pinMs = typeof t.pinMs === 'number' ? Math.round(t.pinMs) : 0;
      const alert = ['none', 'info', 'notice', 'warning', 'critical'].includes(String(t.alert)) ? (t.alert as Trigger['then']['alert']) : 'warning';
      if (!Number.isFinite(pulse) || pulse < 0 || pulse > 1) errors.push(`${p}.then.pulse 必须在 0–1 之间`);
      if (!Number.isFinite(elevate) || elevate < 0 || elevate > 1) errors.push(`${p}.then.elevate 必须在 0–1 之间`);
      if (!Number.isFinite(holdMs) || holdMs < 0 || holdMs > 600000) errors.push(`${p}.then.holdMs 越界`);
      if (!Number.isFinite(pinMs) || pinMs < 0 || pinMs > 600000) errors.push(`${p}.then.pinMs 越界`);
      then = {
        pulse: Math.max(0, Math.min(1, pulse)),
        elevate: Math.max(0, Math.min(1, elevate)),
        holdMs: Math.max(0, Math.min(600000, holdMs)),
        pinMs: Math.max(0, Math.min(600000, pinMs)),
        alert,
      };
    }
    const cooldownMs = typeof raw.cooldownMs === 'number' ? Math.round(raw.cooldownMs) : 5000;
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0 || cooldownMs > 3600000) errors.push(`${p}.cooldownMs 越界`);
    const target = typeof raw.target === 'string' && raw.target.trim() ? raw.target.trim() : 'auto';
    if (when && then) {
      out.push({
        id,
        name,
        enabled: raw.enabled !== false,
        when,
        target,
        then,
        cooldownMs: Math.max(0, Math.min(3600000, cooldownMs)),
      });
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: out, warnings: [] };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validateQuietHours(input: unknown, errors: string[]): QuietHours {
  const base: QuietHours = { enabled: false, start: '23:00', end: '07:00' };
  if (!isObject(input)) return base;
  const enabled = input.enabled === true;
  const start = typeof input.start === 'string' && TIME_RE.test(input.start) ? input.start : base.start;
  const end = typeof input.end === 'string' && TIME_RE.test(input.end) ? input.end : base.end;
  if (typeof input.start === 'string' && !TIME_RE.test(input.start)) errors.push('quietHours.start 必须是 HH:MM');
  if (typeof input.end === 'string' && !TIME_RE.test(input.end)) errors.push('quietHours.end 必须是 HH:MM');
  return { enabled, start, end };
}

/**
 * Merge a partial config over defaults and validate every field.
 * Unknown top-level keys are reported as warnings, unknown nested keys are ignored.
 */
export function validateConfig(input: unknown): ValidationResult<HudConfig> {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObject(input)) return { ok: false, errors: ['配置必须是 JSON 对象'] };
  const defaults = createDefaultConfig();
  const knownTop = new Set(['$schema', 'version', 'meta', 'appearance', 'slots', 'privacy', 'triggers', 'quietHours', 'aggregator', 'companion']);
  for (const key of Object.keys(input)) {
    if (!knownTop.has(key)) warnings.push(`忽略未知顶层字段：${key}`);
  }
  const raw = deepMerge(defaults, input) as unknown as Record<string, unknown>;
  if (input.version === undefined) warnings.push('缺少 version，已按 version: 1 处理');
  else if (input.version !== 1) errors.push('version 必须为 1');
  const out = cloneConfig(defaults);
  if (typeof input.$schema === 'string') out.$schema = input.$schema.slice(0, 256);

  /* meta */
  const meta = isObject(raw.meta) ? raw.meta : {};
  out.meta = {
    name: typeof meta.name === 'string' ? meta.name.slice(0, 80) : defaults.meta.name,
    description: typeof meta.description === 'string' ? meta.description.slice(0, 240) : defaults.meta.description,
    updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt.slice(0, 40) : defaults.meta.updatedAt,
  };

  /* appearance */
  const ap = isObject(raw.appearance) ? raw.appearance : {};
  const appearance: AppearanceConfig = defaultAppearance();
  if (!isArchitectureId(ap.architecture)) errors.push('appearance.architecture 无效');
  appearance.architecture = isArchitectureId(ap.architecture) ? ap.architecture : 'orbital';
  const themeOk = typeof ap.theme === 'string' && ([...THEME_IDS, 'custom'] as string[]).includes(ap.theme);
  if (!themeOk) errors.push('appearance.theme 无效');
  appearance.theme = themeOk ? (ap.theme as ThemeId) : 'silver';
  const skinOk = ap.skin === 'orbital' || ap.skin === 'shipboard';
  if (!skinOk) errors.push('appearance.skin 无效');
  appearance.skin = ap.skin === 'shipboard' ? 'shipboard' : 'orbital';
  const inApp = isObject(input.appearance) ? input.appearance : {};
  const basePalette = appearance.theme === 'custom' ? defaults.appearance.colors : PALETTES[appearance.theme];
  if (!isObject(inApp.colors) && appearance.theme !== 'custom') {
    appearance.colors = { ...basePalette };
  } else {
    const c = isObject(ap.colors) ? ap.colors : {};
    const palette = {} as Palette;
    (['primary', 'accent', 'alert'] as const).forEach((k) => {
      if (isHexColor(c[k])) palette[k] = c[k].toLowerCase();
      else {
        errors.push(`appearance.colors.${k} 必须是 #RRGGBB`);
        palette[k] = basePalette[k];
      }
    });
    appearance.colors = palette;
  }
  const fonts = isObject(ap.fonts) ? ap.fonts : {};
  if (!(FONT_DISPLAY_OPTIONS as readonly string[]).includes(String(fonts.display))) errors.push('appearance.fonts.display 无效');
  if (!(FONT_MONO_OPTIONS as readonly string[]).includes(String(fonts.mono))) errors.push('appearance.fonts.mono 无效');
  appearance.fonts = {
    display: (FONT_DISPLAY_OPTIONS as readonly string[]).includes(String(fonts.display)) ? (fonts.display as AppearanceConfig['fonts']['display']) : 'Rajdhani',
    mono: (FONT_MONO_OPTIONS as readonly string[]).includes(String(fonts.mono)) ? (fonts.mono as AppearanceConfig['fonts']['mono']) : 'JetBrains Mono',
    scale: 1,
  };
  checkNumber(errors, fonts.scale, 'appearance.fonts.scale', 0.75, 1.35);
  if (typeof fonts.scale === 'number') appearance.fonts.scale = fonts.scale;

  const ring = isObject(ap.ring) ? ap.ring : {};
  if (!checkNumber(errors, ring.scale, 'appearance.ring.scale', 0.72, 1.1)) ring.scale = 1;
  checkNumber(errors, ring.offsetX, 'appearance.ring.offsetX', -0.12, 0.12);
  checkNumber(errors, ring.offsetY, 'appearance.ring.offsetY', -0.12, 0.12);
  checkNumber(errors, ring.rotationSpeed, 'appearance.ring.rotationSpeed', 0, 2.5);
  if (ring.rotationDirection !== 'cw' && ring.rotationDirection !== 'ccw') errors.push('appearance.ring.rotationDirection 必须是 cw / ccw');
  if (!checkNumber(errors, ring.slotCount, 'appearance.ring.slotCount', 12, 64, true)) ring.slotCount = 24;
  checkNumber(errors, ring.matrixDensity, 'appearance.ring.matrixDensity', 0.5, 2.5);
  checkNumber(errors, ring.filamentDensity, 'appearance.ring.filamentDensity', 0.25, 2);
  if (typeof ring.showLabels !== 'boolean') errors.push('appearance.ring.showLabels 必须是布尔值');
  appearance.ring = {
    scale: typeof ring.scale === 'number' ? ring.scale : 1,
    offsetX: typeof ring.offsetX === 'number' ? ring.offsetX : 0,
    offsetY: typeof ring.offsetY === 'number' ? ring.offsetY : 0,
    rotationSpeed: typeof ring.rotationSpeed === 'number' ? ring.rotationSpeed : 0.35,
    rotationDirection: ring.rotationDirection === 'cw' ? 'cw' : 'ccw',
    slotCount: typeof ring.slotCount === 'number' ? Math.round(ring.slotCount) : 24,
    matrixDensity: typeof ring.matrixDensity === 'number' ? ring.matrixDensity : 1,
    filamentDensity: typeof ring.filamentDensity === 'number' ? ring.filamentDensity : 1,
    showLabels: ring.showLabels !== false,
  };
  const mat = isObject(ap.material) ? ap.material : {};
  ['scanlines', 'grain', 'vignette', 'frost'].forEach((k) => checkNumber(errors, mat[k], `appearance.material.${k}`, 0, 1));
  appearance.material = {
    scanlines: typeof mat.scanlines === 'number' ? mat.scanlines : 0.16,
    grain: typeof mat.grain === 'number' ? mat.grain : 0.06,
    vignette: typeof mat.vignette === 'number' ? mat.vignette : 0.65,
    frost: typeof mat.frost === 'number' ? mat.frost : 0.55,
  };
  const motion = isObject(ap.motion) ? ap.motion : {};
  if (!['full', 'calm', 'static'].includes(String(motion.level))) errors.push('appearance.motion.level 无效');
  if (!['quality', 'balanced', 'eco'].includes(String(motion.performanceTier))) errors.push('appearance.motion.performanceTier 无效');
  checkNumber(errors, motion.audioReactivity, 'appearance.motion.audioReactivity', 0, 2);
  appearance.motion = {
    level: ['full', 'calm', 'static'].includes(String(motion.level)) ? (motion.level as AppearanceConfig['motion']['level']) : 'full',
    performanceTier: ['quality', 'balanced', 'eco'].includes(String(motion.performanceTier)) ? (motion.performanceTier as AppearanceConfig['motion']['performanceTier']) : 'balanced',
    audioReactivity: typeof motion.audioReactivity === 'number' ? motion.audioReactivity : 1,
  };
  const modules = isObject(ap.modules) ? ap.modules : {};
  for (const k of ['leftRail', 'rightRail', 'processes', 'network', 'events', 'media', 'clock', 'footer']) {
    if (typeof modules[k] !== 'boolean') errors.push(`appearance.modules.${k} 必须是布尔值`);
  }
  appearance.modules = {
    leftRail: modules.leftRail !== false,
    rightRail: modules.rightRail !== false,
    processes: modules.processes !== false,
    network: modules.network !== false,
    events: modules.events !== false,
    media: modules.media !== false,
    clock: modules.clock !== false,
    footer: modules.footer !== false,
  };
  out.appearance = appearance;

  /* slots */
  const slotsRes = validateSlots(raw.slots);
  if (!slotsRes.ok) errors.push(...slotsRes.errors);
  else {
    out.slots = slotsRes.value;
    for (const slot of out.slots) {
      if (slot.flowTarget !== 'core' && !out.slots.some((s) => s.id === slot.flowTarget)) {
        warnings.push(`槽位 ${slot.id} 的流向目标不存在，已回退到核心`);
        slot.flowTarget = 'core';
      }
    }
  }

  /* privacy */
  const pv = isObject(raw.privacy) ? raw.privacy : {};
  if (!['full', 'partial', 'masked'].includes(String(pv.maskNotifications))) errors.push('privacy.maskNotifications 无效');
  for (const k of ['maskClipboard', 'maskAccount', 'blurSensitive']) {
    if (typeof pv[k] !== 'boolean') errors.push(`privacy.${k} 必须是布尔值`);
  }
  if (!isStringArray(pv.blacklistApps, 64, 80)) errors.push('privacy.blacklistApps 必须是不超过 64 项的字符串数组');
  if (!isStringArray(pv.redactKeywords, 64, 80)) errors.push('privacy.redactKeywords 必须是不超过 64 项的字符串数组');
  out.privacy = {
    maskNotifications: ['full', 'partial', 'masked'].includes(String(pv.maskNotifications)) ? (pv.maskNotifications as HudConfig['privacy']['maskNotifications']) : 'partial',
    maskClipboard: pv.maskClipboard !== false,
    maskAccount: pv.maskAccount !== false,
    blurSensitive: pv.blurSensitive !== false,
    blacklistApps: trimList(isStringArray(pv.blacklistApps) ? pv.blacklistApps : []),
    redactKeywords: trimList(isStringArray(pv.redactKeywords) ? pv.redactKeywords : []),
  };

  /* triggers */
  const trigRes = validateTriggers(raw.triggers);
  if (!trigRes.ok) errors.push(...trigRes.errors);
  else out.triggers = trigRes.value;

  /* quiet hours + aggregator + companion */
  out.quietHours = validateQuietHours(raw.quietHours, errors);
  const agg = isObject(raw.aggregator) ? raw.aggregator : {};
  checkNumber(errors, agg.windowSec, 'aggregator.windowSec', 2, 30, true);
  checkNumber(errors, agg.uiThrottleMs, 'aggregator.uiThrottleMs', 100, 2000, true);
  checkNumber(errors, agg.ringSizePerSlot, 'aggregator.ringSizePerSlot', 16, 512, true);
  if (typeof agg.criticalFloor !== 'boolean') errors.push('aggregator.criticalFloor 必须是布尔值');
  out.aggregator = {
    windowSec: typeof agg.windowSec === 'number' ? Math.round(agg.windowSec) : 5,
    uiThrottleMs: typeof agg.uiThrottleMs === 'number' ? Math.round(agg.uiThrottleMs) : 250,
    ringSizePerSlot: typeof agg.ringSizePerSlot === 'number' ? Math.round(agg.ringSizePerSlot) : 96,
    criticalFloor: agg.criticalFloor !== false,
  };
  const cmp = isObject(raw.companion) ? raw.companion : {};
  if (typeof cmp.enabled !== 'boolean') errors.push('companion.enabled 必须是布尔值');
  if (!checkNumber(errors, cmp.port, 'companion.port', 1024, 65535, true)) cmp.port = 17890;
  if (typeof cmp.token !== 'string' || cmp.token.length > 128) errors.push('companion.token 必须是不超过 128 字符的字符串');
  if (typeof cmp.fallbackSimulation !== 'boolean') errors.push('companion.fallbackSimulation 必须是布尔值');
  out.companion = {
    enabled: cmp.enabled === true,
    port: typeof cmp.port === 'number' ? Math.round(cmp.port) : 17890,
    token: typeof cmp.token === 'string' ? cmp.token : '',
    fallbackSimulation: cmp.fallbackSimulation !== false,
  };

  if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
  return { ok: true, value: out, warnings: Array.from(new Set(warnings)) };
}

/** Apply a named slot preset (or a custom slot JSON string) and clamp the slot count. */
export function parseSlotsJson(text: string): ValidationResult<SlotBinding[]> {
  if (!text.trim()) return { ok: false, errors: ['空 JSON'] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`JSON 解析失败：${(err as Error).message}`] };
  }
  return validateSlots(parsed);
}

export function parseTriggersJson(text: string): ValidationResult<Trigger[]> {
  if (!text.trim()) return { ok: false, errors: ['空 JSON'] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`JSON 解析失败：${(err as Error).message}`] };
  }
  return validateTriggers(parsed);
}

export function getSlotPreset(id: string): SlotBinding[] {
  const key = (SLOT_PRESET_IDS as readonly string[]).includes(id) ? (id as SlotPresetId) : 'telemetry';
  return SLOT_PRESETS[key]();
}

export function presetSlotLimit(id: SlotPresetId): number {
  return SLOT_PRESETS[id]().length;
}

export function normalizedConfig(config: HudConfig): HudConfig {
  const res = validateConfig(cloneConfig(config));
  if (res.ok) return res.value;
  // Should never happen for configs produced by the app; fall back to defaults.
  return createDefaultConfig();
}

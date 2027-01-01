import { weColorToHex } from '../shared/color';
import { isArchitectureId } from '../shared/architecture';
import {
  getSlotPreset,
  parseSlotsJson,
  parseTriggersJson,
  validateConfig,
} from '../shared/config';
import {
  cloneConfig,
  createDefaultConfig,
  defaultAppearance,
  ensureSlotCapacity,
  FONT_DISPLAY_OPTIONS,
  FONT_MONO_OPTIONS,
  PALETTES,
  SLOT_PRESET_IDS,
  THEME_IDS,
  type SlotPresetId,
} from '../shared/defaults';
import type {
  AppearanceConfig,
  FontDisplay,
  FontMono,
  HudConfig,
  Language,
  MaskMode,
  MotionLevel,
  PerformanceTier,
  SlotBinding,
  ThemeId,
  Trigger,
} from '../shared/types';
import { getPropertyDefaults } from '../shared/weProperties';
import { createT } from '../shared/i18n';

export type RawWeProperties = Record<string, unknown>;

export interface MappedConfig {
  config: HudConfig;
  warnings: string[];
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const asNumber = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};
const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

export function splitList(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[,，、\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ).slice(0, 48);
}

export function normalizeRawProperties(partial: RawWeProperties, base?: RawWeProperties): RawWeProperties {
  return { ...getPropertyDefaults(), ...(base ?? {}), ...partial };
}

export function emptyRawProperties(): RawWeProperties {
  return { ...getPropertyDefaults() };
}

function buildRuleTriggers(raw: RawWeProperties, lang: Language): Trigger[] {
  const t = createT(lang);
  const triggers: Trigger[] = [];
  if (raw.rule_cpu_enabled !== false) {
    triggers.push({
      id: 'rule-cpu',
      name: t('rule_name_cpu'),
      enabled: true,
      when: {
        type: 'metric',
        metric: 'cpu.load',
        op: 'gt',
        value: Math.round(clamp(asNumber(raw.rule_cpu_threshold, 85), 50, 99)),
        forMs: 1200,
      },
      target: 'auto',
      then: { pulse: 0.85, elevate: 0.55, holdMs: 6000, pinMs: 6000, alert: 'warning' },
      cooldownMs: 15000,
    });
  }
  if (raw.rule_gpu_enabled !== false) {
    triggers.push({
      id: 'rule-gpu',
      name: t('rule_name_gpu'),
      enabled: true,
      when: {
        type: 'metric',
        metric: 'gpu.load',
        op: 'gt',
        value: Math.round(clamp(asNumber(raw.rule_gpu_threshold, 90), 50, 99)),
        forMs: 1500,
      },
      target: 'auto',
      then: { pulse: 0.8, elevate: 0.5, holdMs: 5000, pinMs: 5000, alert: 'warning' },
      cooldownMs: 15000,
    });
  }
  if (raw.rule_latency_enabled !== false) {
    triggers.push({
      id: 'rule-latency',
      name: t('rule_name_latency'),
      enabled: true,
      when: {
        type: 'metric',
        metric: 'net.latency',
        op: 'gt',
        value: Math.round(clamp(asNumber(raw.rule_latency_threshold, 150), 40, 500)),
        forMs: 2000,
      },
      target: 'auto',
      then: { pulse: 0.7, elevate: 0.45, holdMs: 5000, pinMs: 0, alert: 'notice' },
      cooldownMs: 20000,
    });
  }
  const keywords = splitList(asString(raw.rule_keywords));
  if (keywords.length) {
    triggers.push({
      id: 'rule-keywords',
      name: t('rule_name_keywords'),
      enabled: true,
      when: { type: 'event', field: 'text', op: 'contains', value: keywords.join(', ') },
      target: 'auto',
      then: { pulse: 1, elevate: 0.8, holdMs: 6000, pinMs: 9000, alert: 'critical' },
      cooldownMs: 3500,
    });
  }
  return triggers;
}

/**
 * Resolve the complete configuration from Wallpaper Engine user properties.
 * Every value is clamped or validated; bad JSON degrades to the previous safe default
 * and is reported through `warnings` (shown as an in-HUD toast, never an alert()).
 */
export function mapWeProperties(rawInput: RawWeProperties, lang: Language = 'zh'): MappedConfig {
  const raw = normalizeRawProperties(rawInput);
  const t = createT(lang);
  const warnings: string[] = [];
  const config = cloneConfig(createDefaultConfig());
  const appearance: AppearanceConfig = defaultAppearance();
  appearance.architecture = isArchitectureId(raw.layout_theme) ? raw.layout_theme : 'orbital';

  const theme = (THEME_IDS as string[]).includes(String(raw.theme)) || String(raw.theme) === 'custom'
    ? (String(raw.theme) as ThemeId)
    : 'silver';
  appearance.theme = theme;
  appearance.skin = raw.skin === 'shipboard' ? 'shipboard' : 'orbital';
  if (theme === 'custom') {
    appearance.colors = {
      primary: weColorToHex(raw.primary_color, '#edf1f5'),
      accent: weColorToHex(raw.accent_color, '#9bcfeb'),
      alert: weColorToHex(raw.alert_color, '#ff6b57'),
    };
  } else {
    appearance.colors = { ...PALETTES[theme] };
  }

  const displayFont = (FONT_DISPLAY_OPTIONS as readonly string[]).includes(String(raw.font_display))
    ? (String(raw.font_display) as FontDisplay)
    : 'Rajdhani';
  const monoFont = (FONT_MONO_OPTIONS as readonly string[]).includes(String(raw.font_mono))
    ? (String(raw.font_mono) as FontMono)
    : 'JetBrains Mono';
  appearance.fonts = {
    display: displayFont,
    mono: monoFont,
    scale: +clamp(asNumber(raw.font_scale, 1), 0.75, 1.35).toFixed(3),
  };
  appearance.ring = {
    scale: clamp(asNumber(raw.ring_scale, 1), 0.72, 1.1),
    offsetX: clamp(asNumber(raw.ring_offset_x, 0), -0.12, 0.12),
    offsetY: clamp(asNumber(raw.ring_offset_y, 0), -0.12, 0.12),
    rotationSpeed: clamp(asNumber(raw.rotation_speed, 0.35), 0, 2.5),
    rotationDirection: raw.rotation_direction === 'cw' ? 'cw' : 'ccw',
    slotCount: 24,
    matrixDensity: clamp(asNumber(raw.matrix_density, 1), 0.5, 2.5),
    filamentDensity: clamp(asNumber(raw.filament_density, 1), 0.25, 2),
    showLabels: raw.show_slot_labels !== false,
  };
  appearance.material = {
    scanlines: clamp(asNumber(raw.material_scanlines, 0.16), 0, 1),
    grain: clamp(asNumber(raw.material_grain, 0.06), 0, 1),
    vignette: clamp(asNumber(raw.material_vignette, 0.65), 0, 1),
    frost: clamp(asNumber(raw.material_frost, 0.55), 0, 1),
  };
  const motionLevel = ['full', 'calm', 'static'].includes(String(raw.motion_level))
    ? (String(raw.motion_level) as MotionLevel)
    : 'full';
  const tier = ['quality', 'balanced', 'eco'].includes(String(raw.performance_tier))
    ? (String(raw.performance_tier) as PerformanceTier)
    : 'balanced';
  appearance.motion = {
    level: motionLevel,
    performanceTier: tier,
    audioReactivity: clamp(asNumber(raw.audio_reactivity, 1), 0, 2),
  };
  appearance.modules = {
    leftRail: raw.show_left_rail !== false,
    rightRail: raw.show_right_rail !== false,
    processes: raw.show_processes !== false,
    network: raw.show_network !== false,
    events: raw.show_events !== false,
    media: raw.show_media !== false,
    clock: raw.show_clock !== false,
    footer: raw.show_footer !== false,
  };
  config.appearance = appearance;

  /* slots */
  const presetId: SlotPresetId = (SLOT_PRESET_IDS as readonly string[]).includes(String(raw.slot_preset))
    ? (String(raw.slot_preset) as SlotPresetId)
    : 'telemetry';
  const realtime64 = presetId === 'realtime64';
  // The dense live matrix always shows all 64 channels; its preset drives the count.
  const desiredCount = realtime64 ? 64 : Math.round(clamp(asNumber(raw.slot_count, 24), 12, 64));
  const slotsJson = asString(raw.slots_json).trim();
  let slots: SlotBinding[] | null = null;
  let customSlots = false;
  if (slotsJson) {
    const res = parseSlotsJson(slotsJson);
    if (res.ok) {
      slots = res.value;
      customSlots = true;
    } else {
      warnings.push(t('warn_invalid_slots_json', { error: res.errors[0] }));
    }
  }
  if (!slots) slots = getSlotPreset(presetId);
  let visibleCount: number;
  if (customSlots) {
    // JSON Schema requires at least 12 visible sectors; short custom lists are padded with reserve channels.
    slots = ensureSlotCapacity(slots, realtime64 ? 64 : 12);
    visibleCount = realtime64 ? 64 : Math.min(desiredCount, slots.length);
  } else if (presetId === 'minimal') {
    visibleCount = Math.min(desiredCount, 12);
  } else if (realtime64) {
    visibleCount = 64;
  } else {
    slots = ensureSlotCapacity(slots, desiredCount);
    visibleCount = desiredCount;
  }
  config.slots = slots;
  config.appearance.ring.slotCount = visibleCount;

  /* privacy */
  const maskMode: MaskMode = ['full', 'partial', 'masked'].includes(String(raw.mask_notifications))
    ? (String(raw.mask_notifications) as MaskMode)
    : 'partial';
  config.privacy = {
    maskNotifications: maskMode,
    maskClipboard: raw.mask_clipboard !== false,
    maskAccount: raw.mask_account !== false,
    blurSensitive: raw.blur_sensitive !== false,
    blacklistApps: splitList(asString(raw.blacklist_apps)),
    redactKeywords: splitList(asString(raw.redact_keywords)),
  };

  /* triggers */
  const rulesJson = asString(raw.rules_json).trim();
  let customTriggers: Trigger[] | null = null;
  if (rulesJson) {
    const res = parseTriggersJson(rulesJson);
    if (res.ok) customTriggers = res.value;
    else warnings.push(t('warn_invalid_triggers_json', { error: res.errors[0] }));
  }
  config.triggers = customTriggers ?? buildRuleTriggers(raw, lang);

  /* quiet hours */
  const timeOk = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  config.quietHours = {
    enabled: raw.quiet_hours_enabled === true,
    start: timeOk(raw.quiet_hours_start) ? (raw.quiet_hours_start as string) : '23:00',
    end: timeOk(raw.quiet_hours_end) ? (raw.quiet_hours_end as string) : '07:00',
  };
  if (raw.quiet_hours_enabled === true && (!timeOk(raw.quiet_hours_start) || !timeOk(raw.quiet_hours_end))) {
    warnings.push(t('warn_quiet_hours_format'));
  }

  /* companion */
  const portText = asString(raw.companion_port, '17890').trim();
  let port = Number(portText);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    port = 17890;
    if (raw.companion_enabled === true) warnings.push(t('warn_invalid_port'));
  }
  config.companion = {
    enabled: raw.companion_enabled === true,
    port,
    token: asString(raw.companion_token).slice(0, 128),
    // The realtime64 pack promises real or absent readings — never generated ones.
    fallbackSimulation: realtime64 ? false : raw.simulation_fallback !== false,
  };
  const defaults = createDefaultConfig();
  config.aggregator = {
    windowSec: Math.round(clamp(asNumber(raw.event_window, defaults.aggregator.windowSec), 2, 30)),
    uiThrottleMs: Math.round(clamp(asNumber(raw.ui_throttle_ms, defaults.aggregator.uiThrottleMs), 100, 2000)),
    ringSizePerSlot: Math.round(clamp(asNumber(raw.ring_buffer_size, defaults.aggregator.ringSizePerSlot), 16, 512)),
    criticalFloor: true,
  };
  config.meta = {
    ...config.meta,
    name: 'CLT // ORBITAL — Live HUD',
    updatedAt: new Date().toISOString(),
  };

  const result = validateConfig(config);
  if (!result.ok) {
    warnings.push(...result.errors.map((e) => t('warn_config_validation', { error: e })));
    return { config: cloneConfig(createDefaultConfig()), warnings };
  }
  return { config: result.value, warnings };
}

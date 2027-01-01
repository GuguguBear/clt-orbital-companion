import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUCKET_KEYS, METRIC_KEYS } from '../src/shared/metrics';
import { FONT_DISPLAY_OPTIONS, FONT_MONO_OPTIONS, THEME_IDS } from '../src/shared/defaults';
import { ARCHITECTURE_IDS } from '../src/shared/architecture';

const num = (minimum?: number, maximum?: number) => ({
  type: 'number',
  ...(minimum !== undefined ? { minimum } : {}),
  ...(maximum !== undefined ? { maximum } : {}),
});
const int = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
const hex = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const time = { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' };
const strArray = (maxItems = 64, maxLength = 80) => ({
  type: 'array', maxItems, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength },
});
const stringEnum = (values: readonly string[]) => ({ type: 'string', enum: [...values] });

const effects = {
  type: 'object',
  additionalProperties: false,
  required: ['pulse', 'elevate', 'holdMs', 'pinMs', 'alert'],
  properties: {
    pulse: num(0, 1),
    elevate: num(0, 1),
    holdMs: int(0, 600000),
    pinMs: int(0, 600000),
    alert: stringEnum(['none', 'info', 'notice', 'warning', 'critical']),
  },
};

const metricWhen = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'metric', 'op', 'value', 'forMs'],
  properties: {
    type: { const: 'metric' },
    metric: stringEnum(METRIC_KEYS),
    op: stringEnum(['gt', 'gte', 'lt', 'lte']),
    value: { type: 'number' },
    forMs: int(0, 600000),
  },
};
const eventWhen = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'field', 'op', 'value'],
  properties: {
    type: { const: 'event' },
    field: stringEnum(['text', 'app', 'title', 'body', 'bucket']),
    op: stringEnum(['contains', 'equals', 'regex']),
    value: { type: 'string', maxLength: 500 },
    bucket: stringEnum(BUCKET_KEYS),
  },
};

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://clt-orbital.local/schema/hud-config.schema.json',
  title: 'CLT // ORBITAL — Live HUD configuration',
  description: 'Complete preset schema for the Wallpaper Engine runtime and Preset Studio. Wallpaper Engine user properties override the matching fields at runtime; advanced JSON fields (slots_json / rules_json) accept the slots / triggers arrays exported here.',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'meta', 'appearance', 'slots', 'privacy', 'triggers', 'quietHours', 'aggregator', 'companion'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1, description: 'Configuration format version (migrations attach to this number).' },
    meta: {
      type: 'object', additionalProperties: false, required: ['name', 'description', 'updatedAt'],
      properties: {
        name: { type: 'string', maxLength: 80 },
        description: { type: 'string', maxLength: 240 },
        updatedAt: { type: 'string', maxLength: 40 },
      },
    },
    appearance: {
      type: 'object', additionalProperties: false,
      required: ['skin', 'theme', 'architecture', 'colors', 'fonts', 'ring', 'material', 'motion', 'modules'],
      properties: {
        skin: stringEnum(['orbital', 'shipboard']),
        theme: stringEnum([...THEME_IDS, 'custom']),
        architecture: stringEnum(ARCHITECTURE_IDS),
        colors: {
          type: 'object', additionalProperties: false, required: ['primary', 'accent', 'alert'],
          properties: { primary: hex, accent: hex, alert: hex },
        },
        fonts: {
          type: 'object', additionalProperties: false, required: ['display', 'mono', 'scale'],
          properties: {
            display: stringEnum(FONT_DISPLAY_OPTIONS),
            mono: stringEnum(FONT_MONO_OPTIONS),
            scale: num(0.75, 1.35),
          },
        },
        ring: {
          type: 'object', additionalProperties: false,
          required: ['scale', 'offsetX', 'offsetY', 'rotationSpeed', 'rotationDirection', 'slotCount', 'matrixDensity', 'filamentDensity', 'showLabels'],
          properties: {
            scale: num(0.72, 1.1),
            offsetX: num(-0.12, 0.12),
            offsetY: num(-0.12, 0.12),
            rotationSpeed: num(0, 2.5),
            rotationDirection: stringEnum(['cw', 'ccw']),
            slotCount: int(12, 64),
            matrixDensity: num(0.5, 2.5),
            filamentDensity: num(0.25, 2),
            showLabels: { type: 'boolean' },
          },
        },
        material: {
          type: 'object', additionalProperties: false, required: ['scanlines', 'grain', 'vignette', 'frost'],
          properties: { scanlines: num(0, 1), grain: num(0, 1), vignette: num(0, 1), frost: num(0, 1) },
        },
        motion: {
          type: 'object', additionalProperties: false, required: ['level', 'performanceTier', 'audioReactivity'],
          properties: {
            level: stringEnum(['full', 'calm', 'static']),
            performanceTier: stringEnum(['quality', 'balanced', 'eco']),
            audioReactivity: num(0, 2),
          },
        },
        modules: {
          type: 'object', additionalProperties: false,
          required: ['leftRail', 'rightRail', 'processes', 'network', 'events', 'media', 'clock', 'footer'],
          properties: Object.fromEntries(
            ['leftRail', 'rightRail', 'processes', 'network', 'events', 'media', 'clock', 'footer'].map((k) => [k, { type: 'boolean' }]),
          ),
        },
      },
    },
    slots: {
      type: 'array', minItems: 1, maxItems: 96,
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'label', 'short', 'enabled', 'sourceType', 'group', 'keywords', 'regex', 'flowTarget', 'colorOverride'],
        properties: {
          id: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$' },
          label: { type: 'string', minLength: 1, maxLength: 24 },
          short: { type: 'string', minLength: 1, maxLength: 8 },
          enabled: { type: 'boolean' },
          sourceType: stringEnum(['metric', 'bucket', 'process', 'core', 'cpuRank']),
          metric: stringEnum(METRIC_KEYS),
          bucket: stringEnum(BUCKET_KEYS),
          processName: { type: 'string', minLength: 1, maxLength: 80 },
          coreIndex: { type: 'integer', minimum: 1, maximum: 64 },
          processRank: { type: 'integer', minimum: 1, maximum: 40 },
          group: { type: 'string', minLength: 1, maxLength: 24 },
          keywords: strArray(24, 96),
          regex: { type: 'string', maxLength: 256 },
          flowTarget: { type: 'string', pattern: '^(core|[a-zA-Z0-9][a-zA-Z0-9_-]{0,39})$' },
          colorOverride: stringEnum(['auto', 'primary', 'accent', 'alert']),
        },
        allOf: [
          { if: { properties: { sourceType: { const: 'metric' } } }, then: { required: ['metric'] } },
          { if: { properties: { sourceType: { const: 'bucket' } } }, then: { required: ['bucket'] } },
          { if: { properties: { sourceType: { const: 'process' } } }, then: { required: ['processName'] } },
          { if: { properties: { sourceType: { const: 'core' } } }, then: { required: ['coreIndex'] } },
          { if: { properties: { sourceType: { const: 'cpuRank' } } }, then: { required: ['processRank'] } },
        ],
      },
    },
    privacy: {
      type: 'object', additionalProperties: false,
      required: ['maskNotifications', 'maskClipboard', 'maskAccount', 'blurSensitive', 'blacklistApps', 'redactKeywords'],
      properties: {
        maskNotifications: stringEnum(['full', 'partial', 'masked']),
        maskClipboard: { type: 'boolean' },
        maskAccount: { type: 'boolean' },
        blurSensitive: { type: 'boolean' },
        blacklistApps: strArray(64, 80),
        redactKeywords: strArray(64, 80),
      },
    },
    triggers: {
      type: 'array', maxItems: 64,
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'name', 'enabled', 'when', 'target', 'then', 'cooldownMs'],
        properties: {
          id: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$' },
          name: { type: 'string', minLength: 1, maxLength: 48 },
          enabled: { type: 'boolean' },
          when: { oneOf: [metricWhen, eventWhen] },
          target: { type: 'string', pattern: '^(auto|[a-zA-Z0-9][a-zA-Z0-9_-]{0,39})$' },
          then: effects,
          cooldownMs: int(0, 3600000),
        },
      },
    },
    quietHours: {
      type: 'object', additionalProperties: false, required: ['enabled', 'start', 'end'],
      properties: { enabled: { type: 'boolean' }, start: time, end: time },
    },
    aggregator: {
      type: 'object', additionalProperties: false, required: ['windowSec', 'uiThrottleMs', 'ringSizePerSlot', 'criticalFloor'],
      properties: { windowSec: int(2, 30), uiThrottleMs: int(100, 2000), ringSizePerSlot: int(16, 512), criticalFloor: { type: 'boolean' } },
    },
    companion: {
      type: 'object', additionalProperties: false, required: ['enabled', 'port', 'token', 'fallbackSimulation'],
      properties: {
        enabled: { type: 'boolean' },
        port: int(1024, 65535),
        token: { type: 'string', maxLength: 128 },
        fallbackSimulation: { type: 'boolean' },
      },
    },
  },
  $defs: {
    metricCondition: metricWhen,
    eventCondition: eventWhen,
    triggerEffects: effects,
  },
};

const dir = resolve(process.cwd(), 'schema');
mkdirSync(dir, { recursive: true });
const file = resolve(dir, 'hud-config.schema.json');
writeFileSync(file, JSON.stringify(schema, null, 2) + '\n', 'utf8');
console.log('[clt] schema/hud-config.schema.json written');

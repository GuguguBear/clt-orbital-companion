import type {
  AppearanceConfig,
  BucketKey,
  ColorRole,
  HudConfig,
  MetricKey,
  Palette,
  SlotBinding,
  ThemeId,
  Trigger,
} from './types';
import { SHIPBOARD_PALETTES, SHIP_THEME_IDS } from './shipboard';

export const PALETTES: Record<Exclude<ThemeId, 'custom'>, Palette> = {
  silver: { primary: '#edf1f5', accent: '#9bcfeb', alert: '#ff6b57' },
  frost: { primary: '#e8f4ff', accent: '#63c9ff', alert: '#ff6d7f' },
  gold: { primary: '#f4ead2', accent: '#e5bd70', alert: '#ff7c58' },
  ember: { primary: '#f3ede8', accent: '#ff9964', alert: '#ff4d4d' },
  violet: { primary: '#efeaff', accent: '#b49cff', alert: '#ff6d9b' },
  oxide: { ...SHIPBOARD_PALETTES.oxide },
  harbour: { ...SHIPBOARD_PALETTES.harbour },
  drift: { ...SHIPBOARD_PALETTES.drift },
};

export const THEME_IDS: Exclude<ThemeId, 'custom'>[] = ['silver', 'frost', 'gold', 'ember', 'violet', ...SHIP_THEME_IDS];

export const SLOT_PRESET_IDS = ['telemetry', 'signal', 'minimal', 'realtime64'] as const;
export type SlotPresetId = (typeof SLOT_PRESET_IDS)[number];

export const FONT_DISPLAY_OPTIONS = ['Rajdhani', 'Orbitron'] as const;
export const FONT_MONO_OPTIONS = ['JetBrains Mono', 'Share Tech Mono'] as const;

export type SlotSeed = Partial<SlotBinding> &
  Pick<SlotBinding, 'id' | 'label' | 'short' | 'sourceType'>;

function seed(input: SlotSeed): SlotBinding {
  return {
    enabled: true,
    group: 'signal',
    keywords: [],
    regex: '',
    flowTarget: 'core',
    colorOverride: 'auto' as ColorRole,
    ...input,
  };
}

function metricSlot(id: string, metric: MetricKey, label: string, short: string, group: string, flowTarget = 'core'): SlotBinding {
  return seed({ id, label, short, sourceType: 'metric', metric, group, flowTarget });
}

function bucketSlot(id: string, bucket: BucketKey, label: string, short: string, group: string, flowTarget = 'core'): SlotBinding {
  return seed({ id, label, short, sourceType: 'bucket', bucket, group, flowTarget });
}

/** 24-channel default: 10 telemetry, 11 event buckets, 3 auxiliary probes. */
export function telemetrySlots(): SlotBinding[] {
  return [
    metricSlot('cpu', 'cpu.load', 'CPU', 'CPU', 'compute', 'gpu'),
    metricSlot('gpu', 'gpu.load', 'GPU', 'GPU', 'compute', 'temp'),
    metricSlot('mem', 'mem.usedPct', '内存', 'MEM', 'memory', 'disk'),
    metricSlot('disk', 'disk.usedPct', '磁盘', 'DSK', 'storage', 'proc'),
    metricSlot('netdown', 'net.down', '下行', 'NET↓', 'network', 'netup'),
    metricSlot('netup', 'net.up', '上行', 'NET↑', 'network', 'latency'),
    metricSlot('temp', 'cpu.temp', '温度', 'TMP', 'compute', 'core'),
    metricSlot('proc', 'proc.count', '进程', 'PRC', 'system', 'core'),
    metricSlot('ports', 'ports.count', '端口', 'PRT', 'network', 'latency'),
    metricSlot('latency', 'net.latency', '延迟', 'PING', 'network', 'core'),
    bucketSlot('notify', 'notification', '通知', 'NTFY', 'signal', 'im'),
    bucketSlot('im', 'im', '即时消息', 'IM', 'signal', 'core'),
    bucketSlot('mail', 'mail', '邮件', 'MAIL', 'signal', 'core'),
    bucketSlot('clip', 'clipboard', '剪贴板', 'CLIP', 'signal', 'core'),
    bucketSlot('cal', 'calendar', '日程', 'CAL', 'signal', 'task'),
    bucketSlot('task', 'task', '任务', 'TASK', 'work', 'core'),
    bucketSlot('download', 'download', '下载', 'DWNL', 'work', 'build'),
    bucketSlot('build', 'build', '构建', 'BUILD', 'work', 'core'),
    bucketSlot('media', 'media', '媒体', 'MEDIA', 'ambient', 'core'),
    bucketSlot('security', 'security', '安全', 'SEC', 'signal', 'system'),
    metricSlot('battery', 'battery.level', '电量', 'BATT', 'system', 'core'),
    metricSlot('jitter', 'net.jitter', '抖动', 'JITT', 'network', 'latency'),
    metricSlot('uptime', 'system.uptime', '在线', 'UP', 'system', 'core'),
    bucketSlot('system', 'system', '规则', 'RULE', 'system', 'core'),
  ];
}

/** Signal-first 24-channel preset for notification-heavy desks. */
export function signalSlots(): SlotBinding[] {
  return [
    bucketSlot('notify', 'notification', '通知', 'NTFY', 'signal', 'im'),
    bucketSlot('im', 'im', '即时消息', 'IM', 'signal', 'mail'),
    bucketSlot('mail', 'mail', '邮件', 'MAIL', 'signal', 'cal'),
    bucketSlot('security', 'security', '安全', 'SEC', 'signal', 'system'),
    bucketSlot('cal', 'calendar', '日程', 'CAL', 'signal', 'task'),
    bucketSlot('task', 'task', '任务', 'TASK', 'work', 'build'),
    bucketSlot('download', 'download', '下载', 'DWNL', 'work', 'build'),
    bucketSlot('build', 'build', '构建', 'BUILD', 'work', 'core'),
    bucketSlot('clip', 'clipboard', '剪贴板', 'CLIP', 'signal', 'core'),
    bucketSlot('media', 'media', '媒体', 'MEDIA', 'ambient', 'core'),
    metricSlot('cpu', 'cpu.load', 'CPU', 'CPU', 'compute', 'gpu'),
    metricSlot('gpu', 'gpu.load', 'GPU', 'GPU', 'compute', 'temp'),
    metricSlot('mem', 'mem.usedPct', '内存', 'MEM', 'memory', 'disk'),
    metricSlot('disk', 'disk.usedPct', '磁盘', 'DSK', 'storage', 'core'),
    metricSlot('netdown', 'net.down', '下行', 'NET↓', 'network', 'netup'),
    metricSlot('netup', 'net.up', '上行', 'NET↑', 'network', 'latency'),
    metricSlot('latency', 'net.latency', '延迟', 'PING', 'network', 'core'),
    metricSlot('temp', 'cpu.temp', '温度', 'TMP', 'compute', 'core'),
    metricSlot('proc', 'proc.count', '进程', 'PRC', 'system', 'core'),
    metricSlot('ports', 'ports.count', '端口', 'PRT', 'network', 'core'),
    metricSlot('jitter', 'net.jitter', '抖动', 'JITT', 'network', 'latency'),
    metricSlot('battery', 'battery.level', '电量', 'BATT', 'system', 'core'),
    metricSlot('uptime', 'system.uptime', '在线', 'UP', 'system', 'core'),
    bucketSlot('system', 'system', '规则', 'RULE', 'system', 'core'),
  ];
}

/** 12-channel essential preset. */
export function minimalSlots(): SlotBinding[] {
  return [
    metricSlot('cpu', 'cpu.load', 'CPU', 'CPU', 'compute', 'gpu'),
    metricSlot('gpu', 'gpu.load', 'GPU', 'GPU', 'compute', 'mem'),
    metricSlot('mem', 'mem.usedPct', '内存', 'MEM', 'memory', 'disk'),
    metricSlot('disk', 'disk.usedPct', '磁盘', 'DSK', 'storage', 'core'),
    metricSlot('netdown', 'net.down', '下行', 'NET↓', 'network', 'netup'),
    metricSlot('netup', 'net.up', '上行', 'NET↑', 'network', 'latency'),
    metricSlot('latency', 'net.latency', '延迟', 'PING', 'network', 'core'),
    bucketSlot('notify', 'notification', '通知', 'NTFY', 'signal', 'im'),
    bucketSlot('im', 'im', '即时消息', 'IM', 'signal', 'mail'),
    bucketSlot('mail', 'mail', '邮件', 'MAIL', 'signal', 'core'),
    bucketSlot('clip', 'clipboard', '剪贴板', 'CLIP', 'signal', 'core'),
    bucketSlot('media', 'media', '媒体', 'MEDIA', 'ambient', 'core'),
  ];
}

/**
 * 64-channel all-live matrix. Every channel reads a different real measurement:
 * 14 system-wide metrics + 16 logical processor loads + 34 CPU-ranked processes.
 * No reserve channels and no generated values — the pack is intended to run
 * with companion.fallbackSimulation = false, so offline slots honestly show "--".
 */
export function realtime64Slots(): SlotBinding[] {
  const out: SlotBinding[] = [];
  const metrics: Array<{ id: string; metric: MetricKey; label: string; short: string; group: string }> = [
    { id: 'cpu', metric: 'cpu.load', label: 'CPU', short: 'CPU', group: 'compute' },
    { id: 'gpu', metric: 'gpu.load', label: 'GPU', short: 'GPU', group: 'compute' },
    { id: 'vram', metric: 'gpu.mem', label: 'VRAM', short: 'VRAM', group: 'memory' },
    { id: 'mem', metric: 'mem.usedPct', label: '内存', short: 'MEM', group: 'memory' },
    { id: 'disk', metric: 'disk.usedPct', label: '磁盘', short: 'DSK', group: 'storage' },
    { id: 'diskread', metric: 'disk.read', label: 'R-IO', short: 'R-IO', group: 'storage' },
    { id: 'diskwrite', metric: 'disk.write', label: 'W-IO', short: 'W-IO', group: 'storage' },
    { id: 'netdown', metric: 'net.down', label: '下行', short: 'NET↓', group: 'network' },
    { id: 'netup', metric: 'net.up', label: '上行', short: 'NET↑', group: 'network' },
    { id: 'latency', metric: 'net.latency', label: '延迟', short: 'PING', group: 'network' },
    { id: 'jitter', metric: 'net.jitter', label: '抖动', short: 'JITT', group: 'network' },
    { id: 'proc', metric: 'proc.count', label: '进程', short: 'PRC', group: 'system' },
    { id: 'ports', metric: 'ports.count', label: '端口', short: 'PRT', group: 'system' },
    { id: 'uptime', metric: 'system.uptime', label: '在线', short: 'UP', group: 'system' },
  ];
  metrics.forEach((m, i) => {
    const next = i + 1 < metrics.length ? metrics[i + 1].id : 'core-01';
    out.push(metricSlot(m.id, m.metric, m.label, m.short, m.group, next));
  });
  for (let i = 1; i <= 16; i++) {
    const n = String(i).padStart(2, '0');
    out.push(seed({
      id: `core-${n}`,
      label: `CORE ${n}`,
      short: `C${n}`,
      sourceType: 'core',
      coreIndex: i,
      group: 'compute',
      flowTarget: i < 16 ? `core-${String(i + 1).padStart(2, '0')}` : 'core',
    }));
  }
  for (let i = 1; i <= 34; i++) {
    const n = String(i).padStart(2, '0');
    out.push(seed({
      id: `rank-${n}`,
      label: `RANK ${n}`,
      short: `P${n}`,
      sourceType: 'cpuRank',
      processRank: i,
      group: 'system',
      flowTarget: i < 34 ? `rank-${String(i + 1).padStart(2, '0')}` : 'core',
    }));
  }
  return out;
}

export const SLOT_PRESETS: Record<SlotPresetId, () => SlotBinding[]> = {
  telemetry: telemetrySlots,
  signal: signalSlots,
  minimal: minimalSlots,
  realtime64: realtime64Slots,
};

export function makeReserveSlot(index: number): SlotBinding {
  const n = String(index + 1).padStart(2, '0');
  return seed({
    id: `aux-${n}`,
    label: `AUX ${n}`,
    short: 'AUX',
    sourceType: 'bucket',
    bucket: 'reserve',
    group: 'system',
    flowTarget: 'core',
  });
}

/** Extends the slot array with deterministic reserve slots so sectorCount can be shown. */
export function ensureSlotCapacity(slots: SlotBinding[], count: number): SlotBinding[] {
  const out = slots.slice();
  const usedIds = new Set(out.map((s) => s.id));
  let n = out.length + 1;
  while (out.length < count) {
    let candidate = makeReserveSlot(out.length);
    while (usedIds.has(candidate.id)) {
      n += 1;
      candidate = makeReserveSlot(n - 1);
    }
    usedIds.add(candidate.id);
    out.push(candidate);
  }
  return out;
}

export function defaultTriggers(): Trigger[] {
  return [
    {
      id: 'rule-cpu',
      name: '处理器负载越限',
      enabled: true,
      when: { type: 'metric', metric: 'cpu.load', op: 'gt', value: 85, forMs: 1200 },
      target: 'auto',
      then: { pulse: 0.85, elevate: 0.55, holdMs: 6000, pinMs: 6000, alert: 'warning' },
      cooldownMs: 15000,
    },
    {
      id: 'rule-gpu',
      name: '图形负载越限',
      enabled: true,
      when: { type: 'metric', metric: 'gpu.load', op: 'gt', value: 90, forMs: 1500 },
      target: 'auto',
      then: { pulse: 0.8, elevate: 0.5, holdMs: 5000, pinMs: 5000, alert: 'warning' },
      cooldownMs: 15000,
    },
    {
      id: 'rule-latency',
      name: '网络延迟尖峰',
      enabled: true,
      when: { type: 'metric', metric: 'net.latency', op: 'gt', value: 150, forMs: 2000 },
      target: 'auto',
      then: { pulse: 0.7, elevate: 0.45, holdMs: 5000, pinMs: 0, alert: 'notice' },
      cooldownMs: 20000,
    },
    {
      id: 'rule-keywords',
      name: '关键告警关键词',
      enabled: true,
      when: { type: 'event', field: 'text', op: 'contains', value: '宕机, 紧急, 失败, Critical, Outage' },
      target: 'auto',
      then: { pulse: 1, elevate: 0.8, holdMs: 6000, pinMs: 9000, alert: 'critical' },
      cooldownMs: 3500,
    },
  ];
}

export function defaultAppearance(): AppearanceConfig {
  return {
    skin: 'orbital',
    theme: 'silver',
    architecture: 'orbital',
    colors: { ...PALETTES.silver },
    fonts: { display: 'Rajdhani', mono: 'JetBrains Mono', scale: 1 },
    ring: {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      rotationSpeed: 0.35,
      rotationDirection: 'ccw',
      slotCount: 24,
      matrixDensity: 1,
      filamentDensity: 1,
      showLabels: true,
    },
    material: { scanlines: 0.16, grain: 0.06, vignette: 0.65, frost: 0.55 },
    motion: { level: 'full', performanceTier: 'balanced', audioReactivity: 1 },
    modules: {
      leftRail: true,
      rightRail: true,
      processes: true,
      network: true,
      events: true,
      media: true,
      clock: true,
      footer: true,
    },
  };
}

export function createDefaultConfig(): HudConfig {
  return {
    version: 1,
    meta: {
      name: 'CLT // ORBITAL — Live HUD',
      description: '银白科幻圆环 · 条形码矩阵槽位 · 内环光丝流转 · 本地优先系统遥测',
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    appearance: defaultAppearance(),
    slots: telemetrySlots(),
    privacy: {
      maskNotifications: 'partial',
      maskClipboard: true,
      maskAccount: true,
      blurSensitive: true,
      blacklistApps: ['1Password', 'KeePassXC', 'Bitwarden'],
      redactKeywords: [],
    },
    triggers: defaultTriggers(),
    quietHours: { enabled: false, start: '23:00', end: '07:00' },
    aggregator: {
      windowSec: 5,
      uiThrottleMs: 250,
      ringSizePerSlot: 96,
      criticalFloor: true,
    },
    companion: { enabled: false, port: 17890, token: '', fallbackSimulation: true },
  };
}

/** Deep clone that works for the JSON-shaped config only. */
export function cloneConfig<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

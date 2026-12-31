import type {
  BucketKey,
  HudEvent,
  Language,
  MetricKey,
  TelemetrySnapshot,
} from './types';
import { createT } from './i18n';
import { getTranslatedPack, SUPPORTED_LANGUAGES } from './locales';

interface BiText {
  en: string;
  zh: string;
}

export interface MetricDef {
  key: MetricKey;
  short: string;
  label: Record<Language, string>;
  unit: '%' | '°C' | 'B/s' | 'ms' | 'n' | 'time';
  group: 'compute' | 'memory' | 'io' | 'network' | 'system';
  hint: Record<Language, string>;
}

type MetricSourceDef = Omit<MetricDef, 'label' | 'hint'> & { label: BiText; hint: BiText };

const METRIC_SOURCE: MetricSourceDef[] = [
  { key: 'cpu.load', short: 'CPU', label: { zh: '处理器负载', en: 'CPU load' }, unit: '%', group: 'compute', hint: { zh: '全部逻辑核心的即时占用率', en: 'Instantaneous load across all logical cores' } },
  { key: 'cpu.temp', short: 'TEMP', label: { zh: '处理器温度', en: 'CPU temperature' }, unit: '°C', group: 'compute', hint: { zh: '优先读取 ACPI 热区 / 硬件传感器', en: 'ACPI thermal zone / hardware sensor' } },
  { key: 'gpu.load', short: 'GPU', label: { zh: '图形负载', en: 'GPU load' }, unit: '%', group: 'compute', hint: { zh: '所有 GPU 引擎中的最高利用率', en: 'Highest GPU engine utilization' } },
  { key: 'gpu.temp', short: 'GTMP', label: { zh: '显卡温度', en: 'GPU temperature' }, unit: '°C', group: 'compute', hint: { zh: 'Windows 未暴露时显示 --', en: 'Shows -- when not exposed by Windows' } },
  { key: 'gpu.mem', short: 'VRAM', label: { zh: '显存占用', en: 'GPU memory' }, unit: '%', group: 'memory', hint: { zh: '独立显存占用比例', en: 'Dedicated VRAM usage percentage' } },
  { key: 'mem.usedPct', short: 'MEM', label: { zh: '物理内存', en: 'Memory' }, unit: '%', group: 'memory', hint: { zh: '已用物理内存比例', en: 'Used physical memory percentage' } },
  { key: 'disk.usedPct', short: 'DISK', label: { zh: '系统盘容量', en: 'System disk' }, unit: '%', group: 'io', hint: { zh: '系统盘已用容量比例', en: 'Used space on the system volume' } },
  { key: 'disk.read', short: 'R-IO', label: { zh: '磁盘读取', en: 'Disk read' }, unit: 'B/s', group: 'io', hint: { zh: '系统盘即时读取速率', en: 'Instantaneous system disk read rate' } },
  { key: 'disk.write', short: 'W-IO', label: { zh: '磁盘写入', en: 'Disk write' }, unit: 'B/s', group: 'io', hint: { zh: '系统盘即时写入速率', en: 'Instantaneous system disk write rate' } },
  { key: 'net.down', short: 'NET↓', label: { zh: '网络下行', en: 'Downlink' }, unit: 'B/s', group: 'network', hint: { zh: '默认网卡的即时下载速率', en: 'Live download rate on the default interface' } },
  { key: 'net.up', short: 'NET↑', label: { zh: '网络上行', en: 'Uplink' }, unit: 'B/s', group: 'network', hint: { zh: '默认网卡的即时上传速率', en: 'Live upload rate on the default interface' } },
  { key: 'net.latency', short: 'PING', label: { zh: '网络延迟', en: 'Latency' }, unit: 'ms', group: 'network', hint: { zh: '到公共探针的 ICMP 往返时间', en: 'ICMP round trip to a public probe' } },
  { key: 'net.jitter', short: 'JIT', label: { zh: '网络抖动', en: 'Jitter' }, unit: 'ms', group: 'network', hint: { zh: '最近延迟采样的滑动标准差', en: 'Rolling standard deviation of recent latency' } },
  { key: 'battery.level', short: 'PWR', label: { zh: '电池电量', en: 'Battery' }, unit: '%', group: 'system', hint: { zh: '无电池设备时显示 AC', en: 'Shows AC on devices without a battery' } },
  { key: 'proc.count', short: 'PROC', label: { zh: '进程总数', en: 'Processes' }, unit: 'n', group: 'system', hint: { zh: '系统当前进程数量', en: 'Current number of processes' } },
  { key: 'ports.count', short: 'PORT', label: { zh: '活动端口', en: 'Open ports' }, unit: 'n', group: 'network', hint: { zh: '本地去重后的监听 / 已连接端口数', en: 'Unique local listening / established ports' } },
  { key: 'system.uptime', short: 'UP', label: { zh: '系统运行时间', en: 'Uptime' }, unit: 'time', group: 'system', hint: { zh: '本次开机以来经过的时间', en: 'Time since the last boot' } },
];

function expandMetricText(
  key: MetricKey,
  field: 'label' | 'hint',
  base: BiText,
): Record<Language, string> {
  const out = {} as Record<Language, string>;
  for (const lang of SUPPORTED_LANGUAGES) {
    out[lang] = lang === 'zh'
      ? base.zh
      : lang === 'en'
        ? base.en
        : getTranslatedPack(lang)?.metrics[key]?.[field] ?? base.en;
  }
  return out;
}

export const METRIC_DEFS: MetricDef[] = METRIC_SOURCE.map((def) => ({
  ...def,
  label: expandMetricText(def.key, 'label', def.label),
  hint: expandMetricText(def.key, 'hint', def.hint),
}));

export const METRIC_BY_KEY: Record<MetricKey, MetricDef> = Object.fromEntries(
  METRIC_DEFS.map((d) => [d.key, d]),
) as Record<MetricKey, MetricDef>;

export const METRIC_KEYS = METRIC_DEFS.map((d) => d.key);

export interface BucketDef {
  key: BucketKey;
  code: string;
  label: Record<Language, string>;
  group: string;
}

type BucketSourceDef = Omit<BucketDef, 'label'> & { label: BiText };

const BUCKET_SOURCE: BucketSourceDef[] = [
  { key: 'notification', code: 'NT', label: { zh: '系统通知', en: 'Notifications' }, group: 'signal' },
  { key: 'im', code: 'IM', label: { zh: '即时消息', en: 'Messaging' }, group: 'signal' },
  { key: 'mail', code: 'ML', label: { zh: '邮件', en: 'Mail' }, group: 'signal' },
  { key: 'calendar', code: 'CAL', label: { zh: '日历提醒', en: 'Calendar' }, group: 'signal' },
  { key: 'clipboard', code: 'CLP', label: { zh: '剪贴板摘要', en: 'Clipboard' }, group: 'signal' },
  { key: 'task', code: 'TSK', label: { zh: '任务状态', en: 'Tasks' }, group: 'work' },
  { key: 'download', code: 'DL', label: { zh: '下载完成', en: 'Downloads' }, group: 'work' },
  { key: 'build', code: 'BLD', label: { zh: '编译 / 构建', en: 'Builds' }, group: 'work' },
  { key: 'security', code: 'SEC', label: { zh: '安全告警', en: 'Security' }, group: 'signal' },
  { key: 'media', code: 'MED', label: { zh: '媒体播放', en: 'Media' }, group: 'ambient' },
  { key: 'system', code: 'SYS', label: { zh: '规则告警', en: 'Rule alerts' }, group: 'system' },
  { key: 'reserve', code: 'AUX', label: { zh: '预留通道', en: 'Reserve' }, group: 'system' },
];

function expandBucketLabel(key: BucketKey, base: BiText): Record<Language, string> {
  const out = {} as Record<Language, string>;
  for (const lang of SUPPORTED_LANGUAGES) {
    out[lang] = lang === 'zh'
      ? base.zh
      : lang === 'en'
        ? base.en
        : getTranslatedPack(lang)?.buckets[key] ?? base.en;
  }
  return out;
}

export const BUCKET_DEFS: BucketDef[] = BUCKET_SOURCE.map(({ label, ...rest }) => ({
  ...rest,
  label: expandBucketLabel(rest.key, label),
}));

export const BUCKET_BY_KEY: Record<BucketKey, BucketDef> = Object.fromEntries(
  BUCKET_DEFS.map((d) => [d.key, d]),
) as Record<BucketKey, BucketDef>;

export const BUCKET_KEYS = BUCKET_DEFS.map((d) => d.key);
export const EVENT_BUCKETS = BUCKET_KEYS.filter((b) => b !== 'reserve' && b !== 'system');

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function metricValue(key: MetricKey, snapshot: TelemetrySnapshot): number | null {
  const m = snapshot.metrics;
  switch (key) {
    case 'cpu.load': return m.cpuLoad;
    case 'cpu.temp': return m.cpuTemp;
    case 'gpu.load': return m.gpuLoad;
    case 'gpu.temp': return m.gpuTemp;
    case 'gpu.mem': return m.gpuVramUsedPct;
    case 'mem.usedPct': return m.memUsedPct;
    case 'disk.usedPct': return m.diskUsedPct;
    case 'disk.read': return m.diskReadBps;
    case 'disk.write': return m.diskWriteBps;
    case 'net.down': return m.netDownBps;
    case 'net.up': return m.netUpBps;
    case 'net.latency': return m.netLatencyMs;
    case 'net.jitter': return m.netJitterMs;
    case 'battery.level': return m.batteryPct;
    case 'proc.count': return m.processCount;
    case 'ports.count': return m.portCount;
    case 'system.uptime': return snapshot.host.uptimeSec;
    default: return null;
  }
}

export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  const decimals = i === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? Math.min(1, digits) : digits;
  return `${value.toFixed(decimals)} ${units[i]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(Math.max(0, bytesPerSec))}/s`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${String(h).padStart(2, '0')}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}

export function formatMetric(key: MetricKey, snapshot: TelemetrySnapshot, lang: Language = 'zh'): string {
  const v = metricValue(key, snapshot);
  if (v === null || !Number.isFinite(v)) {
    if (key === 'battery.level') return createT(lang)('ac_power');
    return '--';
  }
  switch (key) {
    case 'cpu.load':
    case 'gpu.load':
    case 'mem.usedPct':
    case 'disk.usedPct':
    case 'gpu.mem':
    case 'battery.level':
      return `${Math.round(v)}%`;
    case 'cpu.temp':
    case 'gpu.temp':
      return v <= 0 ? '--' : `${v.toFixed(0)}°`;
    case 'disk.read':
    case 'disk.write':
    case 'net.down':
    case 'net.up':
      return formatRate(v);
    case 'net.latency':
    case 'net.jitter':
      return `${Math.round(v)} ms`;
    case 'proc.count':
    case 'ports.count':
      return `${Math.round(v)}`;
    case 'system.uptime':
      return formatDuration(v);
    default:
      return String(v);
  }
}

/** Short, slot-friendly reading used by the ring labels. */
export function formatMetricCompact(key: MetricKey, snapshot: TelemetrySnapshot): string {
  const v = metricValue(key, snapshot);
  if (v === null || !Number.isFinite(v) || (v <= 0 && (key === 'cpu.temp' || key === 'gpu.temp'))) return '--';
  switch (key) {
    case 'cpu.load':
    case 'gpu.load':
    case 'mem.usedPct':
    case 'disk.usedPct':
    case 'gpu.mem':
    case 'battery.level':
      return `${Math.round(v)}%`;
    case 'cpu.temp':
    case 'gpu.temp':
      return `${Math.round(v)}°`;
    case 'disk.read':
    case 'disk.write':
    case 'net.down':
    case 'net.up': {
      if (v < 1024) return `${Math.round(v)}B`;
      if (v < 1024 * 1024) return `${Math.round(v / 1024)}K`;
      if (v < 1024 * 1024 * 1024) return `${(v / 1048576).toFixed(v >= 104857600 ? 0 : 1)}M`;
      return `${(v / 1073741824).toFixed(1)}G`;
    }
    case 'net.latency':
    case 'net.jitter':
      return `${Math.round(v)}ms`;
    case 'proc.count':
    case 'ports.count':
      return `${Math.round(v)}`;
    case 'system.uptime': {
      const hours = Math.floor(v / 3600);
      return hours >= 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
    }
    default:
      return '--';
  }
}

/** 0..1 activity level driving barcode heights, glow and filament flow. */
export function normalizeMetric(key: MetricKey, snapshot: TelemetrySnapshot): number {
  const v = metricValue(key, snapshot);
  if (v === null || !Number.isFinite(v)) return 0;
  switch (key) {
    case 'cpu.load':
    case 'gpu.load':
    case 'mem.usedPct':
    case 'disk.usedPct':
    case 'gpu.mem':
      return clamp(v / 100, 0, 1);
    case 'cpu.temp':
    case 'gpu.temp':
      return clamp((v - 30) / 65, 0, 1);
    case 'disk.read':
    case 'disk.write':
      return clamp(Math.log10(1 + v / 65536) / Math.log10(1 + 400 * 1024 * 1024 / 65536), 0, 1);
    case 'net.down':
    case 'net.up':
      return clamp(Math.log10(1 + v / 16384) / Math.log10(1 + 80 * 1024 * 1024 / 16384), 0, 1);
    case 'net.latency':
      return clamp((v - 8) / 240, 0, 1);
    case 'net.jitter':
      return clamp(v / 60, 0, 1);
    case 'battery.level':
      return clamp(1 - v / 100, 0, 1) * 0.8;
    case 'proc.count':
      return clamp((v - 80) / 420, 0.08, 1);
    case 'ports.count':
      return clamp(v / 60, 0.05, 1);
    case 'system.uptime':
      return 0.12;
    default:
      return 0;
  }
}

export function isAlertMetric(key: MetricKey, snapshot: TelemetrySnapshot): boolean {
  const v = metricValue(key, snapshot);
  if (v === null) return false;
  switch (key) {
    case 'cpu.load':
    case 'gpu.load':
    case 'gpu.mem':
      return v >= 90;
    case 'cpu.temp':
    case 'gpu.temp':
      return v >= 88;
    case 'mem.usedPct':
      return v >= 93;
    case 'disk.usedPct':
      return v >= 95;
    case 'net.latency':
      return v >= 180;
    case 'battery.level':
      return v <= 15;
    default:
      return false;
  }
}

export function eventText(ev: HudEvent): string {
  return `${ev.app} ${ev.title} ${ev.body}`;
}

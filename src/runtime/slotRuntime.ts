import type { BucketKey, ColorRole, MetricKey, SlotBinding, SlotSourceType } from '../shared/types';

/**
 * Mutable per-sector runtime state shared between the business engine (targets)
 * and the canvas renderer (damped visual values). Allocated only when the
 * resolved configuration changes — never per frame.
 */
export interface SlotRuntime {
  binding: SlotBinding;
  index: number;
  /** Display strings after language localisation (user renames are preserved). */
  label: string;
  short: string;
  value: string;
  compactValue: string;
  /** Smoothed 0..1 activity level; damping is done in the renderer per drawn frame. */
  activity: number;
  targetActivity: number;
  eventRate: number;
  unread: number;
  muted: boolean;
  /** Intrinsic alert from telemetry thresholds (before transient rule alerts). */
  baseAlert: boolean;
  alert: boolean;
  alertUntil: number;
  /** Pulse energy set by events/rules, exponentially decayed by the renderer. */
  pulse: number;
  pulseStartedAt: number;
  /** Elevated until this timestamp (rule hold). */
  hotUntil: number;
  hotBoost: number;
  /** Smoothed elevation 0..1. */
  elevate: number;
  targetElevate: number;
  lastEventAt: number;
  colorRole: Exclude<ColorRole, 'auto'>;
  source: SlotSourceView;
}

export type SlotSourceView =
  | { type: 'metric'; metric: MetricKey }
  | { type: 'bucket'; bucket: BucketKey; keywords: string[]; regex: string }
  | { type: 'process'; processName: string }
  | { type: 'core'; coreIndex: number }
  | { type: 'cpuRank'; processRank: number };

export function bindingSourceView(b: SlotBinding): SlotSourceView {
  const type: SlotSourceType = b.sourceType;
  if (type === 'metric') return { type, metric: b.metric ?? 'cpu.load' };
  if (type === 'bucket') return { type, bucket: b.bucket ?? 'reserve', keywords: b.keywords, regex: b.regex };
  if (type === 'process') return { type, processName: b.processName ?? '' };
  if (type === 'core') return { type, coreIndex: b.coreIndex ?? 1 };
  return { type, processRank: b.processRank ?? 1 };
}

export function createSlotRuntime(binding: SlotBinding, index: number): SlotRuntime {
  return {
    binding,
    index,
    label: binding.label,
    short: binding.short,
    value: '--',
    compactValue: '--',
    activity: 0,
    targetActivity: 0,
    eventRate: 0,
    unread: 0,
    muted: false,
    baseAlert: false,
    alert: false,
    alertUntil: 0,
    pulse: 0,
    pulseStartedAt: 0,
    hotUntil: 0,
    hotBoost: 0,
    elevate: 0,
    targetElevate: 0,
    lastEventAt: 0,
    colorRole: binding.colorOverride === 'auto' ? 'primary' : binding.colorOverride,
    source: bindingSourceView(binding),
  };
}

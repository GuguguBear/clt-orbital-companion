import type { SlotBinding } from './types';

/** Maximum logical processors a single telemetry snapshot carries. */
export const MAX_CORE_SOURCES = 64;
/** Maximum live CPU-ranked process rows a single telemetry snapshot carries. */
export const MAX_PROCESS_RANKS = 40;

export type SourceIdentitySlot = Pick<
  SlotBinding,
  'sourceType' | 'metric' | 'bucket' | 'processName' | 'coreIndex' | 'processRank' | 'keywords' | 'regex'
>;

/**
 * Stable identity of the real telemetry channel a slot reads. Two slots with
 * the same identity would chart the exact same measurement, which is what the
 * 64-channel live matrix is designed to avoid.
 */
export function slotSourceIdentity(slot: SourceIdentitySlot): string {
  switch (slot.sourceType) {
    case 'metric':
      return `metric:${slot.metric ?? ''}`;
    case 'bucket':
      return `bucket:${slot.bucket ?? ''}|${(slot.keywords ?? []).join('\u0001')}|${slot.regex ?? ''}`;
    case 'process':
      return `process:${(slot.processName ?? '').toLowerCase().replace(/\.exe$/i, '')}`;
    case 'core':
      return `core:${slot.coreIndex ?? ''}`;
    case 'cpuRank':
      return `cpuRank:${slot.processRank ?? ''}`;
    default:
      return `unknown:${String(slot.sourceType)}`;
  }
}

/** Number of distinct real sources across the given slot bindings. */
export function uniqueSlotSourceCount(slots: readonly SourceIdentitySlot[]): number {
  return new Set(slots.map(slotSourceIdentity)).size;
}

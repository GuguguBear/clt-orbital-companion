import type { BucketKey, HudEvent, SlotBinding, SlotSourceType } from '../shared/types';

/**
 * Bounded per-bucket ring buffers + a capped global feed.
 * Raw events live only in memory on this machine; displays always pass through
 * shared/privacy.ts before text reaches the DOM.
 */
export class EventStore {
  private buckets = new Map<BucketKey, HudEvent[]>();
  private recent: HudEvent[] = [];
  private ringSize: number;
  private globalCap = 640;
  private evicted = 0;

  constructor(ringSize = 96) {
    this.ringSize = Math.max(16, Math.min(512, ringSize));
  }

  configure(ringSize: number): void {
    this.ringSize = Math.max(16, Math.min(512, ringSize));
    this.compactAgainstBuckets();
    while (this.recent.length > this.globalCap) this.recent.pop();
  }

  add(ev: HudEvent): void {
    let bucket = this.buckets.get(ev.bucket);
    if (!bucket) {
      bucket = [];
      this.buckets.set(ev.bucket, bucket);
    }
    bucket.unshift(ev);
    if (bucket.length > this.ringSize) {
      const removed = bucket.splice(this.ringSize);
      const removedIds = new Set(removed.map((e) => e.id));
      this.recent = this.recent.filter((e) => !removedIds.has(e.id));
      this.evicted += removed.length;
    }
    this.recent.unshift(ev);
    while (this.recent.length > this.globalCap) {
      const dropped = this.recent.pop();
      if (dropped) {
        const b = this.buckets.get(dropped.bucket);
        if (b) {
          const idx = b.indexOf(dropped);
          if (idx >= 0) b.splice(idx, 1);
        }
      }
      this.evicted += 1;
    }
    this.recent.sort((a, b) => b.ts - a.ts);
  }

  private compactAgainstBuckets(): void {
    const kept = new Set<string>();
    for (const [key, bucket] of this.buckets) {
      if (bucket.length > this.ringSize) {
        this.evicted += bucket.length - this.ringSize;
        bucket.splice(this.ringSize);
      }
      for (const ev of bucket) kept.add(ev.id);
    }
    this.recent = this.recent.filter((ev) => kept.has(ev.id));
  }

  find(id: string): HudEvent | undefined {
    return this.recent.find((e) => e.id === id);
  }

  update(id: string, patch: Partial<HudEvent>): HudEvent | undefined {
    const ev = this.find(id);
    if (ev) Object.assign(ev, patch);
    return ev;
  }

  /** Remove events matching a predicate (used when the app blacklist changes). */
  removeWhere(predicate: (ev: HudEvent) => boolean): number {
    let removed = 0;
    for (const [key, bucket] of this.buckets) {
      const next = bucket.filter((ev) => !predicate(ev));
      removed += bucket.length - next.length;
      if (next.length) this.buckets.set(key, next);
      else this.buckets.delete(key);
    }
    if (removed) {
      const kept = new Set<string>();
      for (const bucket of this.buckets.values()) for (const ev of bucket) kept.add(ev.id);
      this.recent = this.recent.filter((ev) => kept.has(ev.id));
    }
    return removed;
  }

  all(): readonly HudEvent[] {
    return this.recent;
  }

  byBucket(bucket: BucketKey): readonly HudEvent[] {
    return this.buckets.get(bucket) ?? EMPTY;
  }

  clear(): void {
    this.buckets.clear();
    this.recent = [];
    this.evicted = 0;
  }

  stats(): { total: number; evicted: number; buckets: number } {
    return { total: this.recent.length, evicted: this.evicted, buckets: this.buckets.size };
  }
}

const EMPTY: readonly HudEvent[] = [];

/** Event ↔ slot mapping. Bucket slots use bucket + optional keywords/regex. */
export type SlotMatchView = Pick<SlotBinding, 'id' | 'sourceType' | 'enabled'> &
  Partial<Pick<SlotBinding, 'bucket' | 'processName' | 'keywords' | 'regex'>>;

export function eventMatchesSlot(ev: HudEvent, slot: SlotMatchView): boolean {
  if (!slot.enabled) return false;
  if (ev.slotId === slot.id) return true;
  if (slot.sourceType === 'bucket') {
    if (ev.bucket !== slot.bucket) return false;
    const text = `${ev.app} ${ev.title} ${ev.body}`;
    if (slot.keywords?.length && !slot.keywords.some((k) => k.trim() && text.toLowerCase().includes(k.trim().toLowerCase()))) return false;
    if (slot.regex) {
      try {
        if (!new RegExp(slot.regex, 'i').test(text)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  if (slot.sourceType === 'process' && slot.processName) {
    const wanted = slot.processName.toLowerCase().replace(/\.exe$/i, '');
    return ev.app.toLowerCase().replace(/\.exe$/i, '') === wanted;
  }
  return false;
}

/** Timestamps within the sliding window, newest first. */
export function countRecent(events: readonly HudEvent[], now: number, windowMs: number): number {
  let count = 0;
  for (const ev of events) {
    if (now - ev.ts <= windowMs) count += 1;
    else break;
  }
  return count;
}

/** Parse comma-separated keyword lists used by event triggers and slot mappings. */
export function parseKeywordList(value: string): string[] {
  return value
    .split(/[,，、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

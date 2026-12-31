import { formatMetric, METRIC_BY_KEY, normalizeMetric, metricValue as readMetric } from '../shared/metrics';
import { createT } from '../shared/i18n';
import { parseKeywordList } from './eventStore';
import type {
  EventCondition,
  HudEvent,
  Language,
  MetricCondition,
  TelemetrySnapshot,
  Trigger,
  TriggerEffects,
} from '../shared/types';

export interface TriggerFire {
  trigger: Trigger;
  ts: number;
  effects: TriggerEffects;
  /** Present for event-triggered rules; the engine mutates this event (severity/pin). */
  event?: HudEvent;
  /** Human readable detail for metric-generated rule alerts. */
  detail?: string;
  metricValue?: number;
}

interface TriggerState {
  sinceTrue: number | null;
  lastFired: number;
  count: number;
}

export interface TriggerStat {
  count: number;
  lastFired: number;
  armed: boolean;
}

const OP_TEXT: Record<string, string> = { gt: '>', gte: '≥', lt: '<', lte: '≤' };

function compare(value: number, op: MetricCondition['op'], threshold: number): boolean {
  switch (op) {
    case 'gt': return value > threshold;
    case 'gte': return value >= threshold;
    case 'lt': return value < threshold;
    case 'lte': return value <= threshold;
    default: return false;
  }
}

function fieldText(ev: HudEvent, field: EventCondition['field']): string {
  switch (field) {
    case 'app': return ev.app;
    case 'title': return ev.title;
    case 'body': return ev.body;
    case 'bucket': return ev.bucket;
    case 'text':
    default: return `${ev.app} ${ev.title} ${ev.body}`;
  }
}

export function eventConditionMatches(when: EventCondition, ev: HudEvent): boolean {
  if (when.bucket && ev.bucket !== when.bucket) return false;
  const haystack = fieldText(ev, when.field);
  const needle = when.value.trim();
  if (!needle) return false;
  switch (when.op) {
    case 'contains': {
      const terms = parseKeywordList(needle);
      const hay = haystack.toLowerCase();
      return terms.some((t) => hay.includes(t.toLowerCase()));
    }
    case 'equals':
      return haystack.trim().toLowerCase() === needle.toLowerCase();
    case 'regex':
      try {
        return new RegExp(needle, 'i').test(haystack);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

/**
 * Evaluates configured metric/event triggers with per-trigger debounce.
 * Runtime state is tiny; no allocations happen outside actual evaluations.
 */
export class TriggerEngine {
  private triggers: Trigger[] = [];
  private states = new Map<string, TriggerState>();

  constructor(triggers: Trigger[] = []) {
    this.setTriggers(triggers);
  }

  setTriggers(triggers: Trigger[]): void {
    const previous = this.states;
    this.triggers = triggers.slice();
    const next = new Map<string, TriggerState>();
    for (const trigger of triggers) {
      const old = previous.get(trigger.id);
      next.set(trigger.id, {
        sinceTrue: old?.sinceTrue ?? null,
        lastFired: old?.lastFired ?? -Infinity,
        count: old?.count ?? 0,
      });
    }
    this.states = next;
  }

  resetRuntime(): void {
    for (const state of this.states.values()) {
      state.sinceTrue = null;
      state.lastFired = -Infinity;
      state.count = 0;
    }
  }

  /** Call on rendered frames while unpaused; returns every trigger that fires at `now`. */
  evaluateMetrics(snapshot: TelemetrySnapshot, nowMs: number, lang: Language): TriggerFire[] {
    const fires: TriggerFire[] = [];
    for (const trigger of this.triggers) {
      if (!trigger.enabled || trigger.when.type !== 'metric') continue;
      const state = this.states.get(trigger.id);
      if (!state) continue;
      const when = trigger.when;
      const value = readMetric(when.metric, snapshot);
      const cond = value !== null && Number.isFinite(value) && compare(value, when.op, when.value);
      if (!cond) {
        state.sinceTrue = null;
        continue;
      }
      if (state.sinceTrue === null) state.sinceTrue = nowMs;
      if (nowMs - state.sinceTrue < when.forMs) continue;
      if (nowMs - state.lastFired < trigger.cooldownMs) continue;
      state.lastFired = nowMs;
      state.count += 1;
      state.sinceTrue = nowMs;
      const def = METRIC_BY_KEY[when.metric];
      const unit = def?.unit === '%' ? '%' : def?.unit === 'ms' ? ' ms' : def?.unit === '°C' ? '°C' : '';
      const reading = `${formatMetric(when.metric, snapshot, lang)} (${OP_TEXT[when.op]} ${when.value}${unit})`;
      fires.push({
        trigger,
        ts: nowMs,
        effects: trigger.then,
        detail: createT(lang)('trigger_metric_detail', {
          label: def?.label[lang] ?? when.metric,
          reading,
        }),
        metricValue: value,
      });
    }
    return fires;
  }

  /** Call once for every newly ingested non-rule event. */
  evaluateEvent(ev: HudEvent, nowMs: number): TriggerFire[] {
    const fires: TriggerFire[] = [];
    for (const trigger of this.triggers) {
      if (!trigger.enabled || trigger.when.type !== 'event') continue;
      if (!eventConditionMatches(trigger.when, ev)) continue;
      const state = this.states.get(trigger.id);
      if (!state) continue;
      if (nowMs - state.lastFired < trigger.cooldownMs) continue;
      state.lastFired = nowMs;
      state.count += 1;
      fires.push({
        trigger,
        ts: nowMs,
        effects: trigger.then,
        event: ev,
      });
    }
    return fires;
  }

  stats(): Record<string, TriggerStat> {
    const out: Record<string, TriggerStat> = {};
    for (const trigger of this.triggers) {
      const state = this.states.get(trigger.id);
      out[trigger.id] = {
        count: state?.count ?? 0,
        lastFired: state?.lastFired ?? -Infinity,
        armed: trigger.enabled,
      };
    }
    return out;
  }
}

/** Extracts comma-separated keywords from event conditions (used for slot auto-targeting). */
export function conditionKeywords(condition: EventCondition): string[] {
  return condition.op === 'contains' ? parseKeywordList(condition.value) : [];
}

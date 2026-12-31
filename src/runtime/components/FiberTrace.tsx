import type { TFunc } from '../../shared/i18n';
import type { Trigger } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { eventConditionMatches } from '../triggerEngine';
import { eventMatchesSlot } from '../eventStore';
import type { UiSlot, UiState } from '../uiState';

/**
 * Opt-in signal topography for the FIBER FIELD theme. It is a read-only view of
 * real configuration data: the slot's actual source, configured filter, sector,
 * flow target and the enabled rules that can target this sector. Event chips
 * only light up when the newest event in the drawer matches that rule condition.
 */
export function FiberTrace({ slot, ui, engine, t }: { slot: UiSlot; ui: UiState; engine: HudEngine; t: TFunc }) {
  const binding = ui.config.slots.find((item) => item.id === slot.id);
  const last = ui.drawerEvents[0];
  const stats = engine.triggerStats();
  const relevant = ui.config.triggers.filter((trigger) => {
    if (!trigger.enabled) return false;
    if (trigger.target === slot.id) return true;
    if (trigger.target !== 'auto') return false;
    if (trigger.when.type === 'metric') return slot.sourceType === 'metric' && slot.sourceKey === trigger.when.metric;
    return Boolean(last && binding && eventMatchesSlot(last, binding) && eventConditionMatches(trigger.when, last));
  });
  const shown = relevant.slice(0, 3);
  const filter = slot.sourceType === 'bucket'
    ? [slot.keywords.join(' / '), slot.regex ? `/${slot.regex}/` : ''].filter(Boolean).join(' · ') || 'ANY'
    : slot.sourceType === 'process'
      ? 'CPU'
      : slot.sourceKey;
  const matchesLast = (trigger: Trigger): boolean => Boolean(
    last && trigger.when.type === 'event' && eventConditionMatches(trigger.when, last),
  );

  return (
    <section class="fiber-trace" aria-label={`${slot.label} ${t('drawer_flow')}`}>
      <header class="fiber-trace-head">
        <span>TRACE // {slot.code}</span>
        <span><b>{relevant.length}</b> {relevant.length === 1 ? 'RULE' : 'RULES'}</span>
      </header>
      <div class="fiber-trace-map">
        <svg viewBox="0 0 320 60" preserveAspectRatio="none" aria-hidden="true">
          <path d="M40 30 C70 7 89 7 120 30" />
          <path d="M120 30 C151 7 171 7 200 30" />
          <path d="M200 30 C229 12 252 14 280 30" />
          <path class="ft-arc-soft" d="M40 30 C118 56 202 56 280 30" />
        </svg>
        <div class="ft-node">
          <span class="ft-k">SOURCE</span>
          <span class="ft-v" title={slot.sourceLabel}>{slot.sourceLabel}</span>
        </div>
        <div class="ft-node">
          <span class="ft-k">FILTER</span>
          <span class="ft-v" title={filter}>{filter}</span>
        </div>
        <div class="ft-node">
          <span class="ft-k">SECTOR</span>
          <span class="ft-v" title={slot.label}>{slot.code} {slot.label}</span>
        </div>
        <div class="ft-node">
          <span class="ft-k">ROUTE</span>
          <span class="ft-v" title={slot.flowLabel}>{slot.flowLabel}</span>
        </div>
      </div>
      <div class="fiber-trace-rules">
        <span class="ft-rules-k">RULE MATCH</span>
        {shown.length ? shown.map((trigger) => (
          <span
            key={trigger.id}
            class={`ft-rule ${matchesLast(trigger) ? 'is-match' : ''}`}
            title={`${trigger.name} · ${stats[trigger.id]?.count ?? 0} fires`}
          >
            <i />
            <span>{trigger.name}</span>
            <em>{stats[trigger.id]?.count ?? 0}</em>
          </span>
        )) : <span class="ft-rule is-empty">NONE</span>}
        {relevant.length > shown.length ? <span class="ft-rule">+{relevant.length - shown.length}</span> : null}
      </div>
    </section>
  );
}

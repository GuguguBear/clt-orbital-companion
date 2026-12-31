import { useEffect, useState } from 'preact/hooks';
import type { TFunc } from '../../shared/i18n';
import { BUCKET_BY_KEY } from '../../shared/metrics';
import type { HudEvent } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { useSmoothScale, useSmoothText } from '../liveBindings';
import type { UiSlot, UiState } from '../uiState';
import {
  countdownText,
  eventOriginKey,
  eventTimeText,
  resolveEventView,
  severityKey,
} from '../uiFormat';
import { Icon } from '../../ui/Icon';
import { FiberTrace } from './FiberTrace';

const PAGE_SIZE = 4;

export function SectorDrawer({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const slot = ui.drawerSlotId ? ui.slots.find((s) => s.id === ui.drawerSlotId) : undefined;
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(0);
  const slotId = slot?.id ?? null;

  useEffect(() => {
    setFilter('all');
    setPage(0);
  }, [slotId]);

  const readingRef = useSmoothText<HTMLElement>(engine, () => (
    slotId ? engine.getLiveSlotValue(slotId) : '--'
  ));
  const activityRef = useSmoothText<HTMLElement>(engine, () => {
    const activity = slotId ? engine.getLiveSlotActivity(slotId) : 0;
    return `${String(Math.round(activity * 100)).padStart(2, '0')}%`;
  });
  const activityFillRef = useSmoothScale<HTMLElement>(engine, () => {
    const activity = slotId ? engine.getLiveSlotActivity(slotId) : 0;
    return Math.max(0.005, activity);
  });

  if (!slot) return null;

  const all = ui.drawerEvents;
  const unreadCount = all.filter((ev) => !ui.readIds.has(ev.id)).length;
  const list = filter === 'unread' ? all.filter((ev) => !ui.readIds.has(ev.id)) : all;
  const pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, pageCount - 1));
  const pageEvents = list.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const activityPct = Math.round(Math.max(0, Math.min(1, slot.activity + slot.elevate * 0.2)) * 100);
  const isBucket = slot.sourceType === 'bucket';

  return (
    <aside class="clt-drawer" role="dialog" aria-label={`${slot.label} ${t('drawer_stream')}`}>
      <span class="drawer-edge" aria-hidden="true" />
      <header class="drawer-head">
        <div class="drawer-topline">
          <span class="drawer-code">SECTOR {slot.code} <i>//</i> {t('drawer_stream')}</span>
          <button type="button" class="drawer-close" aria-label={t('drawer_close')} title={t('drawer_close')} onClick={() => engine.closeDrawer()}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div class="drawer-title-row">
          <div class="drawer-title-wrap">
            <h2 class="drawer-title">{slot.label}</h2>
            <div class="drawer-source">
              <span>{isBucket ? t('drawer_event_slot') : slot.sourceType === 'process' ? t('drawer_process_slot') : t('drawer_metric_slot')}</span>
              <i>·</i>
              <span>{slot.sourceLabel}</span>
            </div>
          </div>
          <div class="drawer-reading">
            <span>{t('drawer_value')}</span>
            <b title={slot.value} ref={readingRef}>{engine.getLiveSlotValue(slot.id)}</b>
          </div>
        </div>
      </header>

      <div class="drawer-metrics">
        <div class="dm-cell dm-activity">
          <div class="dm-top"><span>{t('drawer_activity')}</span><b ref={activityRef}>{String(activityPct).padStart(2, '0')}%</b></div>
          <div class="meter dm-meter" aria-hidden="true">
            <span class="meter-ticks" />
            <span class="meter-fill" ref={activityFillRef} style={{ transform: `scaleX(${Math.max(0.005, Math.min(1, activityPct / 100))})` }} />
          </div>
        </div>
        <div class="dm-cell">
          <span>{t('drawer_rate')}</span>
          <b>{slot.eventRate.toFixed(1)} <em>/s</em></b>
        </div>
        <div class="dm-cell">
          <span>{t('drawer_flow')}</span>
          <b title={slot.flowLabel}><em>→</em> {slot.flowLabel}</b>
        </div>
      </div>

      {ui.config.appearance.architecture === 'fiber' ? <FiberTrace slot={slot} ui={ui} engine={engine} t={t} /> : null}

      {slot.muted ? (
        <div class="drawer-muted"><Icon name="mute" size={13} /><span>{t('drawer_muted_note')}</span></div>
      ) : null}

      <div class="drawer-filterbar">
        <div class="drawer-filter" role="tablist" aria-label={t('drawer_filter')}>
          <button type="button" role="tab" aria-selected={filter === 'all'} class={filter === 'all' ? 'is-active' : ''} onClick={() => { setFilter('all'); setPage(0); }}>
            {t('drawer_all')} <b>{all.length}</b>
          </button>
          <button type="button" role="tab" aria-selected={filter === 'unread'} class={filter === 'unread' ? 'is-active' : ''} onClick={() => { setFilter('unread'); setPage(0); }}>
            {t('drawer_unread_only')} <b>{unreadCount}</b>
          </button>
        </div>
        <button type="button" class="drawer-readall" disabled={unreadCount === 0} onClick={() => engine.markSlotRead(slot.id)}>
          <Icon name="check" size={13} />
          <span>{t('drawer_read_all')}</span>
        </button>
      </div>

      <div class="drawer-list" aria-live="polite">
        {pageEvents.length ? (
          pageEvents.map((ev) => (
            <DrawerEventCard key={ev.id} ev={ev} slot={slot} ui={ui} t={t} engine={engine} />
          ))
        ) : (
          <div class="drawer-empty">
            <span class="empty-ring is-large" aria-hidden="true" />
            <div class="drawer-empty-title">
              {all.length === 0 ? (isBucket ? t('drawer_no_events') : t('drawer_no_events')) : filter === 'unread' ? t('drawer_no_unread') : t('drawer_no_match')}
            </div>
            <div class="drawer-empty-body">
              {all.length === 0 ? t('drawer_no_events_body') : t('drawer_no_match')}
            </div>
            <div class="drawer-empty-actions">
              <button type="button" class="ev-btn" onClick={() => { void engine.copySlotReading(slot.id); }}>
                <Icon name="copy" size={13} /><span>{t('drawer_copy')} · {t('drawer_value')}</span>
              </button>
              <button type="button" class="ev-btn" onClick={() => engine.toggleMuteSlot(slot.id)}>
                <Icon name={slot.muted ? 'sound' : 'mute'} size={13} /><span>{slot.muted ? t('drawer_unmute') : t('drawer_mute')}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {pageCount > 1 ? (
        <div class="drawer-pager">
          <button type="button" onClick={() => setPage(Math.max(0, safePage - 1))} disabled={safePage <= 0}>
            <Icon name="chevronLeft" size={13} />
            <span>{t('drawer_prev')}</span>
          </button>
          <span class="drawer-page-label">{t('drawer_page', { a: safePage + 1, b: pageCount })}</span>
          <button type="button" onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))} disabled={safePage >= pageCount - 1}>
            <span>{t('drawer_next')}</span>
            <Icon name="chevronRight" size={13} />
          </button>
        </div>
      ) : (
        <div class="drawer-pager is-single"><span class="drawer-count">{t('drawer_events_count', { n: all.length })}</span></div>
      )}

      <footer class="drawer-foot">
        <button type="button" class={`drawer-mute ${slot.muted ? 'is-muted' : ''}`} onClick={() => engine.toggleMuteSlot(slot.id)}>
          <Icon name={slot.muted ? 'sound' : 'mute'} size={14} />
          <span>{slot.muted ? t('drawer_unmute') : t('drawer_mute')}</span>
        </button>
        <span class="drawer-hint"><Icon name="shield" size={12} /> {t('drawer_hint')}</span>
      </footer>
    </aside>
  );
}

function DrawerEventCard({ ev, slot, ui, t, engine }: { ev: HudEvent; slot: UiSlot; ui: UiState; t: TFunc; engine: HudEngine }) {
  const view = resolveEventView(ui, ev);
  const read = ui.readIds.has(ev.id);
  const pinned = Boolean(ev.pinnedUntil && ev.pinnedUntil > ui.now);
  const bucket = BUCKET_BY_KEY[ev.bucket];
  const due = ev.dueAt && ev.dueAt > ui.now ? countdownText(ui.now, ev.dueAt) : null;
  const hiddenLabel = t('content_hidden');
  return (
    <article class={`ev-card sev-${ev.severity} ${read ? 'is-read' : ''} ${pinned ? 'is-pinned' : ''}`}>
      <div class="ev-top">
        <span class="ev-sev"><i />{t(severityKey(ev.severity))}</span>
        <span class="ev-bucket">{bucket?.code ?? 'SIG'} // {bucket?.label[ui.lang] ?? ev.bucket}</span>
        <span class="ev-origin">{t(eventOriginKey(ev.origin))}</span>
        <span class="ev-time">{due ?? eventTimeText(ev.ts)}</span>
      </div>
      <div class="ev-app-row">
        <span class="ev-app">{view.app}</span>
        {!read ? <span class="ev-unread"><i />{t('drawer_unread_dot')}</span> : <span class="ev-readtag"><Icon name="check" size={11} />{t('drawer_read')}</span>}
        {pinned ? <span class="ev-pin">{t('pinned')}</span> : null}
        {view.masked ? <span class="ev-masktag"><Icon name="shield" size={11} />{t('drawer_masked')}</span> : null}
      </div>
      <h3 class="ev-title">{view.hidden ? `${hiddenLabel} · ${view.title}` : view.title}</h3>
      {view.hidden ? (
        <div class="ev-redacted" aria-label={view.body}>
          <span /><span /><span />
          <em>{view.body}</em>
        </div>
      ) : (
        <p class="ev-body">{view.body}</p>
      )}
      {ev.bucket === 'system' && ev.origin === 'rule' ? <div class="ev-rule-note">{t('drawer_rule_note')}{ev.slotId ? ` · ${t('drawer_flow_prefix')} ${slot.label}` : ''}</div> : null}
      <div class="ev-actions">
        {!read ? (
          <button type="button" class="ev-btn" onClick={() => engine.markEventRead(ev.id)}>
            <Icon name="check" size={13} /><span>{t('drawer_mark_read')}</span>
          </button>
        ) : null}
        <button type="button" class="ev-btn" onClick={() => { void engine.copyEvent(ev.id); }}>
          <Icon name="copy" size={13} /><span>{t('drawer_copy')}</span>
        </button>
        <button type="button" class="ev-btn" onClick={() => engine.locateEvent(ev.id)}>
          <Icon name="target" size={13} /><span>{t('drawer_locate')}</span>
        </button>
      </div>
    </article>
  );
}

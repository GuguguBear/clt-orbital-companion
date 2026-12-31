import type { TFunc } from '../../shared/i18n';
import { BUCKET_BY_KEY, formatRate } from '../../shared/metrics';
import type { HudEvent, MediaControlAction, TelemetrySnapshot } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { useSmoothScale, useSmoothText } from '../liveBindings';
import type { UiState } from '../uiState';
import {
  countdownText,
  eventMatchesUiSlot,
  eventOriginKey,
  eventTimeText,
  findSlotForEvent,
  formatLinkSpeed,
  mediaElapsedSeconds,
  mediaProgress,
  resolveEventView,
  sourceBadgeText,
  traceWindowSeconds,
} from '../uiFormat';
import { Icon, Logo, type IconName } from '../../ui/Icon';
import { Panel } from './Panel';
import { Sparkline } from './Sparkline';

function telemetryTone(ui: UiState): 'live' | 'sim' | 'offline' {
  if (ui.badge === 'offline') return 'offline';
  return ui.snapshot.source === 'live' ? 'live' : 'sim';
}

const ROUTE_KEYS: Record<string, string> = {
  direct: 'route_direct',
  proxy: 'route_proxy',
  vpn: 'route_vpn',
  offline: 'route_offline',
  unknown: 'route_unknown',
};

export function RightRail({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const modules = ui.config.appearance.modules;
  return (
    <aside class="rail rail-right">
      {modules.network ? <NetworkFlow ui={ui} t={t} engine={engine} /> : null}
      {modules.events ? <SignalFeed ui={ui} t={t} engine={engine} /> : null}
      {modules.media ? <MediaLink ui={ui} t={t} engine={engine} /> : null}
    </aside>
  );
}

function NetworkFlow({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const snapshot = ui.displaySnapshot;
  const m = snapshot.metrics;
  const net = snapshot.network;
  const offline = ui.badge === 'offline';
  const traceWindow = traceWindowSeconds(ui.netDownHistory.length);
  const ports = net.ports.slice(0, 4);
  const portCount = m.portCount ?? ports.reduce((a, p) => a + p.count, 0);
  const alert = m.netLatencyMs !== null && m.netLatencyMs >= 150;
  const lossAlert = net.lossPct !== null && net.lossPct !== undefined && net.lossPct >= 1;
  const linkSpeed = formatLinkSpeed(net.linkSpeedMbps);
  const initialRate = (key: 'netDownBps' | 'netUpBps'): string => (
    offline ? '--' : formatRate(m[key])
  );
  const rxRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : formatRate(s.metrics.netDownBps)
  ));
  const txRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : formatRate(s.metrics.netUpBps)
  ));
  const latencyRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    const value = s.metrics.netLatencyMs;
    return !off && value !== null ? `${Math.round(value)} ms` : '-- ms';
  });
  const jitterRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    const value = s.metrics.netJitterMs;
    return !off && value !== null ? `${Math.round(value)} ms` : '-- ms';
  });
  const lossRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    const value = s.network.lossPct;
    return !off && value !== null && value !== undefined ? `${value.toFixed(1)}%` : '--';
  });
  const portCountRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    if (off) return '--';
    const count = s.metrics.portCount ?? s.network.ports.reduce((sum, p) => sum + p.count, 0);
    return String(Math.round(count));
  });
  return (
    <Panel
      code="01"
      title={t('network_flow')}
      badge={sourceBadgeText(ui, t, 'network')}
      tone={telemetryTone(ui)}
      class="panel-network"
    >
      <div class="net-rates">
        <div class="net-rate is-down">
          <span class="micro-label"><span>RX // {t('net_down')}</span><i /></span>
          <b ref={rxRef}>{initialRate('netDownBps')}</b>
        </div>
        <div class="net-rate is-up">
          <span class="micro-label"><span>TX // {t('net_up')}</span><i /></span>
          <b ref={txRef}>{initialRate('netUpBps')}</b>
        </div>
      </div>
      <div class="net-spark">
        <Sparkline engine={engine} kind="network" height={54} class="spark-net" />
        <div class="spark-axis">
          <span>RX</span>
          <span>TX</span>
          <span>−{traceWindow}s → NOW</span>
        </div>
      </div>
      <div class="net-kpi-row">
        <div class={`net-stat ${alert ? 'is-alert' : ''}`}>
          <span>{t('net_latency')}</span>
          <b ref={latencyRef}>{!offline && m.netLatencyMs !== null ? `${Math.round(m.netLatencyMs)} ms` : '-- ms'}</b>
        </div>
        <div class="net-stat">
          <span>{t('net_jitter')}</span>
          <b ref={jitterRef}>{!offline && m.netJitterMs !== null ? `${Math.round(m.netJitterMs)} ms` : '-- ms'}</b>
        </div>
        <div class={`net-stat ${lossAlert ? 'is-alert' : ''}`}>
          <span>{t('net_loss')}</span>
          <b ref={lossRef}>{!offline && net.lossPct !== null && net.lossPct !== undefined ? `${net.lossPct.toFixed(1)}%` : '--'}</b>
        </div>
        <div class="net-stat">
          <span>{t('net_link_rate')}</span>
          <b>{offline ? '--' : linkSpeed}</b>
        </div>
      </div>
      <div class="net-stats">
        <div class="net-stat is-wide">
          <span>{t('net_iface')}</span>
          <b title={net.iface || '--'}>{offline ? '--' : net.iface || '--'}</b>
        </div>
        <div class="net-stat is-narrow">
          <span>{t('net_route')}</span>
          <b class={`route-${net.mode}`}>{t(ROUTE_KEYS[net.mode] ?? 'route_unknown')}</b>
        </div>
      </div>
      <div class="port-row">
        <span class="port-label">{t('net_ports')} <b ref={portCountRef}>{offline ? '--' : String(Math.round(portCount))}</b></span>
        <div class="port-chips">
          {ports.length ? ports.map((p) => (
            <PortChip key={`${p.proto}-${p.port}`} port={p.port} proto={p.proto} count={p.count} engine={engine} />
          )) : <span class="port-empty">{t('no_ports')}</span>}
        </div>
      </div>
      <button
        type="button"
        class="net-open"
        data-net-action="open"
        title={`${t('net_open_tools')} · ${t('net_open_hint')}`}
        onClick={() => engine.openNetwork()}
      >
        <span class="net-open-icon"><Icon name="activity" size={13} /></span>
        <span class="net-open-title">{t('net_open_tools')}</span>
        <span class="net-open-hint">{t('net_open_hint')}</span>
        <Icon name="arrowRight" size={12} />
      </button>
    </Panel>
  );
}

function findDisplayedPort(snapshot: TelemetrySnapshot, proto: string, port: number) {
  return snapshot.network.ports.find((p) => p.proto === proto && p.port === port);
}

function PortChip({
  port,
  proto,
  count,
  engine,
}: {
  port: number;
  proto: string;
  count: number;
  engine: HudEngine;
}) {
  const countRef = useSmoothText<HTMLElement>(engine, (s) => {
    const current = findDisplayedPort(s, proto, port);
    return `×${Math.max(0, Math.round(current?.count ?? count))}`;
  });
  return (
    <span class="port-chip">
      <b>{port}</b>
      <i>{proto}</i>
      <em ref={countRef}>×{Math.max(0, Math.round(count))}</em>
    </span>
  );
}

function SignalFeed({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const shown = ui.events.slice(0, 5);
  const remaining = Math.max(0, ui.events.length - shown.length);
  const feedTone = ui.feedBadge === 'live'
    ? 'live'
    : ui.feedBadge === 'mixed'
      ? 'mixed'
      : ui.feedBadge === 'offline'
        ? 'offline'
        : 'sim';
  return (
    <Panel
      code="02"
      title={t('signal_feed')}
      badge={sourceBadgeText(ui, t, 'feed')}
      tone={feedTone}
      class="panel-signals"
    >
      <div class="feed-meta">
        <span class={`feed-unread ${ui.unreadTotal > 0 ? 'is-hot' : ''}`}>
          <i />
          {t('event_unread')} <b>{String(ui.unreadTotal).padStart(2, '0')}</b>
        </span>
        <span class="feed-hint">{t('feed_filter_hint')}</span>
      </div>
      {shown.length ? (
        <div class="sig-list">
          {shown.map((ev) => (
            <SignalRow key={ev.id} ev={ev} ui={ui} t={t} engine={engine} />
          ))}
        </div>
      ) : (
        <div class="empty-note feed-empty">
          <span class="empty-ring" />
          {t('events_empty')}
        </div>
      )}
      <div class="feed-foot">
        <span>{t('feed_footer', { b: String(ui.blockedCount).padStart(2, '0'), n: ui.ringStored })}</span>
        <span>{remaining > 0 ? t('feed_more', { n: remaining }) : (ui.stealth ? t('stealth') : 'LOCAL FEED')}</span>
      </div>
    </Panel>
  );
}

function SignalRow({ ev, ui, t, engine }: { ev: HudEvent; ui: UiState; t: TFunc; engine: HudEngine }) {
  const view = resolveEventView(ui, ev);
  const read = ui.readIds.has(ev.id);
  const pinned = Boolean(ev.pinnedUntil && ev.pinnedUntil > ui.now);
  const slot = findSlotForEvent(ui, ev);
  const bucket = BUCKET_BY_KEY[ev.bucket];
  const due = ev.dueAt && ev.dueAt > ui.now ? countdownText(ui.now, ev.dueAt) : null;
  const sensitiveBlur = ui.config.privacy.blurSensitive && view.masked && ev.bucket === 'clipboard' && !view.hidden;
  const hiddenText = t('content_hidden');
  return (
    <button
      type="button"
      class={`sig-row sev-${ev.severity} ${read ? 'is-read' : ''} ${pinned ? 'is-pinned' : ''} ${view.hidden ? 'is-hidden' : ''}`}
      onClick={() => { if (slot) engine.openDrawer(slot.id); }}
      title={`${view.app} · ${bucket?.label[ui.lang] ?? ev.bucket}`}
    >
      <span class="sig-side-line" aria-hidden="true"><i /><em /></span>
      <span class="sig-badge">{bucket?.code ?? 'SIG'}</span>
      <span class="sig-main">
        <span class="sig-meta">
          <b>{view.app}</b>
          <span class="sig-bucket">{bucket?.label[ui.lang] ?? ev.bucket}</span>
          <span class="sig-time">{due ?? eventTimeText(ev.ts)}</span>
          {pinned ? <span class="sig-pin">{t('pinned')}</span> : null}
          <span class="sig-origin">{t(eventOriginKey(ev.origin))}</span>
        </span>
        <span class="sig-title">{view.hidden ? `${hiddenText} · ${view.title}` : view.title}</span>
        <span class={`sig-body ${sensitiveBlur ? 'is-blurred' : ''}`}>{view.hidden ? (ui.stealth ? t('drawer_masked') : '••••••••••••') : view.body}</span>
      </span>
      <span class="sig-status" aria-hidden="true">
        {!read ? <i class="sig-unread-dot" /> : null}
        {view.masked ? (
          <em class="sig-lock" title={t('masked_label')}>
            <Icon name="lock" size={12} />
          </em>
        ) : null}
      </span>
    </button>
  );
}

function formatPlayTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function MediaLink({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const media = engine.getDisplayMedia();
  const playing = media.available && media.enabled && media.state === 1;
  const paused = media.available && media.enabled && media.state === 2;
  const stateKey = playing ? 'media_playing' : paused ? 'media_paused' : 'media_idle';
  const hasTrack = media.enabled && media.title;
  const extra = playing ? Math.max(0, (performance.now() - media.positionAt) / 1000) : 0;
  const duration = Math.max(0, media.duration);
  const pos = Math.max(0, Math.min(duration || media.position + extra, media.position + extra));
  const progress = duration > 0 ? Math.min(1, pos / duration) : 0;
  const tone = playing ? 'accent' : 'neutral';
  const controlsDisabled = !ui.mediaControlsAvailable;
  const progressRef = useSmoothScale<HTMLSpanElement>(engine, () => (
    mediaProgress(engine.getDisplayMedia(), performance.now())
  ));
  const elapsedRef = useSmoothText<HTMLSpanElement>(engine, () => (
    formatPlayTime(mediaElapsedSeconds(engine.getDisplayMedia(), performance.now()))
  ));
  const controlButton = (action: MediaControlAction, label: string, icon: IconName) => (
    <button
      key={action}
      type="button"
      class="media-control-btn"
      data-media-action={action}
      aria-label={label}
      title={controlsDisabled ? `${label} · ${t('media_controls_need_companion')}` : label}
      disabled={controlsDisabled}
      onClick={() => { engine.sendMediaControl(action); }}
    >
      <Icon name={icon} size={14} />
    </button>
  );
  return (
    <Panel code="03" title={t('media_link')} badge={t(stateKey)} tone={tone} class="panel-media">
      {hasTrack ? (
        <>
        <div class="media">
          <div class="media-cover-wrap">
            {media.cover ? (
              <img class="media-cover" src={media.cover} alt={t('media_cover_alt')} draggable={false} />
            ) : (
              <div class="media-cover media-cover-empty"><Logo size={30} /></div>
            )}
            <span class="media-cover-scan" aria-hidden="true" />
          </div>
          <div class="media-main">
            <div class="media-title" title={media.title}>{media.title}</div>
            <div class="media-artist" title={media.artist}>{media.artist || t('media_unknown_artist')}</div>
            <div class="media-album" title={media.album}>{media.album || '—'}</div>
            <div class="media-progress" aria-label={t('media_progress')}>
              <div class="media-bar" aria-hidden="true">
                <span ref={progressRef} style={{ transform: `scaleX(${Math.max(0.004, progress)})` }} />
              </div>
              <div class="media-times">
                <span ref={elapsedRef}>{formatPlayTime(pos)}</span>
                <span>{duration > 0 ? formatPlayTime(duration) : '--:--'}</span>
              </div>
            </div>
          </div>
          <div class="media-aside" aria-hidden="true">
            <div class="media-swatches">
              <i style={{ background: media.primaryColor }} />
              <i style={{ background: media.secondaryColor }} />
              <i style={{ background: media.tertiaryColor }} />
            </div>
          </div>
        </div>
        <div
          class={`media-controls ${controlsDisabled ? 'is-disabled' : ''}`}
          role="group"
          aria-label={t('media_controls')}
          title={controlsDisabled ? t('media_controls_need_companion') : t('media_controls')}
        >
          <div class="media-control-group">
            {controlButton('prev', t('media_prev'), 'skipPrev')}
            {controlButton('playpause', playing ? t('media_pause') : t('media_play'), playing ? 'pause' : 'play')}
            {controlButton('next', t('media_next'), 'skipNext')}
          </div>
          <span class="media-control-sep" aria-hidden="true" />
          <div class="media-control-group">
            {controlButton('voldown', t('media_volume_down'), 'volumeDown')}
            {controlButton('mute', t('media_mute'), 'mute')}
            {controlButton('volup', t('media_volume_up'), 'volumeUp')}
          </div>
        </div>
        </>
      ) : (
        <div class="media-empty">
          <div class="media-empty-icon"><Logo size={26} /></div>
          <div>
            <div class="media-empty-title">{media.enabled ? t('media_none_title') : t('media_disabled')}</div>
            <div class="media-empty-body">{t('media_none_body')}</div>
          </div>
        </div>
      )}
    </Panel>
  );
}

export { eventMatchesUiSlot };

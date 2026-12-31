import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TFunc } from '../../shared/i18n';
import { formatBytes, formatRate } from '../../shared/metrics';
import { maskIp } from '../../shared/privacy';
import type { NetProbeKind, NetProbeMetrics, NetProbeOutcome } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { useSmoothText } from '../liveBindings';
import type { UiState } from '../uiState';
import {
  displayAddress,
  formatLinkSpeed,
  networkQualityScore,
  traceWindowSeconds,
} from '../uiFormat';
import { Icon, type IconName } from '../../ui/Icon';
import { Sparkline } from './Sparkline';
import { NetworkAuditTab } from './NetworkAuditTab';
import { NextTraceTab } from './NextTraceTab';

const ROUTE_KEYS: Record<string, string> = {
  direct: 'route_direct',
  proxy: 'route_proxy',
  vpn: 'route_vpn',
  offline: 'route_offline',
  unknown: 'route_unknown',
};

const PROBE_LABEL: Record<NetProbeKind, string> = {
  'ping-gateway': 'net_probe_gateway',
  'ping-public': 'net_probe_public',
  dns: 'net_probe_dns',
  tcp: 'net_probe_tcp',
  http: 'net_probe_http',
};

const PROBES: Array<{ kind: NetProbeKind; icon: IconName }> = [
  { kind: 'ping-gateway', icon: 'antenna' },
  { kind: 'ping-public', icon: 'target' },
  { kind: 'dns', icon: 'database' },
  { kind: 'tcp', icon: 'activity' },
  { kind: 'http', icon: 'globe' },
];

function clockTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatUtil(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct < 10) return `${pct.toFixed(2)}%`;
  return `${pct.toFixed(1)}%`;
}

function formatProbeNumber(value: number | null | undefined, digits = 1): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '--';
}

function probeErrorLabel(reason: string, t: TFunc): string {
  switch (reason) {
    case 'busy': return t('net_probe_busy');
    case 'interrupted': return t('net_probe_interrupted');
    case 'timeout': return t('net_probe_timeout');
    case 'no-gateway': return t('net_probe_no_gateway');
    case 'disabled':
    case 'unavailable': return t('net_probe_need_token');
    case 'forbidden-origin': return t('proc_err_origin');
    default: return t('net_probe_failed');
  }
}

function probeTargetLabel(result: NetProbeOutcome, ui: UiState, t: TFunc): string {
  if (result.probe === 'ping-gateway') {
    if (!result.target) return t('net_gateway');
    return ui.config.privacy.maskAccount ? maskIp(result.target) : result.target;
  }
  if (result.probe === 'http') {
    try { return new URL(result.target).host; } catch { return result.target || '--'; }
  }
  return result.target || '--';
}

function probeDetail(result: NetProbeOutcome, t: TFunc): string {
  if (!result.ok) return probeErrorLabel(result.reason, t);
  const m = result.metrics;
  switch (result.probe) {
    case 'ping-gateway':
    case 'ping-public': {
      const a = t('net_probe_ping_summary', {
        received: m.received ?? 0,
        sent: m.sent ?? 0,
        loss: formatProbeNumber(m.lossPct),
        avg: formatProbeNumber(m.avgMs),
        jitter: formatProbeNumber(m.jitterMs),
      });
      const b = t('net_probe_ping_range', { min: formatProbeNumber(m.minMs), max: formatProbeNumber(m.maxMs) });
      return `${a} · ${b}`;
    }
    case 'dns': {
      const addresses = (m.addresses ?? []).join(', ') || '--';
      const summary = t('net_probe_dns_result', { count: m.addresses?.length ?? 0, ms: Math.round(m.durationMs ?? 0) });
      return `${summary} · ${addresses}`;
    }
    case 'tcp':
      return t('net_probe_tcp_result', { port: m.port ?? 443, ms: Math.round(m.durationMs ?? 0) });
    case 'http':
      return t('net_probe_http_result', {
        status: m.httpStatus ?? '--',
        tls: Math.round(m.tlsMs ?? 0),
        ttfb: Math.round(m.ttfbMs ?? 0),
        total: Math.round(m.totalMs ?? 0),
      });
    default:
      return '--';
  }
}

export function NetworkInspector({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  if (!ui.networkPanel) return null;
  return <NetworkDialog ui={ui} t={t} engine={engine} />;
}

function NetworkDialog({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const snapshot = ui.displaySnapshot;
  const m = snapshot.metrics;
  const net = snapshot.network;
  const offline = ui.badge === 'offline';
  const privacy = ui.config.privacy;
  const traceWindow = traceWindowSeconds(ui.netDownHistory.length);
  const iface = net.iface || '--';
  const modeLabel = offline ? '--' : t(ROUTE_KEYS[net.mode] ?? 'route_unknown');
  const sourceLabel = offline ? t('core_mode_offline') : t(ui.snapshot.source === 'live' ? 'live' : 'sim');
  const linkSpeed = offline ? '--' : formatLinkSpeed(net.linkSpeedMbps);
  const dnsText = (net.dns ?? []).map((ip) => displayAddress(ip, privacy)).join(' · ') || '--';
  const ipv4Text = net.ipv4
    ? `${displayAddress(net.ipv4, privacy)}${net.prefixLength !== null && net.prefixLength !== undefined ? `/${net.prefixLength}` : ''}`
    : '--';
  const gatewayText = displayAddress(net.gateway ?? '', privacy);
  const latencyTarget = offline ? '--' : net.latencyTarget
    ? (net.latencyTarget === net.gateway ? t('net_gateway') : (/^[\d.:a-f]+$/i.test(net.latencyTarget) ? displayAddress(net.latencyTarget, privacy) : net.latencyTarget))
    : '--';
  const jitterAlert = m.netJitterMs !== null && m.netJitterMs >= 30;
  const latencyAlert = m.netLatencyMs !== null && m.netLatencyMs >= 150;
  const lossAlert = net.lossPct !== null && net.lossPct !== undefined && net.lossPct >= 1;
  const tcp = {
    established: net.tcpEstablished ?? 0,
    listen: net.tcpListen ?? 0,
    timeWait: net.tcpTimeWait ?? 0,
    other: net.tcpOther ?? 0,
  };
  const tcpTotal = tcp.established + tcp.listen + tcp.timeWait + tcp.other;
  const tcpSegments = [
    { key: 'net_established', cls: 'is-established', count: tcp.established },
    { key: 'net_listening', cls: 'is-listen', count: tcp.listen },
    { key: 'net_timewait', cls: 'is-timewait', count: tcp.timeWait },
    { key: 'net_other', cls: 'is-other', count: tcp.other },
  ];
  const portCount = m.portCount ?? net.ports.reduce((sum, p) => sum + p.count, 0);
  const shownPorts = net.ports.slice(0, 8);
  const portMax = Math.max(1, ...shownPorts.map((p) => p.count));
  const rxPps = Math.round(net.rxPps ?? 0);
  const txPps = Math.round(net.txPps ?? 0);
  const totalErrors = (net.rxErrors ?? 0) + (net.txErrors ?? 0);
  const totalDropped = (net.rxDropped ?? 0) + (net.txDropped ?? 0);
  const udpText = offline ? '--' : String(Math.round(net.udpEndpoints ?? 0));
  const canProbe = ui.networkProbesAvailable;
  const pending = ui.networkProbePending;
  const bodyRef = useRef<HTMLDivElement>(null);
  const latestProbeId = ui.networkProbeResults[0]?.id ?? '';
  const latestProbeSeen = useRef(latestProbeId);
  const [tab, setTab] = useState<'link' | 'audit' | 'route'>('link');
  const [bodyScroll, setBodyScroll] = useState({ up: false, down: false });
  const refreshBodyScroll = () => {
    const body = bodyRef.current;
    if (!body) return;
    const up = body.scrollTop > 2;
    const down = body.scrollTop + body.clientHeight < body.scrollHeight - 2;
    setBodyScroll((prev) => (prev.up === up && prev.down === down ? prev : { up, down }));
  };

  const contentVersion = [
    tab,
    latestProbeId,
    pending ?? '',
    ui.networkAudit?.generatedAt ?? 0,
    ui.networkQuality?.generatedAt ?? 0,
    ui.nextTrace?.generatedAt ?? 0,
    ui.nextTraceStatus?.version ?? '',
    ui.networkAuditPending,
    ui.networkQualityPending,
    ui.nextTracePending,
    ui.nextTraceStatusPending,
  ].join('|');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') engine.closeNetwork();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine]);

  /* Wallpaper Engine delivers left clicks, not wheel events. Keep the modal's
     body reachable with two explicit footer buttons; wheel/trackpad scrolling
     is still available in a normal browser. */
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    refreshBodyScroll();
    body.addEventListener('scroll', refreshBodyScroll, { passive: true });
    const observer = new ResizeObserver(refreshBodyScroll);
    observer.observe(body);
    for (const child of Array.from(body.children)) observer.observe(child);
    window.addEventListener('resize', refreshBodyScroll);
    return () => {
      body.removeEventListener('scroll', refreshBodyScroll);
      observer.disconnect();
      window.removeEventListener('resize', refreshBodyScroll);
    };
  }, [contentVersion]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = 0;
    refreshBodyScroll();
  }, [tab]);

  /* A finished probe adds its result at the bottom of the tools card. Bring it
     into view immediately without requiring a user-driven scroll. */
  useEffect(() => {
    if (tab === 'link' && latestProbeId && latestProbeId !== latestProbeSeen.current) {
      const body = bodyRef.current;
      if (body) {
        body.scrollTop = body.scrollHeight;
        refreshBodyScroll();
      }
    }
    latestProbeSeen.current = latestProbeId;
  }, [latestProbeId, tab]);

  const scrollBody = (direction: -1 | 1) => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop += direction * Math.max(120, Math.round(body.clientHeight * 0.82));
    refreshBodyScroll();
  };

  const rxRef = useSmoothText<HTMLElement>(engine, (s, off) => (off ? '--' : formatRate(s.metrics.netDownBps)));
  const txRef = useSmoothText<HTMLElement>(engine, (s, off) => (off ? '--' : formatRate(s.metrics.netUpBps)));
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
  const utilRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    if (off || !s.network.linkSpeedMbps || s.network.linkSpeedMbps <= 0) return '--';
    return formatUtil(Math.max(s.metrics.netDownBps, s.metrics.netUpBps) / (s.network.linkSpeedMbps * 125_000) * 100);
  });
  const tcpRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : String(Math.max(0, Math.round(s.network.tcpConnections ?? 0)))
  ));

  const closeOnBackdrop = (event: MouseEvent) => {
    if (event.target === event.currentTarget) engine.closeNetwork();
  };
  const initialRx = offline ? '--' : formatRate(m.netDownBps);
  const initialTx = offline ? '--' : formatRate(m.netUpBps);
  const initialLatency = !offline && m.netLatencyMs !== null ? `${Math.round(m.netLatencyMs)} ms` : '-- ms';
  const initialJitter = !offline && m.netJitterMs !== null ? `${Math.round(m.netJitterMs)} ms` : '-- ms';
  const initialLoss = !offline && net.lossPct !== null && net.lossPct !== undefined ? `${net.lossPct.toFixed(1)}%` : '--';
  const initialUtil = !offline && net.linkSpeedMbps ? formatUtil(Math.max(m.netDownBps, m.netUpBps) / (net.linkSpeedMbps * 125_000) * 100) : '--';
  const initialTcp = offline ? '--' : String(Math.max(0, Math.round(net.tcpConnections ?? 0)));

  return (
    <div class="proc-overlay net-overlay" role="presentation" onClick={closeOnBackdrop}>
      <aside class="net-dialog" role="dialog" aria-modal="true" aria-label={t('net_inspect')} data-net-dialog>
        <span class="proc-frame-edge" aria-hidden="true" />
        <header class="net-head">
          <div class="proc-topline">
            <span class="proc-code">NETWORK // {t('net_inspect')}</span>
            <button
              type="button"
              class="drawer-close"
              data-net-action="close"
              aria-label={t('net_close')}
              title={t('net_close')}
              onClick={() => engine.closeNetwork()}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
          <div class="net-head-main">
            <div class="net-head-title">
              <h2 class="net-title">{t('network_flow')}</h2>
              <div class="net-sub">
                <span class={`net-pill ${ui.snapshot.source === 'live' && !offline ? 'is-live' : 'is-sim'}`}><i />{sourceLabel}</span>
                <i>·</i>
                <span>{modeLabel} · {linkSpeed}</span>
                <i>·</i>
                <span class="net-route-name" title={iface}>{iface}</span>
              </div>
            </div>
            <div class="net-head-rates">
              <div class="net-head-rate is-down"><span>RX // {t('net_down')}</span><b ref={rxRef}>{initialRx}</b></div>
              <div class="net-head-rate is-up"><span>TX // {t('net_up')}</span><b ref={txRef}>{initialTx}</b></div>
            </div>
          </div>
          <div class="net-tabs" role="tablist" aria-label={t('net_tab_link')}>
            {([
              ['link', 'net_tab_link'],
              ['audit', 'net_tab_audit'],
              ['route', 'net_tab_route'],
            ] as const).map(([id, key]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                class={`net-tab ${tab === id ? 'is-active' : ''}`}
                data-net-tab={id}
                onClick={() => setTab(id)}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </header>

        <div id="net-body" class="net-body" ref={bodyRef}>
          {tab === 'link' ? (
            <>
          <section class="net-card net-chart-card">
            <div class="net-card-head">
              <span>{t('net_live_scope')}</span>
              <b>60s → NOW</b>
            </div>
            <Sparkline engine={engine} kind="network" height={132} class="spark-net-large" />
            <div class="net-chart-axis">
              <span class="is-rx">RX 60s</span>
              <span class="is-tx">TX 60s</span>
              <span>−{traceWindow}s → NOW</span>
            </div>
          </section>

          <div class="net-kpi-grid">
            <div class={`net-kpi ${latencyAlert ? 'is-alert' : ''}`}>
              <span>{t('net_latency')}</span>
              <b ref={latencyRef}>{initialLatency}</b>
              <em title={latencyTarget}>{latencyTarget}</em>
            </div>
            <div class={`net-kpi ${jitterAlert ? 'is-alert' : ''}`}>
              <span>{t('net_jitter')}</span>
              <b ref={jitterRef}>{initialJitter}</b>
              <em>{t('net_jitter_window')}</em>
            </div>
            <div class={`net-kpi ${lossAlert ? 'is-alert' : ''}`}>
              <span>{t('net_loss')}</span>
              <b ref={lossRef}>{initialLoss}</b>
              <em>{t('net_loss_window')}</em>
            </div>
            <div class="net-kpi">
              <span>{t('net_link_rate')}</span>
              <b>{offline ? '--' : linkSpeed}</b>
              <em>{offline ? '--' : (net.linkStatus || '--')}</em>
            </div>
            <div class="net-kpi">
              <span>{t('net_utilization')}</span>
              <b ref={utilRef}>{initialUtil}</b>
              <em>{t('net_of_link_speed')}</em>
            </div>
            <div class="net-kpi">
              <span>{t('net_connections')}</span>
              <b ref={tcpRef}>{initialTcp}</b>
              <em>{t('net_udp')} {udpText}</em>
            </div>
          </div>

          <div class="net-duo">
            <section class="net-card net-link-card">
              <div class="net-card-head"><span>{t('net_link_info')}</span><b>{t('net_route')} · {modeLabel}</b></div>
              <div class="net-info-list">
                <div><span>{t('net_adapter')}</span><b title={net.adapter || iface}>{net.adapter || iface}</b></div>
                <div><span>{t('net_ipv4')}</span><b>{ipv4Text}</b></div>
                <div><span>{t('net_gateway')}</span><b>{gatewayText}</b></div>
                <div><span>{t('net_dns')}</span><b title={dnsText}>{dnsText}</b></div>
              </div>
            </section>
            <section class="net-card net-quality-card">
              <div class="net-card-head"><span>{t('net_quality')}</span><b>{t('net_quality_score')}</b></div>
              <QualityGauge engine={engine} t={t} />
              <p class="net-quality-hint">{t('net_quality_hint')}</p>
            </section>
          </div>

          <section class="net-card net-conn-card">
            <div class="net-card-head">
              <span>{t('net_tcp_states')}</span>
              <b>{t('net_connections')} {offline ? '--' : tcpTotal} · {t('net_udp')} {udpText}</b>
            </div>
            <div class="net-state-bar" role="img" aria-label={`${t('net_tcp_states')} ${tcpTotal}`}>
              {tcpTotal > 0
                ? tcpSegments.filter((seg) => seg.count > 0).map((seg) => (
                    <i key={seg.key} class={seg.cls} style={{ width: `${(seg.count / tcpTotal * 100).toFixed(2)}%` }} />
                  ))
                : <i class="is-empty" style={{ width: '100%' }} />}
            </div>
            <div class="net-state-legend">
              {tcpSegments.map((seg) => (
                <span key={seg.key}><i class={seg.cls} />{t(seg.key)} <b>{offline ? '--' : seg.count}</b></span>
              ))}
            </div>
            <div class="net-session-row">
              <div><span>{t('net_session')}</span><b>{offline ? '--' : `RX ${formatBytes(net.rxBytes ?? 0)} · TX ${formatBytes(net.txBytes ?? 0)}`}</b></div>
              <div><span>{t('net_packets')}</span><b>{offline ? '--' : `↓ ${rxPps} pps · ↑ ${txPps} pps`}</b></div>
              <div><span>{t('net_errors')}</span><b>{offline ? '--' : `${Math.round(totalErrors)} / ${Math.round(totalDropped)}`}</b></div>
            </div>
          </section>

          <section class="net-card net-ports-card">
            <div class="net-card-head">
              <span>{t('net_ports_title')}</span>
              <b>{offline ? '--' : `${shownPorts.length} / ${Math.round(portCount)}`}</b>
            </div>
            {shownPorts.length ? (
              <div class="net-port-grid">
                {shownPorts.map((p) => (
                  <div class="net-port-line" key={`${p.proto}-${p.port}`}>
                    <span class="net-port-name"><b>{p.port}</b><i>{p.proto}</i></span>
                    <div class="net-port-track" aria-hidden="true"><i style={{ width: `${Math.max(4, Math.min(100, p.count / portMax * 100)).toFixed(1)}%` }} /></div>
                    <em>×{Math.round(p.count)}</em>
                  </div>
                ))}
              </div>
            ) : <div class="net-probe-empty">{t('no_ports')}</div>}
          </section>

          <section class="net-card net-tools-card">
            <div class="net-card-head">
              <span>{t('net_probe_title')}</span>
              <b>{canProbe ? t('net_probe_ready') : t('net_probe_token_required')}</b>
            </div>
            {!canProbe ? (
              <div class="net-probe-note"><Icon name="lock" size={13} /><span>{t('net_probe_need_token')}</span></div>
            ) : null}
            <div class="net-probe-buttons">
              {PROBES.map((probe) => (
                <button
                  key={probe.kind}
                  type="button"
                  class="net-probe-btn"
                  data-net-probe={probe.kind}
                  disabled={!canProbe || pending !== null}
                  title={t(PROBE_LABEL[probe.kind])}
                  onClick={() => engine.requestNetProbe(probe.kind)}
                >
                  <Icon name={probe.icon} size={13} />
                  <span>{t(PROBE_LABEL[probe.kind])}</span>
                </button>
              ))}
            </div>
            <div class="net-probe-log" aria-live="polite">
              {pending ? (
                <div class="net-probe-running"><i /><span>{t('net_probe_pending')} {t(PROBE_LABEL[pending])}</span></div>
              ) : null}
              {ui.networkProbeResults.map((result) => (
                <div key={result.id} class={`net-probe-row ${result.ok ? 'is-ok' : 'is-fail'}`} data-net-probe-result={result.probe}>
                  <div class="net-probe-row-head">
                    <b>{t(PROBE_LABEL[result.probe])}</b>
                    <span title={result.target}>{probeTargetLabel(result, ui, t)}</span>
                    <em>{clockTime(result.ts)}</em>
                  </div>
                  <div class="net-probe-row-detail">{probeDetail(result, t)}</div>
                </div>
              ))}
              {!pending && ui.networkProbeResults.length === 0 ? <div class="net-probe-empty">{t('net_probe_empty')}</div> : null}
            </div>
          </section>
            </>
          ) : tab === 'audit' ? (
            <NetworkAuditTab ui={ui} t={t} engine={engine} />
          ) : (
            <NextTraceTab ui={ui} t={t} engine={engine} />
          )}
        </div>

        <footer class="net-foot">
          <button
            type="button"
            class="net-copy-btn"
            data-net-action="copy-summary"
            onClick={() => { void engine.copyNetworkSummary(); }}
          >
            <Icon name="copy" size={13} /><span>{t('net_copy_summary')}</span>
          </button>
          {bodyScroll.up || bodyScroll.down ? (
            <div class="net-pager" role="group" aria-label={t('net_inspect')}>
              <button
                type="button"
                class="net-page-btn"
                data-net-action="scroll-up"
                aria-label={t('drawer_prev')}
                aria-controls="net-body"
                title={t('drawer_prev')}
                disabled={!bodyScroll.up}
                onClick={() => scrollBody(-1)}
              >
                <Icon name="chevronDown" size={14} class="net-page-up" />
              </button>
              <button
                type="button"
                class="net-page-btn"
                data-net-action="scroll-down"
                aria-label={t('drawer_next')}
                aria-controls="net-body"
                title={t('drawer_next')}
                disabled={!bodyScroll.down}
                onClick={() => scrollBody(1)}
              >
                <Icon name="chevronDown" size={14} />
              </button>
            </div>
          ) : null}
          <span class="net-foot-hint"><Icon name="shield" size={12} />{t('net_foot_hint')}</span>
        </footer>
      </aside>
    </div>
  );
}

function QualityGauge({ engine, t }: { engine: HudEngine; t: TFunc }) {
  const arcRef = useRef<SVGCircleElement>(null);
  const scoreRef = useRef<HTMLElement>(null);
  const labelRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const circle = useMemo(() => 2 * Math.PI * 46, []);

  useEffect(() => {
    const update = (snapshot: Parameters<typeof networkQualityScore>[0], offline: boolean) => {
      if (offline) {
        arcRef.current?.style.setProperty('stroke-dashoffset', String(circle));
        if (scoreRef.current) scoreRef.current.textContent = '--';
        if (labelRef.current) labelRef.current.textContent = '--';
        if (boxRef.current) boxRef.current.dataset.quality = 'low';
        return;
      }
      const score = networkQualityScore(snapshot, offline);
      arcRef.current?.style.setProperty('stroke-dashoffset', String(circle * (1 - score / 100)));
      if (scoreRef.current) scoreRef.current.textContent = String(score);
      if (labelRef.current) {
        labelRef.current.textContent = t(score >= 85 ? 'net_quality_excellent' : score >= 65 ? 'net_quality_good' : score >= 40 ? 'net_quality_fair' : 'net_quality_poor');
      }
      if (boxRef.current) {
        boxRef.current.dataset.quality = score >= 85 ? 'high' : score >= 65 ? 'good' : score >= 40 ? 'mid' : 'low';
      }
    };
    const detach = engine.subscribeDisplay(update);
    update(engine.getDisplaySnapshot(), engine.isDisplayOffline());
    return detach;
  }, [engine, t, circle]);

  return (
    <div class="net-gauge" ref={boxRef} data-quality="high" role="img" aria-label={`${t('net_quality')} ${t('net_quality_score')}`}>
      <svg viewBox="0 0 120 120" class="net-gauge-svg" aria-hidden="true">
        <circle class="net-gauge-track" cx="60" cy="60" r="46" />
        <circle
          class="net-gauge-arc"
          ref={arcRef}
          cx="60"
          cy="60"
          r="46"
          style={{ strokeDasharray: `${circle} ${circle}`, strokeDashoffset: `${circle}` }}
        />
      </svg>
      <div class="net-gauge-center">
        <b ref={scoreRef}>--</b>
        <span>{t('net_quality_score')}</span>
        <em ref={labelRef}>--</em>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'preact/hooks';
import type { TFunc } from '../../shared/i18n';
import type { NextTraceHop } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { netToolErrorKey } from '../netAudit';
import type { UiState } from '../uiState';
import { Icon } from '../../ui/Icon';

function msText(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)} ms` : '--';
}

function hopGeo(hop: NextTraceHop, lang: string): string {
  const country = lang === 'zh' || lang === 'zh-tw' ? hop.country : hop.countryEn ?? hop.country;
  return [hop.asn, country, hop.prov, hop.city, hop.isp ?? hop.owner].filter(Boolean).join(' · ');
}

export function NextTraceTab({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const [target, setTarget] = useState('');
  const [geo, setGeo] = useState(false);
  const checkedRef = useRef(false);
  const status = ui.nextTraceStatus;
  const result = ui.nextTrace;
  const blocked = ui.networkProbePending !== null
    || ui.networkAuditPending || ui.networkQualityPending || ui.nextTracePending || ui.nextTraceStatusPending;
  const statusAvailable = ui.nextTraceAvailable && status?.available === true;
  const maxRtt = Math.max(1, ...(result?.hops ?? []).map((hop) => hop.avgMs ?? 0));
  const cleanTarget = target.trim();
  const errorText = ui.networkToolError ? t(netToolErrorKey(ui.networkToolError)) : '';

  useEffect(() => {
    if (!ui.nextTraceAvailable || checkedRef.current) return;
    checkedRef.current = true;
    engine.requestNextTraceStatus();
  }, [ui.nextTraceAvailable, engine]);

  return (
    <>
      <section class="net-card">
        <div class="net-card-head">
          <span>{t('net_route_title')}</span>
          <b>{ui.nextTracePending ? t('net_route_pending') : ui.nextTraceStatusPending ? t('net_route_checking') : statusAvailable ? (status?.dryRun ? t('net_route_dry') : 'READY') : ui.nextTraceAvailable ? 'CHECK' : 'OPTIONAL'}</b>
        </div>
        {!ui.nextTraceAvailable ? (
          <div class="net-probe-note"><Icon name="lock" size={13} /><span>{t('net_route_missing')}</span></div>
        ) : statusAvailable ? (
          <div class="net-probe-note"><Icon name="shield" size={13} /><span>{t('net_route_ready', { version: status?.version || 'NextTrace' })}</span></div>
        ) : !ui.nextTraceStatusPending ? (
          <div class="net-probe-note"><Icon name="lock" size={13} /><span>{t('net_route_missing')}</span></div>
        ) : null}
        <div class="net-obs-disclaimer">{t('net_route_install')}</div>
        <div class="net-obs-toolbar">
          <input
            class="net-obs-input"
            type="text"
            value={target}
            maxLength={253}
            spellcheck={false}
            placeholder="1.1.1.1 / example.com"
            data-net-route-target
            onInput={(event) => setTarget((event.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="net-probe-btn"
            data-net-action="route-run"
            disabled={!statusAvailable || blocked || !cleanTarget}
            onClick={() => engine.requestNextTrace(cleanTarget, geo)}
          >
            <Icon name="target" size={13} />
            <span>{t('net_route_run')}</span>
          </button>
          <button
            type="button"
            class="net-probe-btn"
            data-net-action="nexttrace-check"
            disabled={!ui.nextTraceAvailable || blocked}
            onClick={() => engine.requestNextTraceStatus()}
          >
            <Icon name="activity" size={13} />
            <span>{ui.nextTraceStatusPending ? t('net_route_checking') : t('net_route_check')}</span>
          </button>
        </div>
        <label class="net-obs-check">
          <input type="checkbox" checked={geo} onChange={(event) => setGeo((event.currentTarget as HTMLInputElement).checked)} />
          <span>{t('net_route_geo')}</span>
        </label>
        <div class="net-obs-disclaimer">{t('net_route_icmp_only')}</div>
        <div class="net-obs-disclaimer">{t('net_route_privacy')}</div>
        {errorText ? <div class="net-probe-note"><Icon name="shield" size={13} /><span>{errorText}</span></div> : null}
      </section>

      {result && result.hops.length ? (
        <section class="net-card" data-net-route-result>
          <div class="net-card-head">
            <span>{t('net_route_title')}</span>
            <b>{result.target}{result.dryRun ? ` · ${t('net_route_dry')}` : ''}</b>
          </div>
          <div class="net-hop-head">
            <span>TTL</span>
            <span>NODE</span>
            <span>{t('net_loss')}</span>
            <span>RTT</span>
          </div>
          {result.hops.map((hop) => {
            const geoText = hopGeo(hop, ui.lang);
            return (
              <div key={hop.ttl} class={`net-hop ${hop.received === 0 ? 'is-lost' : ''}`} data-net-hop={hop.ttl}>
                <span class="net-hop-ttl">{hop.ttl}</span>
                <span class="net-hop-node">
                  <b>{hop.ip ?? '*'}</b>
                  {hop.hostname ? <em>{hop.hostname}</em> : null}
                  {geoText ? <em>{geoText}</em> : null}
                </span>
                <span class="net-hop-loss">{hop.lossPct.toFixed(0)}%</span>
                <span class="net-hop-rtt">
                  <i style={{ width: `${hop.avgMs ? Math.max(3, Math.min(100, hop.avgMs / maxRtt * 100)) : 0}%` }} />
                  <b>{hop.avgMs !== undefined ? hop.avgMs.toFixed(2) : '--'}</b>
                </span>
                <span class="net-hop-detail">
                  {hop.received}/{hop.sent} · {msText(hop.minMs)} / {msText(hop.maxMs)} · JIT {msText(hop.jitterMs)}
                </span>
              </div>
            );
          })}
          <div class="net-obs-disclaimer">
            {t('net_route_stop')}: {result.stopReason === 'destination_reached'
              ? t('net_route_destination_reached')
              : result.stopReason || '--'}
            {result.stopHop !== null && result.stopHop !== undefined ? ` · HOP ${result.stopHop}` : ''}
          </div>
          {result.dryRun ? <div class="net-obs-disclaimer">{t('net_route_dry')}</div> : null}
        </section>
      ) : (
        <section class="net-card"><div class="net-probe-empty">{t('net_route_empty')}</div></section>
      )}
    </>
  );
}

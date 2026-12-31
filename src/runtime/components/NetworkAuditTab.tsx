import { useState } from 'preact/hooks';
import type { TFunc } from '../../shared/i18n';
import type { NetQualitySample } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { deriveNetAuditSignals, netToolErrorKey, strongSignalCount } from '../netAudit';
import type { UiState } from '../uiState';
import { displayAddress, formatLinkSpeed } from '../uiFormat';
import { Icon } from '../../ui/Icon';

function numberText(value: number | null | undefined, digits = 1): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '--';
}

function clockTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function qualityLabel(sample: NetQualitySample, t: TFunc): string {
  if (sample.id === 'gateway') return t('net_gateway');
  if (sample.id === 'public') return t('net_probe_public');
  return t('net_quality_custom');
}

export function NetworkAuditTab({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const [target, setTarget] = useState('');
  const audit = ui.networkAudit;
  const quality = ui.networkQuality;
  const blocked = ui.networkProbePending !== null
    || ui.networkAuditPending || ui.networkQualityPending || ui.nextTracePending || ui.nextTraceStatusPending;
  const privacy = ui.config.privacy;
  const signals = audit ? deriveNetAuditSignals(audit) : [];
  const strong = strongSignalCount(signals);
  const localIp = audit ? displayAddress(audit.local.ipv4, privacy) : '--';
  const gateway = audit ? displayAddress(audit.local.gateway, privacy) : '--';
  const dnsServers = audit ? audit.local.dns.map((ip) => displayAddress(ip, privacy)) : [];
  const routeSource = audit
    ? [audit.local.routeSourceIpv4, audit.local.routeSourceIpv6]
        .filter((ip): ip is string => Boolean(ip))
        .map((ip) => displayAddress(ip, privacy))
        .join(' · ') || '--'
    : '--';
  const tunnelAdapters = audit?.local.adapters.filter((adapter) => adapter.tunnel) ?? [];
  const envProxy = audit
    ? [
        audit.proxy.env.http ? `HTTP ${audit.proxy.env.http}` : '',
        audit.proxy.env.https ? `HTTPS ${audit.proxy.env.https}` : '',
        audit.proxy.env.all ? `ALL ${audit.proxy.env.all}` : '',
      ].filter(Boolean).join(' · ') || '--'
    : '--';

  return (
    <>
      <section class="net-card net-obs-card" data-net-audit>
        <div class="net-card-head">
          <span>{t('net_audit_title')}</span>
          <b>{ui.networkAuditPending ? t('net_audit_pending') : audit ? (audit.dryRun ? t('net_audit_dry') : clockTime(audit.generatedAt)) : 'ON DEMAND'}</b>
        </div>
        {!ui.networkAuditAvailable ? (
          <div class="net-probe-note"><Icon name="lock" size={13} /><span>{t('net_audit_unavailable')}</span></div>
        ) : null}
        <div class="net-obs-toolbar">
          <button
            type="button"
            class="net-probe-btn"
            data-net-action="audit-run"
            disabled={!ui.networkAuditAvailable || blocked}
            onClick={() => engine.requestNetAudit()}
          >
            <Icon name="globe" size={13} />
            <span>{audit ? t('net_audit_rerun') : t('net_audit_run')}</span>
          </button>
          <span class="net-obs-hint">{t('net_audit_hint')}</span>
        </div>
        {ui.networkToolError ? <div class="net-probe-note"><Icon name="shield" size={13} /><span>{t(netToolErrorKey(ui.networkToolError))}</span></div> : null}
      </section>

      {audit ? (
        <>
          <section class="net-card">
            <div class="net-card-head">
              <span>EXIT VIEWS // {t('net_audit_title')}</span>
              <b>{audit.dryRun ? t('net_audit_dry') : `${audit.providers.filter((p) => p.ok).length}/${audit.providers.length}`}</b>
            </div>
            <div class="net-exit-grid">
              {audit.providers.map((provider) => (
                <div key={provider.id} class={`net-exit-row ${provider.ok ? 'is-ok' : 'is-fail'}`} data-net-exit-provider={provider.id}>
                  <div class="net-exit-head">
                    <b>{provider.provider}</b>
                    <em>{provider.family ?? '--'}</em>
                  </div>
                  {provider.ok ? (
                    <>
                      <div class="net-exit-ip">{provider.ip ?? '--'}</div>
                      <div class="net-exit-meta">
                        {[provider.countryCode, provider.country, provider.region, provider.city].filter(Boolean).join(' · ') || '--'}
                      </div>
                      <div class="net-exit-meta">
                        {[provider.asn, provider.org ?? provider.isp, provider.connectionType].filter(Boolean).join(' · ') || '--'}
                      </div>
                      {provider.domain ? <div class="net-exit-meta">DOMAIN · {provider.domain}</div> : null}
                      {provider.note ? <div class="net-exit-note">{provider.note}</div> : null}
                    </>
                  ) : (
                    <div class="net-exit-note">{t('net_audit_provider_error', { reason: provider.error ?? '--' })}</div>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section class="net-card">
            <div class="net-card-head"><span>LOCAL FACTS // {t('net_audit_title')}</span><b>{audit.local.linkStatus || '--'}</b></div>
            <div class="net-obs-list">
              <div class="net-obs-row"><span>IFACE</span><b title={audit.local.iface}>{audit.local.iface || '--'}</b></div>
              <div class="net-obs-row"><span>LOCAL IP</span><b>{localIp}</b></div>
              <div class="net-obs-row"><span>GATEWAY</span><b>{gateway}</b></div>
              <div class="net-obs-row"><span>ROUTE SRC</span><b>{routeSource}</b></div>
              <div class="net-obs-row"><span>DNS</span><b>{dnsServers.join(' · ') || '--'}</b></div>
              <div class="net-obs-row"><span>LINK</span><b>{audit.local.linkSpeedMbps ? formatLinkSpeed(audit.local.linkSpeedMbps) : '--'}</b></div>
              <div class="net-obs-row"><span>TUNNEL</span><b>{tunnelAdapters.length ? tunnelAdapters.map((adapter) => adapter.name || adapter.description).join(' · ') : '--'}</b></div>
            </div>
          </section>

          <section class="net-card">
            <div class="net-card-head"><span>PROXY / TUNNEL</span><b>{audit.proxy.wininetEnabled || envProxy !== '--' || audit.proxy.autoConfigUrl ? 'SIGNALS' : 'NONE'}</b></div>
            <div class="net-obs-list">
              <div class="net-obs-row"><span>ENV PROXY</span><b>{envProxy}</b></div>
              <div class="net-obs-row"><span>WININET</span><b>{audit.proxy.wininetEnabled ? (audit.proxy.wininetServer || 'ON') : 'OFF'}</b></div>
              <div class="net-obs-row"><span>PAC</span><b>{audit.proxy.autoConfigUrl || '--'}</b></div>
              <div class="net-obs-row"><span>ADAPTERS</span><b>{tunnelAdapters.length ? tunnelAdapters.map((adapter) => `${adapter.name || adapter.description}${adapter.gateway ? ` → ${adapter.gateway}` : ''}`).join(' · ') : '--'}</b></div>
            </div>
          </section>

          <section class="net-card">
            <div class="net-card-head"><span>DNS EGRESS</span><b>{audit.dns.length}</b></div>
            {audit.dns.length ? audit.dns.map((check) => (
              <div key={check.server} class="net-obs-row" data-net-dns-egress={check.server}>
                <span>{displayAddress(check.server, privacy)}</span>
                <b>
                  {check.ok ? (
                    <>
                      {check.resolverIp ?? '--'}
                      {check.lookup?.ok ? ` · ${[check.lookup.asn, check.lookup.org, check.lookup.countryCode].filter(Boolean).join(' · ')}` : ''}
                    </>
                  ) : `${check.error ?? '--'}`}
                </b>
              </div>
            )) : <div class="net-probe-empty">--</div>}
          </section>

          <section class="net-card" data-net-signals>
            <div class="net-card-head">
              <span>{t('net_audit_signals_title')}</span>
              <b>{strong > 0 ? `${strong}` : '0'}</b>
            </div>
            <div class="net-signal-list">
              {signals.map((signal) => (
                <div key={signal.key} class={`net-signal tone-${signal.tone}`} data-net-signal={signal.key}>
                  <i />
                  <span>{t(signal.key)}{signal.detail ? ` · ${signal.detail}` : ''}</span>
                </div>
              ))}
            </div>
            <div class="net-obs-disclaimer">{t('net_audit_not_verdict')}</div>
          </section>
        </>
      ) : (
        <section class="net-card">
          <div class="net-probe-empty">{ui.networkAuditPending ? t('net_audit_pending') : t('net_audit_empty')}</div>
        </section>
      )}

      <section class="net-card" data-net-quality>
        <div class="net-card-head">
          <span>{t('net_quality')}</span>
          <b>{ui.networkQualityPending ? t('net_probe_pending') : quality ? (quality.dryRun ? t('net_audit_dry') : clockTime(quality.generatedAt)) : '10 × 2 TARGETS'}</b>
        </div>
        <div class="net-obs-toolbar">
          <input
            class="net-obs-input"
            type="text"
            value={target}
            maxLength={253}
            spellcheck={false}
            placeholder={t('net_quality_custom')}
            data-net-quality-target
            onInput={(event) => setTarget((event.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="net-probe-btn"
            data-net-action="quality-run"
            disabled={!ui.networkAuditAvailable || blocked}
            onClick={() => engine.requestNetQuality(target)}
          >
            <Icon name="activity" size={13} />
            <span>{t('net_quality_run')}</span>
          </button>
        </div>
        <div class="net-obs-disclaimer">{t('net_quality_scope_hint')}</div>
        {quality ? (
          <div class="net-quality-grid">
            {quality.samples.map((sample) => (
              <div key={`${sample.id}:${sample.target}`} class={`net-quality-row ${sample.ok ? 'is-ok' : 'is-fail'}`} data-net-quality-sample={sample.id}>
                <div class="net-quality-head">
                  <b>{qualityLabel(sample, t)}</b>
                  <em title={sample.target}>{displayAddress(sample.target, privacy)}</em>
                </div>
                {sample.ok ? (
                  <>
                    <div class="net-quality-stats">
                      <span>LOSS <b>{numberText(sample.lossPct)}%</b></span>
                      <span>AVG <b>{numberText(sample.avgMs)} ms</b></span>
                      <span>JITTER <b>{numberText(sample.jitterMs)} ms</b></span>
                    </div>
                    <div class="net-exit-meta">
                      {sample.received ?? 0}/{sample.sent ?? 0} · MIN {numberText(sample.minMs)} / MAX {numberText(sample.maxMs)} ms
                      {sample.sourceIp ? ` · SRC ${displayAddress(sample.sourceIp, privacy)}` : ''}
                    </div>
                  </>
                ) : (
                  <div class="net-exit-note">{sample.reason ?? t('net_probe_failed')}</div>
                )}
              </div>
            ))}
            {!quality.samples.length ? <div class="net-probe-empty">{t('net_quality_empty')}</div> : null}
          </div>
        ) : (
          <div class="net-probe-empty">{t('net_quality_empty')}</div>
        )}
      </section>
    </>
  );
}

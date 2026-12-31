import type { TFunc } from '../../shared/i18n';
import { formatBytes, formatDuration, formatMetricCompact } from '../../shared/metrics';
import type { TelemetrySnapshot } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { useSmoothScale, useSmoothText, type SmoothFormatter, type SmoothScale } from '../liveBindings';
import type { UiState } from '../uiState';
import { activeWindowText, clampPercent, hostDisplay, sourceBadgeText, traceWindowSeconds } from '../uiFormat';
import { Panel } from './Panel';
import { Sparkline } from './Sparkline';

function toneFor(ui: UiState): 'live' | 'sim' | 'offline' {
  if (ui.badge === 'offline') return 'offline';
  return ui.snapshot.source === 'live' ? 'live' : 'sim';
}

export function LeftRail({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const modules = ui.config.appearance.modules;
  return (
    <aside class="rail rail-left">
      <CoreTelemetry ui={ui} t={t} engine={engine} />
      {modules.processes ? <TopProcesses ui={ui} t={t} engine={engine} /> : null}
      <HostFrame ui={ui} t={t} />
    </aside>
  );
}

function tempLabel(snapshot: TelemetrySnapshot): string {
  const value = snapshot.metrics.cpuTemp;
  return value !== null && value > 0 ? `${Math.round(value)}°C` : '--°C';
}

function CoreTelemetry({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const snapshot = ui.displaySnapshot;
  const m = snapshot.metrics;
  const h = snapshot.host;
  const offline = ui.badge === 'offline';
  const traceWindow = traceWindowSeconds(ui.cpuHistory.length);
  const cpu = clampPercent(m.cpuLoad);
  const gpu = m.gpuLoad === null ? 0 : clampPercent(m.gpuLoad);
  const mem = clampPercent(m.memUsedPct);
  const disk = m.diskUsedPct === null ? 0 : clampPercent(m.diskUsedPct);
  const freq = m.cpuFreqGhz !== null ? `${m.cpuFreqGhz.toFixed(2)} GHz` : '-- GHz';
  const temp = tempLabel(snapshot);

  const cpuNumberRef = useSmoothText<HTMLSpanElement>(engine, (s, off) => {
    if (off) return '--';
    return String(Math.round(clampPercent(s.metrics.cpuLoad))).padStart(2, '0');
  });
  const cpuCaptionRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : `${Math.round(clampPercent(s.metrics.cpuLoad))}%`
  ));
  const freqRef = useSmoothText<HTMLSpanElement>(engine, (s, off) => {
    const value = s.metrics.cpuFreqGhz;
    return !off && value !== null ? `${value.toFixed(2)} GHz` : '-- GHz';
  });
  const tempRef = useSmoothText<HTMLSpanElement>(engine, (s) => tempLabel(s));
  const tempChipRef = useSmoothText<HTMLElement>(engine, (s) => tempLabel(s));
  const pingRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    const value = s.metrics.netLatencyMs;
    return !off && value !== null ? `${Math.round(value)} ms` : '-- ms';
  });
  const procCountRef = useSmoothText<HTMLElement>(engine, (s, off) => {
    return !off && s.metrics.processCount > 0 ? String(Math.round(s.metrics.processCount)) : '--';
  });

  const gpuSub: SmoothFormatter = (s, off) => {
    if (off) return '--';
    const vram = s.metrics.gpuVramUsedPct;
    return `${s.host.gpuModel || '--'} · ${vram !== null ? `${Math.round(vram)}% VRAM` : t('vram_short')}`;
  };
  const gpuValue: SmoothFormatter = (s, off) => (
    off ? '--' : formatMetricCompact('gpu.load', s)
  );
  const memSub: SmoothFormatter = (s, off) => (
    off
      ? '--'
      : s.metrics.memTotalBytes > 0
      ? `${formatBytes(s.metrics.memUsedBytes)} / ${formatBytes(s.metrics.memTotalBytes)}`
      : '-- / --'
  );
  const memValue: SmoothFormatter = (s, off) => (
    off ? '--' : formatMetricCompact('mem.usedPct', s)
  );
  const diskSub: SmoothFormatter = (s, off) => (
    off
      ? '--'
      : s.metrics.diskTotalBytes
      ? `${s.host.diskLabel || 'SYS'} · ${formatBytes(s.metrics.diskUsedBytes ?? 0)} / ${formatBytes(s.metrics.diskTotalBytes)}`
      : (s.host.diskLabel || '--')
  );
  const diskValue: SmoothFormatter = (s, off) => (
    off ? '--' : formatMetricCompact('disk.usedPct', s)
  );
  const gpuPct: SmoothScale = (s, off) => (off || s.metrics.gpuLoad === null ? 0 : clampPercent(s.metrics.gpuLoad) / 100);
  const memPct: SmoothScale = (s, off) => (off ? 0 : clampPercent(s.metrics.memUsedPct) / 100);
  const diskPct: SmoothScale = (s, off) => (off || s.metrics.diskUsedPct === null ? 0 : clampPercent(s.metrics.diskUsedPct) / 100);

  const cpuAlert = !offline && m.cpuLoad >= 85;
  return (
    <Panel code="01" title={t('core_telemetry')} badge={sourceBadgeText(ui, t, 'telemetry')} tone={toneFor(ui)} class="panel-telemetry">
      <div class="tele-hero">
        <div class="tele-hero-main">
          <div class="micro-label"><span>{t('cpu_load')}</span><i /></div>
          <div class={`hero-value ${cpuAlert ? 'is-alert' : ''}`}>
            <span class="hero-number" ref={cpuNumberRef}>{offline ? '--' : String(Math.round(cpu)).padStart(2, '0')}</span>
            <span class="hero-unit">%</span>
          </div>
          <div class="hero-sub">
            <span>{h.threads > 0 ? `${h.cores}C / ${h.threads}T` : '--'}</span>
            <i>·</i>
            <span ref={freqRef}>{freq}</span>
            <i>·</i>
            <span ref={tempRef}>{temp}</span>
          </div>
        </div>
        <div class="tele-spark">
          <div class="spark-caption">
            <span>{t('load_trace')}</span>
            <b ref={cpuCaptionRef}>{offline ? '--' : `${Math.round(cpu)}%`}</b>
          </div>
          <Sparkline engine={engine} kind="cpu" height={58} class="spark-cpu" />
          <div class="spark-axis"><span>−{traceWindow}s</span><span>NOW</span></div>
        </div>
      </div>

      <div class="tele-rows">
        <MetricRow label={t('gpu')} sub={gpuSub} value={gpuValue} pct={gpuPct} engine={engine} alert={!offline && m.gpuLoad !== null && m.gpuLoad >= 90} />
        <MetricRow label={t('memory')} sub={memSub} value={memValue} pct={memPct} engine={engine} alert={!offline && m.memUsedPct >= 93} />
        <MetricRow label={t('disk')} sub={diskSub} value={diskValue} pct={diskPct} engine={engine} alert={!offline && m.diskUsedPct !== null && m.diskUsedPct >= 95} />
      </div>

      <div class="tele-chips">
        <div class="tele-chip">
          <span>{t('temp_short')}</span>
          <b ref={tempChipRef}>{temp}</b>
        </div>
        <div class="tele-chip">
          <span>{t('ping_short')}</span>
          <b ref={pingRef}>{m.netLatencyMs !== null && !offline ? `${Math.round(m.netLatencyMs)} ms` : '-- ms'}</b>
        </div>
        <div class="tele-chip">
          <span>{t('proc_short')}</span>
          <b ref={procCountRef}>{!offline && m.processCount > 0 ? String(Math.round(m.processCount)) : '--'}</b>
        </div>
      </div>
    </Panel>
  );
}

function MetricRow({
  label,
  sub,
  value,
  pct,
  engine,
  alert,
}: {
  label: string;
  sub: SmoothFormatter;
  value: SmoothFormatter;
  pct: SmoothScale;
  engine: HudEngine;
  alert: boolean;
}) {
  const snapshot = engine.getDisplaySnapshot();
  const offline = engine.isDisplayOffline();
  const initialSub = sub(snapshot, offline);
  const initialValue = value(snapshot, offline);
  const initialPct = Math.max(0.005, Math.min(1, pct(snapshot, offline)));
  const subRef = useSmoothText<HTMLElement>(engine, sub);
  const valueRef = useSmoothText<HTMLElement>(engine, value);
  const fillRef = useSmoothScale<HTMLElement>(engine, pct);
  return (
    <div class={`metric-row ${alert ? 'is-alert' : ''}`}>
      <div class="metric-top">
        <span class="metric-label">{label}</span>
        <span class="metric-sub" title={initialSub} ref={subRef}>{initialSub}</span>
        <span class="metric-value" ref={valueRef}>{initialValue}</span>
      </div>
      <div class="meter" aria-hidden="true">
        <span class="meter-ticks" />
        <span class="meter-fill" ref={fillRef} style={{ transform: `scaleX(${initialPct.toFixed(4)})` }} />
      </div>
    </div>
  );
}

function findDisplayedProcess(snapshot: TelemetrySnapshot, pid: number, name: string) {
  return snapshot.processes.find((p) => p.pid === pid && p.name === name);
}

function TopProcesses({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const procs = ui.displaySnapshot.processes.slice(0, 6);
  const active = activeWindowText(ui, t);
  return (
    <Panel code="02" title={t('hot_processes')} badge={ui.badge === 'offline' ? t('core_mode_offline') : t('top_processes')} tone="neutral" class="panel-processes">
      {procs.length ? (
        <div class="proc-list">
          {procs.map((p, i) => (
            <ProcessRow key={`${p.pid}-${p.name}`} p={p} index={i} t={t} engine={engine} />
          ))}
        </div>
      ) : (
        <div class="empty-note">{t('no_processes')}</div>
      )}
      <div class="active-window">
        <span class="aw-kicker">{t('active_window')}</span>
        <span class={`aw-text ${active.masked ? 'is-masked' : ''}`} title={active.text}>{active.text}</span>
      </div>
    </Panel>
  );
}

function ProcessRow({
  p,
  index,
  t,
  engine,
}: {
  p: TelemetrySnapshot['processes'][number];
  index: number;
  t: TFunc;
  engine: HudEngine;
}) {
  const snapshot = engine.getDisplaySnapshot();
  const current = findDisplayedProcess(snapshot, p.pid, p.name) ?? p;
  const cpuRef = useSmoothText<HTMLElement>(engine, (s) => (
    `${(findDisplayedProcess(s, p.pid, p.name)?.cpu ?? p.cpu).toFixed(1)}%`
  ));
  const memRef = useSmoothText<HTMLElement>(engine, (s) => (
    `${Math.max(0, findDisplayedProcess(s, p.pid, p.name)?.memMb ?? p.memMb).toFixed(1)} MB`
  ));
  const barRef = useSmoothScale<HTMLElement>(engine, (s) => {
    const proc = findDisplayedProcess(s, p.pid, p.name);
    if (!proc) return 0;
    let maxCpu = 10;
    for (let i = 0; i < s.processes.length && i < 6; i++) maxCpu = Math.max(maxCpu, s.processes[i].cpu);
    return Math.max(0.02, Math.min(1, proc.cpu / maxCpu));
  });
  let initialMax = 10;
  for (let i = 0; i < snapshot.processes.length && i < 6; i++) initialMax = Math.max(initialMax, snapshot.processes[i].cpu);
  return (
    <button
      type="button"
      class={`proc-row ${current.cpu >= 25 ? 'is-hot' : ''}`}
      data-proc-pid={p.pid}
      data-proc-name={p.name}
      aria-haspopup="dialog"
      aria-label={`${p.name} · PID ${p.pid} · ${t('proc_open_hint')}`}
      title={`${p.name} · PID ${p.pid} · ${t('proc_open_hint')}`}
      onClick={() => engine.openProcess(p.pid, p.name)}
    >
      <span class="proc-idx">{String(index + 1).padStart(2, '0')}</span>
      <div class="proc-main">
        <div class="proc-top">
          <span class="proc-name" title={`${p.name} · PID ${p.pid}`}>{p.name}</span>
          <span class="proc-mem" ref={memRef}>{Math.max(0, current.memMb).toFixed(1)} MB</span>
          <span class="proc-cpu" ref={cpuRef}>{current.cpu.toFixed(1)}%</span>
        </div>
        <div class="proc-bar" aria-hidden="true">
          <span ref={barRef} style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, current.cpu / initialMax)).toFixed(4)})` }} />
        </div>
      </div>
    </button>
  );
}

function HostFrame({ ui, t }: { ui: UiState; t: TFunc }) {
  const h = ui.snapshot.host;
  const hd = hostDisplay(ui);
  const vram = h.gpuMemBytes !== null && h.gpuMemBytes > 0 ? ` · ${formatBytes(h.gpuMemBytes)} VRAM` : '';
  const gpuValue = h.gpuModel ? `${h.gpuModel}${vram}` : '--';
  const rows: Array<[string, string, string?]> = [
    [t('host_os'), h.os || '--', 'wide'],
    [t('host_cpu'), h.cpuModel || '--', 'wide'],
    [t('host_gpu'), gpuValue, 'wide'],
    [t('host_uptime'), h.uptimeSec > 0 ? formatDuration(h.uptimeSec) : '--'],
    [t('host_arch'), h.arch || '--'],
    [t('host_cores'), h.cores > 0 ? `${h.cores} / ${h.threads}` : '--'],
    [t('host_mem'), h.totalMemBytes > 0 ? formatBytes(h.totalMemBytes) : '--'],
    [t('host_ip'), hd.ip, hd.masked ? 'masked' : ''],
    [t('host_account'), hd.account, hd.masked ? 'masked' : ''],
  ];
  return (
    <Panel code="03" title={t('host_frame')} badge={hd.masked ? t('masked_label') : 'LOCAL'} tone="neutral" class="panel-host">
      <div class="host-head">
        <span class="host-kicker">NODE</span>
        <span class="host-name" title={h.hostname}>{hd.hostname}</span>
        <span class="host-state"><i />{ui.badge === 'offline' ? 'WAIT' : 'ONLINE'}</span>
      </div>
      <div class="host-grid">
        {rows.map(([label, value, kind]) => (
          <div class={`host-cell ${kind === 'wide' ? 'is-wide' : ''}`} key={label}>
            <span class="host-label">{label}</span>
            <span class={`host-value ${kind === 'masked' ? 'is-masked' : ''}`} title={value}>{value}</span>
          </div>
        ))}
      </div>
      <div class="host-foot">
        <span>{hd.masked ? t('host_masked_note') : 'LOCAL HOST FIELDS'}</span>
        <span>PIPELINE // {ui.badge === 'offline' ? 'OFFLINE' : ui.snapshot.source === 'live' ? 'WS-LOCAL' : 'SIM'}</span>
      </div>
    </Panel>
  );
}

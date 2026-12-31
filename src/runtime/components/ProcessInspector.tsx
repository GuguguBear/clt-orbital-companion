import { useEffect, useRef, useState } from 'preact/hooks';
import type { TFunc } from '../../shared/i18n';
import { formatBytes, formatDuration } from '../../shared/metrics';
import type { TelemetrySnapshot } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import { useSmoothScale, useSmoothText } from '../liveBindings';
import type { UiState } from '../uiState';
import { formatProcessStarted, processPathDisplay } from '../uiFormat';
import { Icon } from '../../ui/Icon';

type ProcessRow = TelemetrySnapshot['processes'][number];

function findProc(snapshot: TelemetrySnapshot, pid: number, name: string): ProcessRow | undefined {
  return snapshot.processes.find((p) => p.pid === pid && p.name === name);
}

function clockTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function ProcessInspector({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const panel = ui.processPanel;
  if (!panel) return null;
  return <ProcessCard key={`${panel.pid}:${panel.name}`} ui={ui} t={t} engine={engine} pid={panel.pid} name={panel.name} />;
}

function ProcessCard({
  ui,
  t,
  engine,
  pid,
  name,
}: {
  ui: UiState;
  t: TFunc;
  engine: HudEngine;
  pid: number;
  name: string;
}) {
  const live = findProc(ui.snapshot, pid, name);
  const display = findProc(ui.displaySnapshot, pid, name);
  const [confirming, setConfirming] = useState(false);
  const lastRef = useRef<ProcessRow | null>(live ?? display ?? null);
  if (live) lastRef.current = live;
  else if (display) lastRef.current = display;
  const known = lastRef.current ?? live ?? display;
  const proc = display ?? live ?? known;
  const exists = Boolean(live || display);
  const pending = ui.processControlPending;
  const canControl = ui.processControlsAvailable;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') engine.closeProcess();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine]);

  useEffect(() => {
    if (!exists) setConfirming(false);
  }, [exists]);

  const cpuRef = useSmoothText<HTMLElement>(engine, (s) => (
    (findProc(s, pid, name)?.cpu ?? known?.cpu ?? 0).toFixed(1)
  ));
  const cpuFillRef = useSmoothScale<HTMLElement>(engine, (s) => {
    const value = findProc(s, pid, name)?.cpu ?? known?.cpu ?? 0;
    return Math.max(0.008, Math.min(1, value / 100));
  });
  const memRef = useSmoothText<HTMLElement>(engine, (s) => (
    formatBytes(Math.max(0, findProc(s, pid, name)?.memMb ?? known?.memMb ?? 0) * 1024 * 1024)
  ));
  const memFillRef = useSmoothScale<HTMLElement>(engine, (s) => {
    const value = findProc(s, pid, name)?.memPct ?? known?.memPct ?? 0;
    return Math.max(0.008, Math.min(1, value / 100));
  });
  const shareRef = useSmoothText<HTMLElement>(engine, (s) => (
    `${Math.max(0, findProc(s, pid, name)?.memPct ?? known?.memPct ?? 0).toFixed(2)}%`
  ));

  if (!proc) return null;

  const privacy = ui.config.privacy;
  const pathDisplay = processPathDisplay(proc.path ?? '', privacy);
  const startedAt = typeof proc.startedAt === 'number' && proc.startedAt > 0 ? proc.startedAt : null;
  const startedText = startedAt ? formatProcessStarted(startedAt) : '--';
  const runtime = startedAt && exists ? formatDuration(Math.max(0, (ui.snapshot.ts - startedAt) / 1000)) : '--';
  const rankIndex = ui.snapshot.processes.findIndex((p) => p.pid === pid && p.name === name);
  const rank = rankIndex >= 0 ? rankIndex + 1 : 0;
  const sourceLabel = ui.badge === 'offline'
    ? t('core_mode_offline')
    : t(ui.snapshot.source === 'live' ? 'live' : 'sim');
  const sampleTime = clockTime(ui.snapshot.ts);
  const needsControlNote = t('proc_need_control');
  const endTitle = !exists
    ? t('proc_missing')
    : !canControl
      ? needsControlNote
      : pending
        ? t('proc_control_pending')
        : t('proc_control_hint');
  const closeOnBackdrop = (event: MouseEvent) => {
    if (event.target === event.currentTarget) engine.closeProcess();
  };

  return (
    <div class="proc-overlay" role="presentation" onClick={closeOnBackdrop}>
      <aside
        class="proc-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`${t('proc_inspect')} · ${name}`}
        data-proc-pid={pid}
        data-proc-name={name}
      >
        <span class="proc-frame-edge" aria-hidden="true" />
        <header class="proc-head">
          <div class="proc-topline">
            <span class="proc-code">PROCESS // {proc.pid} <i>//</i> {t('proc_inspect')}</span>
            <button
              type="button"
              class="drawer-close proc-close"
              data-proc-action="close"
              aria-label={t('proc_close')}
              title={t('proc_close')}
              onClick={() => engine.closeProcess()}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
          <div class="proc-title-row">
            <div class="proc-title-wrap">
              <h2 class="proc-title" title={name}>{name}</h2>
              <div class="proc-source">
                <span class={`proc-source-pill ${ui.snapshot.source === 'live' && exists ? 'is-live' : 'is-sim'}`}><i />{sourceLabel}</span>
                <i>·</i>
                <span>{t('proc_rank')} {rank > 0 ? `#${rank}` : '--'}</span>
                {pathDisplay.masked ? <span class="proc-masktag"><Icon name="shield" size={11} />{t('masked_label')}</span> : null}
              </div>
            </div>
            <div class="proc-hero">
              <span>{t('proc_cpu')}</span>
              <b><span ref={cpuRef}>{(proc.cpu ?? 0).toFixed(1)}</span><em>%</em></b>
              <div class="proc-meter" aria-hidden="true">
                <span ref={cpuFillRef} style={{ transform: `scaleX(${Math.max(0.008, Math.min(1, (proc.cpu ?? 0) / 100)).toFixed(4)})` }} />
              </div>
            </div>
          </div>
        </header>

        <div class="proc-body">
          {!exists ? (
            <div class="proc-missing" role="status"><Icon name="shield" size={13} /><span>{t('proc_missing')}</span></div>
          ) : null}

          <div class="proc-stat-grid">
            <div class="proc-stat proc-stat-mem">
              <span>{t('proc_memory')}</span>
              <b><span ref={memRef}>{formatBytes(Math.max(0, proc.memMb) * 1024 * 1024)}</span></b>
              <div class="proc-meter" aria-hidden="true">
                <span ref={memFillRef} style={{ transform: `scaleX(${Math.max(0.008, Math.min(1, proc.memPct / 100)).toFixed(4)})` }} />
              </div>
              <em><span ref={shareRef}>{Math.max(0, proc.memPct).toFixed(2)}%</span> · {t('proc_mem_share')}</em>
            </div>
            <div class="proc-stat">
              <span>{t('proc_pid')}</span>
              <b>{proc.pid}</b>
              <em>{t('proc_rank')} {rank > 0 ? `#${rank}` : '--'}</em>
            </div>
            <div class="proc-stat">
              <span>{t('proc_runtime')}</span>
              <b>{runtime}</b>
              <em>{t('proc_started')}</em>
            </div>
          </div>

          <div class="proc-info">
            <div class="proc-info-row">
              <span class="proc-info-label">{t('proc_path')}</span>
              <span class={`proc-info-value ${pathDisplay.masked ? 'is-masked' : ''}`} title={pathDisplay.text}>{pathDisplay.text}</span>
            </div>
            <div class="proc-info-row">
              <span class="proc-info-label">{t('proc_started')}</span>
              <span class="proc-info-value">{startedText}</span>
            </div>
            <div class="proc-info-row">
              <span class="proc-info-label">{t('proc_sample')}</span>
              <span class="proc-info-value">{sampleTime} · {sourceLabel}</span>
            </div>
          </div>

          {ui.snapshot.source !== 'live' ? <div class="proc-note">{t('proc_sim_note')}</div> : null}

          <div class={`proc-control-state ${!canControl ? 'is-unavailable' : pending ? 'is-pending' : ''}`}>
            <Icon name={!canControl ? 'lock' : pending ? 'clock' : 'shield'} size={13} />
            <span>{!canControl ? needsControlNote : pending ? t('proc_control_pending') : t('proc_control_hint')}</span>
          </div>

          {confirming ? (
            <div class="proc-confirm" role="alertdialog" aria-label={t('proc_confirm_title')}>
              <div class="proc-confirm-head"><Icon name="shield" size={14} /><b>{t('proc_confirm_title')}</b></div>
              <p>{t('proc_confirm_body', { name, pid })}</p>
              <div class="proc-confirm-actions">
                <button
                  type="button"
                  class="proc-tool"
                  data-proc-action="cancel-kill"
                  disabled={pending}
                  onClick={() => setConfirming(false)}
                >
                  {t('proc_cancel')}
                </button>
                <button
                  type="button"
                  class="proc-tool is-danger"
                  data-proc-action="confirm-kill"
                  disabled={pending || !canControl || !exists}
                  onClick={() => { engine.requestProcessKill(pid, name); }}
                >
                  <Icon name="power" size={13} />
                  <span>{pending ? t('proc_control_pending') : t('proc_confirm_ok')}</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <footer class="proc-foot">
          <div class="proc-tools">
            <button
              type="button"
              class="proc-tool"
              data-proc-action="copy-pid"
              onClick={() => { void engine.copyProcess(pid, name, 'pid'); }}
            >
              <Icon name="copy" size={13} /><span>{t('proc_copy_pid')}</span>
            </button>
            <button
              type="button"
              class="proc-tool"
              data-proc-action="copy-info"
              onClick={() => { void engine.copyProcess(pid, name, 'info'); }}
            >
              <Icon name="file" size={13} /><span>{t('proc_copy_info')}</span>
            </button>
            {pathDisplay.text !== '--' ? (
              <button
                type="button"
                class="proc-tool"
                data-proc-action="copy-path"
                onClick={() => { void engine.copyProcess(pid, name, 'path'); }}
              >
                <Icon name="file" size={13} /><span>{t('proc_copy_path')}</span>
              </button>
            ) : null}
          </div>
          <button
            type="button"
            class="proc-end"
            data-proc-action="end"
            disabled={!canControl || pending || !exists || confirming}
            title={endTitle}
            onClick={() => setConfirming(true)}
          >
            <Icon name="power" size={14} />
            <span>{pending ? t('proc_control_pending') : t('proc_end')}</span>
          </button>
        </footer>
      </aside>
    </div>
  );
}

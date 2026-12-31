import { useEffect, useRef, useState } from 'preact/hooks';
import type { MouseEvent } from 'preact/compat';
import type { TFunc } from '../../shared/i18n';
import { formatMetricCompact } from '../../shared/metrics';
import type { HudEngine } from '../HudEngine';
import { useSmoothText } from '../liveBindings';
import type { UiState } from '../uiState';
import { clockParts, weekdayText } from '../uiFormat';
import { Logo } from '../../ui/Icon';

interface CoreLayout {
  cx: number;
  cy: number;
  R: number;
  corePx: number;
}

/** Absolute floor for every visible typographic element (px). */
const MIN_TEXT_PX = 12;

function computeCoreLayout(w: number, h: number, ring: UiState['config']['appearance']['ring']): CoreLayout {
  const min = Math.min(w, h);
  const R = Math.min(min * 0.405 * ring.scale, (min * 0.5) / 1.17);
  const margin = R * 1.17;
  const rawCx = w / 2 + ring.offsetX * min * 0.85;
  const rawCy = h / 2 + ring.offsetY * min * 0.85;
  const cx = w > margin * 2 ? Math.max(margin, Math.min(w - margin, rawCx)) : w / 2;
  const cy = h > margin * 2 ? Math.max(margin, Math.min(h - margin, rawCy)) : h / 2;
  return { cx, cy, R, corePx: R * 0.43 * 1.74 };
}

function utcOffsetText(): string {
  const off = -new Date().getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

export function HudStage({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    engine.attachCanvas(canvas);
    const apply = () => {
      const rect = stage.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      engine.resizeStage(w, h);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(stage);
    window.addEventListener('resize', apply);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', apply);
      engine.detachCanvas(canvas);
    };
  }, [engine]);

  const ring = ui.config.appearance.ring;
  const layout = size.w > 0 ? computeCoreLayout(size.w, size.h, ring) : null;
  const time = clockParts(ui.now);
  const weekday = weekdayText(ui.now, ui.lang);
  const m = ui.displaySnapshot.metrics;
  const offline = ui.badge === 'offline';
  const hasAlert = ui.slots.some((s) => s.alert && s.enabled);
  const stateKey = ui.badge === 'offline'
    ? 'core_offline'
    : hasAlert
      ? 'core_attention'
      : ui.dndActive
        ? 'core_dnd'
        : ui.stealth
          ? 'core_stealth'
          : 'core_nominal';
  const stateClass = ui.badge === 'offline' ? 'is-offline' : hasAlert ? 'is-alert' : ui.dndActive ? 'is-dnd' : ui.stealth ? 'is-stealth' : 'is-nominal';
  const showClock = ui.config.appearance.modules.clock;
  const linkCount = ui.slots.filter((s) => s.enabled).length;
  const rotationText = `${ring.rotationSpeed.toFixed(2)}°/s ${ring.rotationDirection === 'ccw' ? 'CCW' : 'CW'}`;
  const audioText = ui.audioActive ? 'REACTIVE' : 'IDLE';
  const fs = Math.min(1.15, Math.max(0.85, ui.config.appearance.fonts.scale));
  const ai = ui.ai;
  const aiPhase = ai.phase;
  const aiVisible = ai.connected && aiPhase !== 'idle';
  const aiLabel = aiPhase !== 'idle'
    ? t(`ai_phase_${aiPhase}`)
    : '';
  const aiModelLabel = [ai.provider.toUpperCase(), ai.model].filter(Boolean).join(' · ');
  const aiWaiting = aiPhase === 'thinking'
    ? t('ai_wait_thinking')
    : aiPhase === 'listening'
      ? t('ai_wait_listening')
      : '';
  const coreStyle = layout
    ? {
        left: `${layout.cx}px`,
        top: `${layout.cy}px`,
        width: `${layout.corePx}px`,
        '--core-time': `${Math.max(MIN_TEXT_PX, layout.corePx * 0.188 * fs).toFixed(1)}px`,
        '--core-kicker': `${Math.max(MIN_TEXT_PX, layout.corePx * 0.034 * fs).toFixed(1)}px`,
        '--core-date': `${Math.max(MIN_TEXT_PX, layout.corePx * 0.035 * fs).toFixed(1)}px`,
        '--core-state': `${Math.max(MIN_TEXT_PX, layout.corePx * 0.032 * fs).toFixed(1)}px`,
        '--core-mini': `${Math.max(MIN_TEXT_PX, layout.corePx * 0.031 * fs).toFixed(1)}px`,
        '--core-temp': `${Math.max(MIN_TEXT_PX, layout.corePx * 0.028 * fs).toFixed(1)}px`,
        '--core-gap': `${Math.max(5.5, layout.corePx * 0.021 * fs).toFixed(1)}px`,
      } as Record<string, string>
    : undefined;

  const miniCpuRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : formatMetricCompact('cpu.load', s)
  ));
  const miniGpuRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : formatMetricCompact('gpu.load', s)
  ));
  const miniMemRef = useSmoothText<HTMLElement>(engine, (s, off) => (
    off ? '--' : formatMetricCompact('mem.usedPct', s)
  ));
  const coreTempRef = useSmoothText<HTMLDivElement>(engine, (s) => {
    const temp = s.metrics.cpuTemp;
    return `THERMAL // ${temp !== null && temp > 0 ? `${Math.round(temp)}°C` : '--'}`;
  });

  const move = (e: MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    engine.updateHoverFromPointer(e.clientX - rect.left, e.clientY - rect.top, e.clientX, e.clientY);
  };
  const click = (e: MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    engine.handleStageClick(e.clientX - rect.left, e.clientY - rect.top);
  };

  return (
    <section class="hud-stage" ref={stageRef} aria-label="Orbital HUD">
      <canvas
        ref={canvasRef}
        class="hud-canvas"
        onMouseMove={move}
        onMouseLeave={() => engine.clearHover()}
        onClick={click}
      />

      <div class="stage-furniture" aria-hidden="true">
        <span class="sf-corner sf-tl" />
        <span class="sf-corner sf-tr" />
        <span class="sf-corner sf-bl" />
        <span class="sf-corner sf-br" />
        <div class="sf-note sf-note-tl">
          <span>SLOTS // {String(ui.slots.length).padStart(2, '0')}</span>
          <b>ROT {rotationText}</b>
        </div>
        <div class="sf-note sf-note-tr">
          <span>{t('topology_audio')}</span>
          <b>{audioText} // {String(ui.effectiveFps).padStart(2, '0')} FPS</b>
        </div>
        <div class="sf-note sf-note-bl">
          <span>{t('topology_links')}</span>
          <b>{String(linkCount).padStart(2, '0')} CH // {ui.badge === 'offline' ? 'OFFLINE' : 'FLOWING'}</b>
        </div>
        <div class="sf-note sf-note-br">
          <span>RING Ø</span>
          <b>{layout ? `${String(Math.round(layout.R)).padStart(3, '0')} PX` : '---'} // {size.w}×{size.h}</b>
        </div>
      </div>

      {layout ? (
        <div
          class="hud-core"
          style={coreStyle}
          aria-hidden="true"
        >
          {showClock ? (
            <>
              <div class="core-kicker">
                <span>{t('core_local_time')}</span>
                <i />
                <span>{utcOffsetText()}</span>
              </div>
              <div class="core-time">
                {time.hh}:{time.mm}
                <em>:{time.ss}</em>
              </div>
              <div class="core-date">
                <span>{time.date}</span>
                <i>·</i>
                <span>{weekday}</span>
              </div>
            </>
          ) : (
            <div class="core-emblem">
              <Logo size={Math.max(44, layout.corePx * 0.2)} />
              <span>{t('core_clock_hidden')}</span>
            </div>
          )}
          <div class="core-rule">
            <i />
            <b />
            <i />
          </div>
          <div class={`core-state ${stateClass}`}>
            <span class="core-state-dot" />
            <span>{t(stateKey)}</span>
          </div>
          <div class="core-mini">
            <span><i>CPU</i><b ref={miniCpuRef}>{offline ? '--' : formatMetricCompact('cpu.load', ui.displaySnapshot)}</b></span>
            <em />
            <span><i>GPU</i><b ref={miniGpuRef}>{offline ? '--' : formatMetricCompact('gpu.load', ui.displaySnapshot)}</b></span>
            <em />
            <span><i>MEM</i><b ref={miniMemRef}>{offline ? '--' : formatMetricCompact('mem.usedPct', ui.displaySnapshot)}</b></span>
          </div>
          <div class="core-temp" ref={coreTempRef}>THERMAL // {m.cpuTemp !== null && m.cpuTemp > 0 ? `${Math.round(m.cpuTemp)}°C` : '--'}</div>
        </div>
      ) : null}

      {aiVisible ? (
        <div
          class={`hud-ai is-${aiPhase}${ui.stealth ? ' is-stealth' : ''}${ui.config.appearance.motion.level === 'static' ? ' is-still' : ''}`}
          data-phase={aiPhase}
          role="status"
          aria-live="polite"
          aria-label={`${t('ai_status_aria')}: ${aiLabel}`}
        >
          <div class="hud-ai-head">
            <span class="hud-ai-signal" aria-hidden="true" />
            <span class="hud-ai-phase">AI // {aiLabel}</span>
            {aiModelLabel ? <span class="hud-ai-model" title={aiModelLabel}>{aiModelLabel}</span> : null}
          </div>
          {ui.stealth ? (
            <p class="hud-ai-private">
                {t('ai_dialogue_hidden')}
            </p>
          ) : (
            <>
              {ai.userText ? (
                <p class="hud-ai-user">
                    <span>{t('ai_you')}</span>
                  {ai.userText}
                </p>
              ) : null}
              {ai.assistantText ? (
                <p class="hud-ai-reply">{ai.assistantText}</p>
              ) : aiWaiting ? (
                <p class="hud-ai-waiting">{aiWaiting}</p>
              ) : null}
              {aiPhase === 'error' ? (
                <p class="hud-ai-error">{ai.error || t('ai_error_default')}</p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

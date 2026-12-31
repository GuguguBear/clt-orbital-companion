import { rgba } from '../shared/color';
import type { Palette } from '../shared/types';

export type ScopeKind = 'cpu' | 'network';

export interface ScopeDrawInput {
  colors: Palette;
  cpuHistory: number[];
  netDownHistory: number[];
  netUpHistory: number[];
  currentCpu: number;
  currentNetDown: number;
  currentNetUp: number;
  headAge: number;
  sampleInterval: number;
  windowSec: number;
  elapsed: number;
  ambient: boolean;
}

interface ScopeStyles {
  key: string;
  grid: string;
  primary: string;
  accent: string;
  fillPrimary: string;
  fillAccent: string;
  areaPrimary: CanvasGradient | null;
  areaAccent: CanvasGradient | null;
  sweepPrimary: CanvasGradient | null;
  sweepAccent: CanvasGradient | null;
}

interface ScopeBinding {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  kind: ScopeKind;
  width: number;
  height: number;
  styles: ScopeStyles | null;
}

const PAD_Y = 2.5;

/**
 * Tiny phosphor-style traces that share the HUD's single rAF budget.
 *
 * History is sampled at a fixed cadence by HudEngine. The fractional head age
 * shifts every point continuously between samples, so the trace scrolls at the
 * display's real frame rate instead of advancing once per sample. Canvas uses
 * CSS pixels for the same Wallpaper Engine performance semantics as the ring.
 */
export class TelemetryScopes {
  private bindings = new Set<ScopeBinding>();
  private byCanvas = new WeakMap<HTMLCanvasElement, ScopeBinding>();
  private netAutoMax = 1;
  private hasNetAutoMax = false;

  attach(canvas: HTMLCanvasElement, kind: ScopeKind): () => void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => undefined;
    const binding: ScopeBinding = {
      canvas,
      ctx,
      kind,
      width: 0,
      height: 0,
      styles: null,
    };
    this.bindings.add(binding);
    this.byCanvas.set(canvas, binding);
    this.resizeCanvas(binding, Math.max(1, Math.round(canvas.clientWidth)), Math.max(1, Math.round(canvas.clientHeight)));
    return () => {
      this.bindings.delete(binding);
      this.byCanvas.delete(canvas);
    };
  }

  resize(canvas: HTMLCanvasElement, width: number, height: number): boolean {
    const binding = this.byCanvas.get(canvas);
    if (!binding) return false;
    return this.resizeCanvas(binding, width, height);
  }

  hasBindings(): boolean {
    return this.bindings.size > 0;
  }

  /** Reset the adaptive network scale when the live source changes. */
  resetScale(): void {
    this.hasNetAutoMax = false;
    this.netAutoMax = 1;
  }

  draw(input: ScopeDrawInput): void {
    if (!this.bindings.size) return;
    this.updateNetworkScale(input);
    for (const binding of this.bindings) {
      this.drawBinding(binding, input);
    }
  }

  private resizeCanvas(binding: ScopeBinding, width: number, height: number): boolean {
    const w = Math.max(1, Math.min(4096, Math.round(width)));
    const h = Math.max(1, Math.min(2048, Math.round(height)));
    if (binding.width === w && binding.height === h) return false;
    binding.width = w;
    binding.height = h;
    binding.canvas.width = w;
    binding.canvas.height = h;
    binding.styles = null;
    return true;
  }

  private updateNetworkScale(input: ScopeDrawInput): void {
    let peak = Math.max(0, input.currentNetDown, input.currentNetUp);
    const down = input.netDownHistory;
    const up = input.netUpHistory;
    for (let i = 0; i < down.length; i++) if (down[i] > peak) peak = down[i];
    for (let i = 0; i < up.length; i++) if (up[i] > peak) peak = up[i];
    const target = Math.max(1, peak * 1.15);
    if (!this.hasNetAutoMax) {
      this.netAutoMax = target;
      this.hasNetAutoMax = true;
      return;
    }
    if (!input.ambient) {
      this.netAutoMax = target;
      return;
    }
    // Fast attack keeps spikes visible; slow release avoids a pumping Y axis.
    const tau = target > this.netAutoMax ? 0.16 : 1.5;
    const k = 1 - Math.exp(-Math.max(0, input.elapsed) / tau);
    this.netAutoMax += (target - this.netAutoMax) * k;
    if (Math.abs(target - this.netAutoMax) <= target * 1e-4) this.netAutoMax = target;
  }

  private drawBinding(binding: ScopeBinding, input: ScopeDrawInput): void {
    const { ctx, width: w, height: h } = binding;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const styles = this.stylesFor(binding, input.colors);

    /* horizontal + soft vertical graticule */
    ctx.lineWidth = 1;
    ctx.strokeStyle = styles.grid;
    ctx.beginPath();
    for (let i = 1; i <= 3; i++) {
      const y = Math.round((h * (i / 4)) + 0.5);
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    for (let i = 1; i <= 4; i++) {
      const x = Math.round((w * (i / 5)) + 0.5);
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    ctx.stroke();

    if (binding.kind === 'cpu') {
      this.drawSeries(
        ctx, input.cpuHistory, input.currentCpu, w, h, input,
        100, styles.sweepAccent, styles.areaAccent ?? styles.fillAccent, styles.accent, true, 1.8,
      );
      return;
    }

    this.drawSeries(
      ctx, input.netDownHistory, input.currentNetDown, w, h, input,
      Math.max(1, this.netAutoMax), styles.sweepPrimary, styles.areaPrimary ?? styles.fillPrimary, styles.primary, true, 1.7,
    );
    this.drawSeries(
      ctx, input.netUpHistory, input.currentNetUp, w, h, input,
      Math.max(1, this.netAutoMax), styles.sweepAccent, styles.areaAccent ?? styles.fillAccent, styles.accent, true, 1.4,
    );
  }

  private stylesFor(binding: ScopeBinding, colors: Palette): ScopeStyles {
    const key = `${colors.primary}|${colors.accent}|${colors.alert}|${binding.width}|${binding.height}`;
    if (binding.styles?.key === key) return binding.styles;
    const ctx = binding.ctx;
    const styles: ScopeStyles = {
      key,
      grid: rgba(colors.primary, 0.065),
      primary: colors.primary,
      accent: colors.accent,
      fillPrimary: rgba(colors.primary, 0.055),
      fillAccent: rgba(colors.accent, 0.065),
      areaPrimary: areaGradient(ctx, binding.height, colors.primary),
      areaAccent: areaGradient(ctx, binding.height, colors.accent),
      sweepPrimary: sweepGradient(ctx, binding.width, colors.primary),
      sweepAccent: sweepGradient(ctx, binding.width, colors.accent),
    };
    binding.styles = styles;
    return styles;
  }

  private drawSeries(
    ctx: CanvasRenderingContext2D,
    values: number[],
    currentValue: number,
    w: number,
    h: number,
    input: ScopeDrawInput,
    ceiling: number,
    stroke: CanvasGradient | null,
    fill: string | CanvasGradient,
    headColor: string,
    withFill: boolean,
    lineWidth: number,
  ): void {
    const n = values.length;
    if (n === 0) return;
    const maxValue = Math.max(1, ceiling);
    const windowSec = Math.max(0.1, input.windowSec);
    const interval = Math.max(0.01, input.sampleInterval);
    const headAge = Math.max(0, Math.min(interval, input.headAge));
    const innerH = Math.max(0, h - PAD_Y * 2);
    const yOf = (value: number): number => {
      const ratio = Math.max(0, Math.min(1, value / maxValue));
      return PAD_Y + innerH * (1 - ratio);
    };
    const headX = w;
    const headY = yOf(Math.max(0, currentValue));
    const lastX = w - (w * headAge) / windowSec;

    if (withFill) {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        const age = headAge + (n - 1 - i) * interval;
        if (age > windowSec) continue;
        const x = w - (w * age) / windowSec;
        const y = yOf(values[i]);
        if (!started) {
          ctx.moveTo(x, h);
          ctx.lineTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      if (started) {
        ctx.lineTo(lastX, yOf(values[n - 1]));
        ctx.lineTo(headX, headY);
        ctx.lineTo(headX, h);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
      }
    }

    const trace = (): void => {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        const age = headAge + (n - 1 - i) * interval;
        if (age > windowSec) continue;
        const x = w - (w * age) / windowSec;
        const y = yOf(values[i]);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      if (!started) return;
      ctx.lineTo(lastX, yOf(values[n - 1]));
      ctx.lineTo(headX, headY);
      ctx.stroke();
    };

    /* phosphor halo + crisp sweep-faded trace (no shadowBlur) */
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const gradient = stroke ?? headColor;
    ctx.strokeStyle = gradient;
    ctx.globalAlpha = 0.1;
    ctx.lineWidth = lineWidth * 3.2;
    trace();
    ctx.globalAlpha = 0.94;
    ctx.lineWidth = lineWidth;
    trace();
    ctx.restore();

    /* live sample head */
    ctx.save();
    ctx.fillStyle = headColor;
    ctx.globalAlpha = 0.18;
    ctx.beginPath();
    ctx.arc(headX - 1.5, headY, lineWidth * 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.beginPath();
    ctx.arc(headX - 1.5, headY, lineWidth + 0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function sweepGradient(ctx: CanvasRenderingContext2D, width: number, hex: string): CanvasGradient | null {
  try {
    const g = ctx.createLinearGradient(0, 0, width, 0);
    g.addColorStop(0, rgba(hex, 0));
    g.addColorStop(0.3, rgba(hex, 0.38));
    g.addColorStop(0.76, rgba(hex, 0.86));
    g.addColorStop(1, rgba(hex, 1));
    return g;
  } catch {
    return null;
  }
}

function areaGradient(ctx: CanvasRenderingContext2D, height: number, hex: string): CanvasGradient | null {
  try {
    const g = ctx.createLinearGradient(0, 0, 0, Math.max(1, height));
    g.addColorStop(0, rgba(hex, 0.16));
    g.addColorStop(0.55, rgba(hex, 0.055));
    g.addColorStop(1, rgba(hex, 0));
    return g;
  } catch {
    return null;
  }
}

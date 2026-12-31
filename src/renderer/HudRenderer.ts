import { rgba } from '../shared/color';
import { hudDisplayFontStack, hudMonoFontStack } from '../shared/fonts';
import type { AiPhase, AppearanceConfig, HudConfig, Language, SlotBinding } from '../shared/types';
import type { SlotRuntime } from '../runtime/slotRuntime';
import { NeuralNetwork, type NeuralSceneDiagnostics } from './neural';

const TAU = Math.PI * 2;
const TOP = -Math.PI / 2;
/** Canvas labels use CSS pixels; never render a label below this size. */
const MIN_TEXT_PX = 12;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const fract = (v: number) => v - Math.floor(v);
const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
};

type ColorRole = 'primary' | 'accent' | 'alert';

function makeRamp(hex: string): string[] {
  const out: string[] = new Array(101);
  for (let i = 0; i <= 100; i++) out[i] = rgba(hex, i / 100);
  return out;
}

function makeGlowSprite(hex: string): HTMLCanvasElement {
  const size = 96;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, rgba(hex, 0.95));
  g.addColorStop(0.16, rgba(hex, 0.62));
  g.addColorStop(0.42, rgba(hex, 0.2));
  g.addColorStop(0.72, rgba(hex, 0.05));
  g.addColorStop(1, rgba(hex, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

interface BarDef {
  /** Angular offset from the start of this sector (includes inner padding). */
  offset: number;
  height: number;
  cls: 0 | 1 | 2;
  phase: number;
}

interface FlowDef {
  targetIndex: number;
  c1Off: number;
  c1R: number;
  c2Off: number;
  c2R: number;
  endOff: number;
  endR: number;
  phase: number;
  speed: number;
}

/** A permanent basal axon from a sensory sector to the core's bezel. */
interface BasalDef {
  c1Off: number;
  c1R: number;
  c2Off: number;
  c2R: number;
  endOff: number;
  endR: number;
}

export type HitResult =
  | { kind: 'slot'; slotId: string; index: number }
  | { kind: 'core' };

export interface DrawInput {
  nowMs: number;
  elapsed: number;
  animTime: number;
  audioBands: Float32Array;
  audioEnergy: number;
  audioBass: number;
  audioMid: number;
  audioHigh: number;
  audioActive: boolean;
  ambient: boolean;
  tier: AppearanceConfig['motion']['performanceTier'];
  /** Live AI Bridge phase; 'idle' when not connected or idle. */
  aiPhase: AiPhase;
}

/**
 * Canvas renderer for the orbital HUD.
 *
 * Performance rules (matching the Wallpaper Engine web reference):
 *  - Canvas resolution follows CSS pixels (window.innerWidth / ResizeObserver), never devicePixelRatio.
 *  - Chassis and base barcode matrix are offscreen-cached and redrawn only on resize/config changes.
 *  - No shadowBlur / ctx.filter. Glows come from pre-rendered radial sprites with additive blending.
 *  - No per-frame object/array/gradient allocations in the draw path.
 *  - All easing is exponential in wall-clock elapsed; orbital positions use continuous animation time.
 */
export class HudRenderer {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private config: HudConfig | null = null;
  private appearance: AppearanceConfig | null = null;
  private slots: SlotRuntime[] = [];
  private lang: Language = 'zh';

  private cx = 0;
  private cy = 0;
  private R = 0;
  private coreR = 0;
  private labelR = 0;
  private step = 0;
  private baseCenters: Float32Array = new Float32Array(0);
  private flows: FlowDef[] = [];
  private basals: Array<BasalDef | null> = [];
  private neural = new NeuralNetwork(48);
  private neuralNodesPerFlow = 2;
  private neuralExtraBranches = false;
  private neuralNodeCount = 0;
  private neuralBranchCount = 0;
  private neuralBasalCount = 0;
  private neuralCoreConnections = 0;
  private neuralCoreGapPx = 0;
  private neuralWasAmbient = true;
  private aiInjectCooldown = 0;
  private aiInjectSeq = 0;
  private branchTipX = new Float32Array(0);
  private branchTipY = new Float32Array(0);
  private branchGlow = new Float32Array(0);
  private branchHue = new Uint8Array(0);
  private nodeX = new Float32Array(0);
  private nodeY = new Float32Array(0);
  private nodeGlow = new Float32Array(0);
  private nodeGlowSize = new Float32Array(0);
  private nodeHue = new Uint8Array(0);
  private branchTipScratchX = 0;
  private branchTipScratchY = 0;
  private bars: BarDef[][] = [];
  private classWidths: [number, number, number] = [1, 1.5, 2];
  private flowStartR = 0;
  private flowOrbitR = 0;
  private barBaseR = 0;
  private barBandH = 0;
  private labelMode: 'two' | 'single' | 'compact' = 'two';
  /** Opt-in "11 — FIBER FIELD" rendering. Every branch must stay inactive for the other ten themes. */
  private fiberMode = false;
  private fiberBedCanvas: HTMLCanvasElement | null = null;
  private fiberBundleCount = 0;
  private fiberStrandCount = 0;
  private fiberBeadCount = 0;
  private fiberBurstFrames = 0;
  private fiberSpikeCount = 0;

  private ramps: Record<ColorRole, string[]> = {
    primary: makeRamp('#edf1f5'),
    accent: makeRamp('#9bcfeb'),
    alert: makeRamp('#ff6b57'),
  };
  private primarySprite: HTMLCanvasElement;
  private accentSprite: HTMLCanvasElement;
  private alertSprite: HTMLCanvasElement;

  private chassisCanvas: HTMLCanvasElement | null = null;
  private matrixCanvas: HTMLCanvasElement | null = null;
  private cacheHalf = 0;

  private fonts = {
    code: '500 10px "JetBrains Mono", "Cascadia Mono", "Microsoft YaHei UI", monospace',
    label: '500 11px "Rajdhani", "Microsoft YaHei UI", "PingFang SC", sans-serif',
    value: '600 14px "Rajdhani", "Microsoft YaHei UI", "PingFang SC", sans-serif',
    scale: '500 9px "JetBrains Mono", "Cascadia Mono", monospace',
  };
  private fontScale = 1;
  private lineScale = 1;
  private labelSizes = { code: 10, label: 11, value: 14, scale: 9 };

  private rotation = 0;
  private hoverIndex = -1;
  private focusIndex = -1;
  private coreHovered = false;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.primarySprite = makeGlowSprite('#edf1f5');
    this.accentSprite = makeGlowSprite('#9bcfeb');
    this.alertSprite = makeGlowSprite('#ff6b57');
  }

  /* ------------------------------------------------------------------ */
  /* Configuration + geometry                                            */
  /* ------------------------------------------------------------------ */

  setConfig(config: HudConfig, slots: SlotRuntime[], lang: Language): void {
    this.config = config;
    this.appearance = config.appearance;
    this.slots = slots;
    this.lang = lang;
    this.fiberMode = config.appearance.architecture === 'fiber';
    this.fiberBurstFrames = 0;
    this.fiberSpikeCount = 0;
    const a = config.appearance;
    this.ramps.primary = makeRamp(a.colors.primary);
    this.ramps.accent = makeRamp(a.colors.accent);
    this.ramps.alert = makeRamp(a.colors.alert);
    this.primarySprite = makeGlowSprite(a.colors.primary);
    this.accentSprite = makeGlowSprite(a.colors.accent);
    this.alertSprite = makeGlowSprite(a.colors.alert);
    this.fontScale = a.fonts.scale;
    this.applyFonts();
    if (this.w > 0 && this.h > 0) {
      this.rebuildGeometry();
      this.rebuildCaches();
    }
    this.hoverIndex = -1;
    this.focusIndex = -1;
    this.coreHovered = false;
  }

  private applyFonts(): void {
    const a = this.appearance;
    if (!a) return;
    const display = hudDisplayFontStack(this.lang, a.fonts.display);
    const mono = hudMonoFontStack(this.lang, a.fonts.mono);
    const s = this.labelSizes;
    this.fonts.code = `500 ${s.code.toFixed(1)}px ${mono}`;
    this.fonts.label = `600 ${s.label.toFixed(1)}px ${display}`;
    this.fonts.value = `600 ${s.value.toFixed(1)}px ${display}`;
    this.fonts.scale = `500 ${s.scale.toFixed(1)}px ${mono}`;
  }

  /** Canvas size is in CSS pixels. Wallpaper Engine maps CSS pixels to screen pixels. */
  resize(width: number, height: number): void {
    const w = Math.max(240, Math.round(width));
    const h = Math.max(240, Math.round(height));
    if (w === this.w && h === this.h) return;
    this.w = w;
    this.h = h;
    this.ctx.canvas.width = w;
    this.ctx.canvas.height = h;
    if (this.config && this.appearance) {
      this.rebuildGeometry();
      this.rebuildCaches();
    }
  }

  private rebuildGeometry(): void {
    const a = this.appearance;
    if (!a) return;
    const w = this.w;
    const h = this.h;
    const min = Math.min(w, h);
    const ring = a.ring;
    this.R = Math.min(min * 0.405 * ring.scale, (min * 0.5) / 1.17);
    const margin = this.R * 1.17;
    const rawCx = w / 2 + ring.offsetX * min * 0.85;
    const rawCy = h / 2 + ring.offsetY * min * 0.85;
    this.cx = w > margin * 2 ? clamp(rawCx, margin, w - margin) : w / 2;
    this.cy = h > margin * 2 ? clamp(rawCy, margin, h - margin) : h / 2;
    const R = this.R;
    this.coreR = R * 0.43;
    this.labelR = R * 1.125;
    this.barBaseR = R * 0.868;
    this.barBandH = R * 0.132;
    this.flowStartR = R * 0.745;
    this.flowOrbitR = R * 0.43;
    const n = this.slots.length;
    this.step = n > 0 ? TAU / n : TAU;
    this.lineScale = clamp(R / 410, 0.82, 1.22);

    const base = this.labelSizes;
    const densityScale = n > 44 ? 0.82 : n > 30 ? 0.9 : 1;
    base.code = clamp(11.2 * a.fonts.scale * densityScale * clamp(R / 440, 0.86, 1.18), MIN_TEXT_PX, 15.5);
    base.label = clamp(12.6 * a.fonts.scale * densityScale * clamp(R / 440, 0.86, 1.18), MIN_TEXT_PX, 17.5);
    base.value = clamp(16.0 * a.fonts.scale * clamp(R / 440, 0.86, 1.25), MIN_TEXT_PX, 22);
    base.scale = clamp(9.4 * clamp(R / 440, 0.84, 1.2), MIN_TEXT_PX, 14);
    this.applyFonts();
    /* 12 px labels take more tangential room. Two lines for <=24, an adaptive
       single line through 48, and index-only labels at the densest 49-64 pack. */
    this.labelMode = n <= 24 ? 'two' : n <= 48 ? 'single' : 'compact';

    this.baseCenters = new Float32Array(n);
    for (let i = 0; i < n; i++) this.baseCenters[i] = (i + 0.5) * this.step;

    /* Flow layout */
    const idToIndex = new Map<string, number>();
    this.slots.forEach((s, i) => idToIndex.set(s.binding.id, i));
    this.flows = new Array(n);
    this.basals = new Array(n).fill(null);
    const dir = ring.rotationDirection === 'ccw' ? -1 : 1;
    for (let i = 0; i < n; i++) {
      const binding = this.slots[i].binding;
      const targetId = binding.flowTarget;
      let targetIndex = targetId === 'core' ? -1 : idToIndex.get(targetId) ?? -1;
      let delta = 0;
      if (targetIndex >= 0) {
        if (targetIndex === i) targetIndex = -1;
        else {
          delta = this.baseCenters[targetIndex] - this.baseCenters[i];
          while (delta > Math.PI) delta -= TAU;
          while (delta < -Math.PI) delta += TAU;
          if (Math.abs(delta) < 0.01) targetIndex = -1;
        }
      }
      if (targetIndex >= 0) {
        this.flows[i] = {
          targetIndex,
          c1Off: delta * 0.3,
          c1R: R * 0.555,
          c2Off: delta * 0.7,
          c2R: R * 0.555,
          endOff: delta,
          endR: R * 0.745,
          phase: hash(i * 7.31 + 1.2),
          speed: 0.86 + 0.28 * hash(i * 4.77),
        };
        /* A configured slot-to-slot link is a lateral synapse. Every neuron also
           keeps a basal axon anchored into the core, so no cluster is left
           floating on the outer ring. */
        const basalSwirl = dir * (0.26 + 0.3 * hash(i * 5.37 + 0.8));
        this.basals[i] = {
          c1Off: basalSwirl * 0.18,
          c1R: R * (0.632 + 0.018 * hash(i * 3.91 + 1.4)),
          c2Off: basalSwirl * 0.64,
          c2R: R * (0.486 + 0.022 * hash(i * 8.23 + 0.6)),
          endOff: basalSwirl,
          endR: R * 0.438,
        };
      } else {
        const swirl = dir * (0.3 + 0.3 * hash(i * 3.17 + 0.4));
        this.flows[i] = {
          targetIndex: -1,
          c1Off: swirl * 0.16,
          c1R: R * 0.635,
          c2Off: swirl * 0.8,
          c2R: R * 0.512,
          endOff: swirl,
          endR: R * 0.438,
          phase: hash(i * 7.31 + 1.2),
          speed: 0.86 + 0.28 * hash(i * 4.77),
        };
      }
    }

    /* Barcode bar layout (constant classes allow batched strokes per sector) */
    const tier = a.motion.performanceTier;
    const density = ring.matrixDensity;
    const tierPx = tier === 'eco' ? 0.9 : tier === 'quality' ? 1.08 : 1;
    const desiredPitchPx = clamp((3.35 / density) * clamp(R / 420, 0.86, 1.2) * tierPx, 1.65, 6.5);
    const occupiedArcPx = this.step * 0.72 * R * 0.93;
    const maxBars = tier === 'eco' ? 18 : tier === 'quality' ? 28 : 24;
    const barCount = clamp(Math.floor(occupiedArcPx / desiredPitchPx), 3, maxBars);
    const pitchRad = (this.step * 0.72) / barCount;
    const padRad = this.step * 0.14;
    const actualPitchPx = occupiedArcPx / barCount;
    this.classWidths = [
      Math.max(0.85, actualPitchPx * 0.25),
      Math.max(1.25, actualPitchPx * 0.38),
      Math.max(1.65, actualPitchPx * 0.52),
    ];
    this.bars = new Array(n);
    for (let i = 0; i < n; i++) {
      const defs: BarDef[] = new Array(barCount);
      for (let j = 0; j < barCount; j++) {
        const h = hash(i * 13.13 + j * 4.71 + 2.1);
        const cls: 0 | 1 | 2 = h < 0.34 ? 0 : h < 0.7 ? 1 : 2;
        defs[j] = {
          offset: padRad + (j + 0.5) * pitchRad,
          height: 0.58 + 0.42 * hash(i * 5.91 + j * 9.77 + 0.3),
          cls,
          phase: hash(i * 2.73 + j * 6.19) * TAU,
        };
      }
      this.bars[i] = defs;
    }

    /* Neural geometry: fixed node/dendrite budgets follow tier, slot count and density. */
    let nodesPerFlow = tier === 'eco' ? 1 : tier === 'quality' && n <= 36 ? 3 : 2;
    if (n > 44 || a.motion.level === 'calm') nodesPerFlow = Math.min(nodesPerFlow, 2);
    if (density < 0.55) nodesPerFlow = 1;
    this.neuralNodesPerFlow = nodesPerFlow;
    this.neuralExtraBranches = tier !== 'eco' && n <= 40 && density > 0.75 && a.motion.level !== 'calm';
    let nodes = 0;
    let branches = 0;
    for (let i = 0; i < n; i++) {
      if (!this.slots[i].binding.enabled) continue;
      nodes += nodesPerFlow;
      branches += 1 + (this.neuralExtraBranches && this.flows[i].targetIndex === -1 ? 1 : 0);
    }
    this.neuralNodeCount = nodes;
    this.neuralBranchCount = branches;
    this.nodeX = new Float32Array(nodes);
    this.nodeY = new Float32Array(nodes);
    this.nodeGlow = new Float32Array(nodes);
    this.nodeGlowSize = new Float32Array(nodes);
    this.nodeHue = new Uint8Array(nodes);
    this.branchTipX = new Float32Array(branches);
    this.branchTipY = new Float32Array(branches);
    this.branchGlow = new Float32Array(branches);
    this.branchHue = new Uint8Array(branches);
    this.neuralBasalCount = 0;
    this.neuralCoreConnections = 0;
    let maxTerminalR = 0;
    for (let i = 0; i < n; i++) {
      if (!this.slots[i].binding.enabled) continue;
      if (this.basals[i]) this.neuralBasalCount += 1;
      if (this.basals[i] || this.flows[i].targetIndex === -1) this.neuralCoreConnections += 1;
      const terminal = this.flows[i].targetIndex === -1 ? this.flows[i] : this.basals[i];
      if (terminal && terminal.endR > maxTerminalR) maxTerminalR = terminal.endR;
    }
    this.neuralCoreGapPx = Math.max(0, maxTerminalR - R * 0.441);
    this.neural.configure(n, this.flows);
    this.neuralWasAmbient = true;
  }

  /* ------------------------------------------------------------------ */
  /* Offscreen static caches                                             */
  /* ------------------------------------------------------------------ */

  private rebuildCaches(): void {
    if (!this.appearance || this.R <= 0) return;
    const half = Math.ceil(this.R * 1.125 + 18);
    this.cacheHalf = half;
    const size = half * 2;
    const chassis = document.createElement('canvas');
    chassis.width = size;
    chassis.height = size;
    this.chassisCanvas = chassis;
    this.drawChassis(chassis, half);
    const matrix = document.createElement('canvas');
    matrix.width = size;
    matrix.height = size;
    this.matrixCanvas = matrix;
    this.drawMatrixCache(matrix, half);
    if (this.fiberMode) {
      const fiber = document.createElement('canvas');
      fiber.width = size;
      fiber.height = size;
      this.fiberBedCanvas = fiber;
      this.drawFiberBed(fiber, half);
    } else {
      this.fiberBedCanvas = null;
      this.fiberBundleCount = 0;
      this.fiberStrandCount = 0;
      this.fiberBeadCount = 0;
    }
  }

  private drawChassis(canvas: HTMLCanvasElement, half: number): void {
    const ctx = canvas.getContext('2d');
    if (!ctx || !this.appearance) return;
    const R = this.R;
    const pr = this.ramps.primary;
    const ac = this.ramps.accent;
    ctx.save();
    ctx.translate(half, half);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    /* rings */
    ctx.lineWidth = 1;
    const circles: Array<[number, string, number?]> = [
      [1.012, pr[20]],
      [1.026, pr[11]],
      [1.044, pr[14]],
      [0.838, pr[23]],
      [0.824, pr[10]],
      [0.745, pr[15]],
      [0.43, pr[44]],
      [0.421, pr[12]],
    ];
    for (const [k, color, width] of circles) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width ?? 1;
      ctx.beginPath();
      ctx.arc(0, 0, R * k, 0, TAU);
      ctx.stroke();
    }
    /* two concentric core arcs for a machined look */
    ctx.lineWidth = 1.5;
    for (let k = 0; k < 5; k++) {
      const start = TOP + (k * TAU) / 5 + 0.1;
      const end = start + TAU / 5 - 0.22;
      ctx.strokeStyle = k % 2 === 0 ? pr[52] : ac[36];
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.441, start, end);
      ctx.stroke();
    }
    ctx.lineWidth = 1;
    /* core cardinal reticle ticks */
    ctx.strokeStyle = pr[38];
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const ang = k * (Math.PI / 2) + Math.PI / 4;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 0.425, s * R * 0.425);
      ctx.lineTo(c * R * 0.458, s * R * 0.458);
    }
    ctx.stroke();

    /* Fine machined detail around the core bezel (all in the static cache;
       the clock and telemetry text sit safely inside the 0.39R inner field). */
    this.drawCoreDetail(ctx, R, pr, ac);

    /* outer graduation: minor ticks */
    const minor = 180;
    ctx.strokeStyle = pr[22];
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < minor; i++) {
      const ang = (i / minor) * TAU;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const len = i % 5 === 0 ? 1.064 : 1.05;
      ctx.moveTo(c * R * 1.034, s * R * 1.034);
      ctx.lineTo(c * R * len, s * R * len);
    }
    ctx.stroke();
    const major = 36;
    ctx.strokeStyle = pr[46];
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < major; i++) {
      const ang = (i / major) * TAU;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 1.034, s * R * 1.034);
      ctx.lineTo(c * R * 1.071, s * R * 1.071);
    }
    ctx.stroke();

    /* four short outer decorative arcs with gaps */
    ctx.lineWidth = 2;
    ctx.strokeStyle = pr[28];
    ctx.lineCap = 'round';
    for (let k = 0; k < 4; k++) {
      const mid = Math.PI / 4 + (k * Math.PI) / 2;
      ctx.beginPath();
      ctx.arc(0, 0, R * 1.083, mid - 0.23, mid + 0.23);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';

    /* degree markings (only in the roomiest two-line mode; 12 px type needs space) */
    if (this.slots.length <= 12) {
      ctx.font = this.fonts.scale;
      ctx.fillStyle = pr[38];
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < 12; i++) {
        const ang = TOP + (i * TAU) / 12;
        const rr = R * 1.06;
        ctx.fillText(String(i * 30).padStart(3, '0'), Math.cos(ang) * rr, Math.sin(ang) * rr);
      }
    }

    /* dashed inner guide circles */
    ctx.setLineDash([1.5, 6.5]);
    ctx.strokeStyle = pr[22];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.662, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.535, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = pr[18];
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.812, 0, TAU);
    ctx.stroke();

    /* audio halo baseline */
    ctx.strokeStyle = pr[17];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.758, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.818, 0, TAU);
    ctx.stroke();
    /* tiny audio tick marks */
    ctx.strokeStyle = pr[16];
    ctx.beginPath();
    for (let i = 0; i < 64; i++) {
      const ang = TOP + (i / 64) * TAU;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 0.761, s * R * 0.761);
      ctx.lineTo(c * R * 0.766, s * R * 0.766);
    }
    ctx.stroke();

    /* core halo gradient-free soft disk: a few low-alpha concentric fills */
    ctx.fillStyle = pr[3];
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.43, 0, TAU);
    ctx.fill();
    ctx.fillStyle = ac[2];
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.34, 0, TAU);
    ctx.fill();

    ctx.restore();
  }

  private drawCoreDetail(
    ctx: CanvasRenderingContext2D,
    R: number,
    pr: string[],
    ac: string[],
  ): void {
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    /* Layered bezel rings: a dark seam, a bright machined hairline, and an
       intermittent outer vernier that catches the eye without competing with
       the digital clock. */
    ctx.lineWidth = 1;
    ctx.strokeStyle = pr[38];
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.446, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = ac[22];
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.454, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([Math.max(2, R * 0.006), Math.max(3, R * 0.009)]);
    ctx.strokeStyle = pr[32];
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.463, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    /* 96 hairline ticks. Every fourth is longer so the rim reads as a precision
       instrument rather than a plain circle. */
    ctx.strokeStyle = pr[38];
    ctx.lineWidth = Math.max(0.65, R * 0.00135);
    ctx.beginPath();
    for (let i = 0; i < 96; i++) {
      const ang = TOP + (i / 96) * TAU;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const r0 = R * 0.4412;
      const r1 = R * (i % 4 === 0 ? 0.4478 : 0.4448);
      ctx.moveTo(c * r0, s * r0);
      ctx.lineTo(c * r1, s * r1);
    }
    ctx.stroke();

    /* 24 secondary ticks and 12 major vernier markers. */
    ctx.strokeStyle = pr[52];
    ctx.lineWidth = Math.max(0.85, R * 0.0017);
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const ang = TOP + (i / 24) * TAU;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 0.4415, s * R * 0.4415);
      ctx.lineTo(c * R * 0.4515, s * R * 0.4515);
    }
    ctx.stroke();
    ctx.strokeStyle = ac[58];
    ctx.lineWidth = Math.max(1, R * 0.00205);
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const ang = TOP + (i / 12) * TAU;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 0.442, s * R * 0.442);
      ctx.lineTo(c * R * 0.461, s * R * 0.461);
    }
    ctx.stroke();

    /* Eight caliper arcs on the inner service ring; gaps leave room for the
       clock's widest rows and create a layered, mechanical rhythm. */
    ctx.strokeStyle = pr[50];
    ctx.lineWidth = Math.max(1, R * 0.0018);
    for (let k = 0; k < 8; k++) {
      const a0 = TOP + (k / 8) * TAU + 0.115;
      const a1 = TOP + ((k + 1) / 8) * TAU - 0.115;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.411, a0, a1);
      ctx.stroke();
    }

    /* 32 micro-notches between the calipers create a second, finer
       instrument track without touching the text field. */
    ctx.strokeStyle = pr[38];
    ctx.lineWidth = Math.max(0.75, R * 0.0015);
    ctx.beginPath();
    for (let i = 0; i < 32; i++) {
      const ang = TOP + (i / 32) * TAU + 0.055;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 0.4155, s * R * 0.4155);
      ctx.lineTo(c * R * 0.4235, s * R * 0.4235);
    }
    ctx.stroke();

    /* 48 fine synaptic beads and 8 larger marker beads around the inner ring. */
    ctx.fillStyle = pr[50];
    ctx.beginPath();
    for (let i = 0; i < 48; i++) {
      const ang = TOP + (i / 48) * TAU;
      const rr = R * 0.392;
      const x = Math.cos(ang) * rr;
      const y = Math.sin(ang) * rr;
      const radius = Math.max(0.7, R * 0.00115) * (i % 6 === 0 ? 1.5 : 1);
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, TAU);
    }
    ctx.fill();
    ctx.fillStyle = ac[54];
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const ang = TOP + (i / 8) * TAU + 0.07;
      const rr = R * 0.403;
      const x = Math.cos(ang) * rr;
      const y = Math.sin(ang) * rr;
      const radius = Math.max(0.9, R * 0.00155);
      ctx.moveTo(x, y - radius * 1.45);
      ctx.lineTo(x + radius, y);
      ctx.lineTo(x, y + radius * 1.45);
      ctx.lineTo(x - radius, y);
      ctx.closePath();
    }
    ctx.fill();

    /* A quiet inner iris: low-contrast arcs and beads tucked behind the clock
       field. They add depth without ever becoming competing typography. */
    ctx.setLineDash([Math.max(1.2, R * 0.003), Math.max(5, R * 0.014)]);
    ctx.strokeStyle = pr[21];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.366, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = pr[24];
    ctx.lineWidth = Math.max(0.9, R * 0.0016);
    for (let k = 0; k < 6; k++) {
      const a0 = TOP + (k / 6) * TAU + 0.24;
      const a1 = TOP + ((k + 1) / 6) * TAU - 0.24;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.349, a0, a1);
      ctx.stroke();
    }
    ctx.fillStyle = ac[30];
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const ang = TOP + (i / 24) * TAU + 0.11;
      const rr = R * 0.357;
      const x = Math.cos(ang) * rr;
      const y = Math.sin(ang) * rr;
      const radius = Math.max(0.65, R * 0.00105);
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, TAU);
    }
    ctx.fill();

    /* An inner dashed guide at 0.385R, just outside the DOM text box. */
    ctx.setLineDash([Math.max(1.2, R * 0.004), Math.max(4, R * 0.012)]);
    ctx.strokeStyle = pr[30];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.386, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    /* Four cardinal locking bridges between the bezel rings. */
    ctx.strokeStyle = pr[44];
    ctx.lineWidth = Math.max(1, R * 0.0017);
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const ang = Math.PI / 4 + k * (Math.PI / 2);
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      ctx.moveTo(c * R * 0.451, s * R * 0.451);
      ctx.lineTo(c * R * 0.472, s * R * 0.472);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawMatrixCache(canvas: HTMLCanvasElement, half: number): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const R = this.R;
    const pr = this.ramps.primary;
    const ac = this.ramps.accent;
    const n = this.slots.length;
    if (!n) return;
    ctx.save();
    ctx.translate(half, half);
    ctx.lineCap = 'butt';

    /* baseline barcode bars */
    const inner = R * 0.868;
    const band = R * 0.132;
    for (let c = 0; c < 3; c++) {
      ctx.strokeStyle = c === 2 ? pr[13] : pr[10];
      ctx.lineWidth = this.classWidths[c];
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < n; i++) {
        if (!this.slots[i].binding.enabled) continue;
        const bars = this.bars[i];
        if (!bars) continue;
        const sectorBase = TOP + i * this.step;
        for (let j = 0; j < bars.length; j++) {
          const bar = bars[j];
          if (bar.cls !== c) continue;
          const ang = sectorBase + bar.offset;
          const co = Math.cos(ang);
          const si = Math.sin(ang);
          const r1 = inner + band * bar.height;
          ctx.moveTo(co * inner, si * inner);
          ctx.lineTo(co * r1, si * r1);
          any = true;
        }
      }
      if (any) ctx.stroke();
    }

    /* sector tracks (activity arc bed) */
    ctx.strokeStyle = pr[18];
    ctx.lineWidth = 2.1 * this.lineScale;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if (!this.slots[i].binding.enabled) continue;
      const a0 = TOP + i * this.step + this.step * 0.075;
      const a1 = TOP + (i + 1) * this.step - this.step * 0.075;
      ctx.moveTo(Math.cos(a0) * R * 0.849, Math.sin(a0) * R * 0.849);
      ctx.arc(0, 0, R * 0.849, a0, a1);
    }
    ctx.stroke();

    /* slot separators + outer bracket ticks */
    ctx.strokeStyle = pr[30];
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const ang = TOP + i * this.step;
      const co = Math.cos(ang);
      const si = Math.sin(ang);
      ctx.moveTo(co * R * 0.862, si * R * 0.862);
      ctx.lineTo(co * R * 0.872, si * R * 0.872);
      ctx.moveTo(co * R * 0.998, si * R * 0.998);
      ctx.lineTo(co * R * 1.016, si * R * 1.016);
    }
    ctx.stroke();

    /* inner edge arc guide */
    ctx.strokeStyle = ac[20];
    ctx.lineWidth = 1;
    for (let i = 0; i < n; i += 2) {
      if (!this.slots[i].binding.enabled) continue;
      const a0 = TOP + i * this.step + this.step * 0.06;
      const a1 = TOP + (i + 1) * this.step - this.step * 0.06;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.846, a0, a1);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* Interaction                                                         */
  /* ------------------------------------------------------------------ */

  setHoverSlot(slotId: string | null): void {
    if (!slotId) {
      this.hoverIndex = -1;
      return;
    }
    const idx = this.slots.findIndex((s) => s.binding.id === slotId);
    this.hoverIndex = idx >= 0 && this.slots[idx].binding.enabled ? idx : -1;
  }

  setFocusSlot(slotId: string | null): void {
    if (!slotId) {
      this.focusIndex = -1;
      return;
    }
    const idx = this.slots.findIndex((s) => s.binding.id === slotId);
    this.focusIndex = idx >= 0 ? idx : -1;
  }

  setCoreHover(hovered: boolean): void {
    this.coreHovered = hovered;
  }

  hitTest(x: number, y: number): HitResult | null {
    if (this.R <= 0) return null;
    const dx = x - this.cx;
    const dy = y - this.cy;
    const dist = Math.hypot(dx, dy);
    if (dist <= this.coreR * 0.985) return { kind: 'core' };
    if (dist < this.R * 0.79 || dist > this.R * 1.165) return null;
    const n = this.slots.length;
    if (!n) return null;
    let rel = Math.atan2(dy, dx) - (TOP + this.rotation);
    rel = ((rel % TAU) + TAU) % TAU;
    const index = Math.min(n - 1, Math.floor(rel / this.step));
    const slot = this.slots[index];
    if (!slot || !slot.binding.enabled) return null;
    return { kind: 'slot', slotId: slot.binding.id, index };
  }

  /* ------------------------------------------------------------------ */
  /* Frame                                                               */
  /* ------------------------------------------------------------------ */

  draw(input: DrawInput): void {
    if (this.disposed || !this.config || !this.appearance || !this.chassisCanvas || !this.matrixCanvas) return;
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const R = this.R;
    const cx = this.cx;
    const cy = this.cy;
    const n = this.slots.length;
    const a = this.appearance;
    const tier = input.tier;
    const animTime = input.animTime;
    const elapsed = clamp(input.elapsed, 0, 0.5);
    const ambient = input.ambient;
    const dir = a.ring.rotationDirection === 'ccw' ? -1 : 1;
    this.rotation = dir * ((a.ring.rotationSpeed * Math.PI) / 180) * animTime;
    const baseStart = TOP + this.rotation;
    const step = this.step;
    const pr = this.ramps.primary;
    const ac = this.ramps.accent;
    const al = this.ramps.alert;
    const audioEnergy = clamp(input.audioEnergy, 0, 1.6);
    const audioActive = input.audioActive && audioEnergy > 0.006;
    const lineScale = this.lineScale;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);

    /* 1 — cached chassis + rotated cached barcode matrix bed. The opt-in FIBER
       FIELD theme dims the classic bed and layers its own cached fiber field. */
    ctx.globalAlpha = this.fiberMode ? 0.53 : 1;
    ctx.drawImage(this.chassisCanvas, cx - this.cacheHalf, cy - this.cacheHalf);
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.rotation);
    ctx.globalAlpha = this.fiberMode ? 0.42 : 1;
    ctx.drawImage(this.matrixCanvas, -this.cacheHalf, -this.cacheHalf);
    ctx.restore();
    if (this.fiberMode && this.fiberBedCanvas) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.rotation);
      ctx.drawImage(this.fiberBedCanvas, -this.cacheHalf, -this.cacheHalf);
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    /* 2 — exponential damping of per-slot targets (dt-based, never frame-count based) */
    const kA = ambient ? 1 - Math.exp(-3.8 * elapsed) : 1;
    const kE = ambient ? 1 - Math.exp(-4.6 * elapsed) : 1;
    const pulseDecay = Math.exp(-elapsed * 1.65);
    for (let i = 0; i < n; i++) {
      const s = this.slots[i];
      s.activity += (s.targetActivity - s.activity) * kA;
      if (s.targetActivity < 0.01 && s.activity < 0.002) s.activity = 0;
      s.elevate += (s.targetElevate - s.elevate) * kE;
      s.pulse *= pulseDecay;
      if (s.pulse < 0.002) s.pulse = 0;
    }
    if (ambient) {
      this.neural.updateAudio(
        elapsed,
        this.slots,
        tier,
        a.motion.level,
        input.audioBands,
        input.audioEnergy,
        input.audioBass,
        input.audioMid,
        input.audioHigh,
        audioActive,
        baseStart,
      );
      this.neural.update(elapsed, this.slots, this.flows, tier, a.motion.level, a.ring.filamentDensity, true);
      this.advanceAiNeural(input.aiPhase, elapsed, tier, a.motion.level);
    } else if (this.neuralWasAmbient) {
      this.neural.sleep();
    }
    this.neuralWasAmbient = ambient;
    const arrival = this.neural.arrivalFlash;
    const flowEnergy = this.neural.flowEnergy;
    const audioResponse = this.neural.audioReaction;

    /* 3 — living sensory membrane: the ring feels the spectrum, the inner
       neural web carries it inward as travelling potentials (section 7). */
    const haloR = R * 0.759;
    const bands = input.audioBands;
    const bandCount = bands.length;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    /* Closed contour through the spectrum — a breathing membrane, not an EQ bar wall. */
    const membraneAlpha = clamp(audioActive ? 0.24 + audioEnergy * 0.2 : 0.08, 0, 0.56);
    ctx.strokeStyle = (audioActive ? ac : pr)[Math.round(membraneAlpha * 100)];
    ctx.lineWidth = 1.35 * lineScale;
    ctx.beginPath();
    for (let b = 0; b < bandCount; b++) {
      const v = bands[b];
      const nextV = bands[(b + 1) % bandCount];
      const ang = baseStart + (b / bandCount) * TAU;
      const rr = haloR + R * (0.001 + (v * 0.55 + nextV * 0.45) * 0.014);
      const px = cx + Math.cos(ang) * rr;
      const py = cy + Math.sin(ang) * rr;
      if (b === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();

    /* Delicate cilia: individual frequency hairs sway slightly, as if in a current. */
    const ciliaAlpha = clamp(audioActive ? 0.18 + audioEnergy * 0.26 : 0.05, 0, 0.52);
    ctx.strokeStyle = (audioActive ? ac : pr)[Math.round(ciliaAlpha * 100)];
    ctx.lineWidth = 1.2 * lineScale;
    ctx.beginPath();
    for (let b = 0; b < bandCount; b++) {
      const v = bands[b];
      if (v < 0.008) continue;
      const ang = baseStart + (b / bandCount) * TAU;
      const co = Math.cos(ang);
      const si = Math.sin(ang);
      const sway = Math.sin(animTime * 0.72 + b * 0.43) * R * 0.003 * (0.35 + v);
      const r0 = haloR + R * 0.005 + sway;
      const len = R * (0.006 + v * 0.072);
      ctx.moveTo(cx + co * r0, cy + si * r0);
      ctx.lineTo(cx + co * (r0 + len), cy + si * (r0 + len));
    }
    ctx.stroke();

    /* Sixteen sensory somas sample the 64 bands, so the membrane visibly "tastes" the mix. */
    if (audioActive) {
      const somaR = haloR - R * 0.002;
      ctx.fillStyle = ac[Math.round(clamp(0.2 + audioEnergy * 0.23, 0, 0.56) * 100)];
      ctx.beginPath();
      for (let s = 0; s < 16; s++) {
        const b0 = Math.floor((s * bandCount) / 16);
        const b1 = Math.max(b0 + 1, Math.floor(((s + 1) * bandCount) / 16));
        let sum = 0;
        for (let b = b0; b < b1; b++) sum += bands[b];
        const v = sum / Math.max(1, b1 - b0);
        const ang = baseStart + ((s + 0.5) / 16) * TAU;
        const x = cx + Math.cos(ang) * somaR;
        const y = cy + Math.sin(ang) * somaR;
        const radius = (1.05 + 2.2 * v) * lineScale;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, TAU);
      }
      ctx.fill();
    }

    /* The baseline halo breathes with the music rather than snapping with every frame. */
    ctx.strokeStyle = ac[Math.round(clamp(0.12 + audioEnergy * 0.22, 0, 0.46) * 100)];
    ctx.lineWidth = 1.2 + audioEnergy * 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R * (0.750 + clamp(audioEnergy, 0, 1.2) * 0.005), 0, TAU);
    ctx.stroke();
    ctx.lineJoin = 'miter';

    /* 4 — dynamic barcode bars (batched per sector + stroke class) */
    const inner = this.barBaseR;
    const band = this.barBandH;
    for (let i = 0; i < n; i++) {
      const s = this.slots[i];
      if (!s.binding.enabled) continue;
      const bars = this.bars[i];
      if (!bars || bars.length === 0) continue;
      const sectorStart = baseStart + i * step;
      const act = clamp(s.activity, 0, 1);
      const elev = clamp(s.elevate, 0, 1);
      const localAudio = audioResponse[i] ?? 0;
      const energy = clamp(act + elev * 0.35 + audioEnergy * 0.04 + localAudio * 0.2, 0, 1.25);
      const isAccent = s.alert || eColor(s) === 'accent' || elev > 0.18 || act > 0.56;
      const mode = eColor(s);
      const finalRamp = s.alert ? al : mode === 'alert' ? al : mode === 'accent' ? ac : isAccent ? ac : pr;
      const alpha = clamp((0.2 + 0.8 * energy) * (s.muted ? 0.16 : 1), 0.03, 1);
      const pulseBoost = s.pulse * 0.25;
      for (let c = 0; c < 3; c++) {
        const barAlpha = c === 0 ? alpha * 0.8 : alpha;
        ctx.strokeStyle = finalRamp[Math.round(clamp(barAlpha, 0, 1) * 100)];
        ctx.lineWidth = this.classWidths[c];
        ctx.beginPath();
        let any = false;
        for (let j = 0; j < bars.length; j++) {
          const bar = bars[j];
          if (bar.cls !== c) continue;
          const ang = sectorStart + bar.offset;
          const wob = 0.5 + 0.5 * Math.sin(animTime * (1.15 + bar.phase * 0.07 + localAudio * 0.46) + bar.phase);
          const level = clamp(
            bar.height * (0.18 + energy * 0.92 + wob * 0.1 * (0.3 + act + localAudio * 0.25)) + pulseBoost,
            0.055,
            1.04,
          );
          const len = band * level;
          const co = Math.cos(ang);
          const si = Math.sin(ang);
          ctx.moveTo(cx + co * inner, cy + si * inner);
          ctx.lineTo(cx + co * (inner + len), cy + si * (inner + len));
          any = true;
        }
        if (any) ctx.stroke();
      }
    }

    /* 5 — activity arcs over cached beds */
    for (let i = 0; i < n; i++) {
      const s = this.slots[i];
      if (!s.binding.enabled) continue;
      const localAudio = audioResponse[i] ?? 0;
      const a0 = baseStart + i * step + step * 0.075;
      const a1 = baseStart + (i + 1) * step - step * 0.075;
      const frac = clamp(0.06 + s.activity * 0.84 + s.elevate * 0.08 + localAudio * 0.14, 0, 1);
      if (frac <= 0.061) continue;
      const mode = eColor(s);
      const ramp = s.alert || mode === 'alert' ? al : mode === 'accent' || s.activity > 0.56 || s.elevate > 0.18 ? ac : pr;
      const alpha = clamp((0.42 + 0.45 * s.activity + 0.25 * s.elevate) * (s.muted ? 0.24 : 1), 0, 1);
      ctx.strokeStyle = ramp[Math.round(alpha * 100)];
      ctx.lineWidth = (2.3 + s.elevate * 1.3) * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.849, a0, a0 + (a1 - a0) * frac);
      ctx.stroke();
    }

    /* 6 — inner filaments: two global soft beds + crisp per-filament strokes */
    const hover = this.hoverIndex;
    const focus = this.focusIndex >= 0 ? this.focusIndex : -1;
    const activeLink = focus >= 0 ? focus : hover;
    ctx.lineCap = 'round';
    ctx.save();
    if (this.fiberMode) ctx.globalAlpha = 0.58;
    let anyFlow = false;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if (!this.slots[i].binding.enabled) continue;
      // The wide luminous bed follows each neuron's core-bound axon. Lateral
      // slot-to-slot links stay as fine crisp collaterals, avoiding a web of
      // bright chords that would hide the core-rooted structure.
      if (this.basals[i]) this.addBasalBezier(ctx, i, baseStart, cx, cy);
      else this.addFlowBezier(ctx, i, baseStart, cx, cy);
      anyFlow = true;
    }
    if (anyFlow) {
      ctx.strokeStyle = ac[6];
      ctx.lineWidth = 5.2 * lineScale;
      ctx.stroke();
      ctx.strokeStyle = pr[12];
      ctx.lineWidth = 2.0 * lineScale;
      ctx.stroke();
    }

    // crisp pass
    for (let i = 0; i < n; i++) {
      const s = this.slots[i];
      if (!s.binding.enabled) continue;
      const flow = this.flows[i];
      const act = clamp(s.activity, 0, 1);
      const elev = clamp(s.elevate, 0, 1);
      const neuralEnergy = flowEnergy[i] ?? 0;
      const localAudio = audioResponse[i] ?? 0;
      const basal = this.basals[i];
      const linked = activeLink < 0 || i === activeLink || flow.targetIndex === activeLink || this.flows[activeLink]?.targetIndex === i;
      let alpha = (
        0.2 + 0.42 * act + 0.34 * elev + 0.1 * audioEnergy + 0.22 * localAudio
        + 0.28 * s.pulse + 0.55 * neuralEnergy
      ) * (s.muted ? 0.3 : 1);
      if (activeLink >= 0) alpha *= linked ? 1.65 : 0.2;
      alpha = clamp(alpha, 0.02, 1);
      const mode = eColor(s);
      const ramp = s.alert || mode === 'alert' ? al : mode === 'accent' || act > 0.58 || elev > 0.2 ? ac : pr;
      // A lateral synapse is a fine collateral; the inward basal axon is the
      // primary structural route, so the network reads as rooted in the core.
      const flowAlpha = basal ? alpha * 0.74 : alpha;
      ctx.strokeStyle = ramp[Math.round(flowAlpha * 100)];
      ctx.lineWidth = (
        0.9 + 0.55 * elev + 0.5 * neuralEnergy + 0.28 * localAudio
        + (linked && activeLink >= 0 ? 0.65 : 0)
      ) * (basal ? 0.82 : 1) * lineScale;
      ctx.beginPath();
      this.addFlowBezier(ctx, i, baseStart, cx, cy);
      ctx.stroke();
      if (basal) {
        ctx.strokeStyle = ramp[Math.round(clamp(alpha, 0.02, 1) * 100)];
        ctx.lineWidth = (
          0.92 + 0.55 * elev + 0.5 * neuralEnergy + 0.28 * localAudio
          + (linked && activeLink >= 0 ? 0.55 : 0)
        ) * lineScale;
        ctx.beginPath();
        this.addBasalBezier(ctx, i, baseStart, cx, cy);
        ctx.stroke();
      }
      if (activeLink >= 0 && linked) {
        ctx.strokeStyle = ac[20];
        ctx.lineWidth = 3.6 * lineScale;
        ctx.beginPath();
        this.addFlowBezier(ctx, i, baseStart, cx, cy);
        ctx.stroke();
        if (basal) {
          ctx.beginPath();
          this.addBasalBezier(ctx, i, baseStart, cx, cy);
          ctx.stroke();
        }
      }
      /* Terminal bouton where this neuron's core-bound axon meets the bezel. */
      const terminal = flow.targetIndex === -1 ? flow : basal;
      if (terminal) {
        const endA = baseStart + this.baseCenters[i] + terminal.endOff;
        const ex = cx + Math.cos(endA) * terminal.endR;
        const ey = cy + Math.sin(endA) * terminal.endR;
        const radius = (1.65 + 0.8 * localAudio + 0.6 * neuralEnergy + 0.35 * s.pulse) * lineScale;
        ctx.fillStyle = ramp[Math.round(clamp(alpha * 0.95 + 0.1, 0.14, 0.95) * 100)];
        ctx.beginPath();
        ctx.arc(ex, ey, radius, 0, TAU);
        ctx.fill();
        if (localAudio > 0.12 || neuralEnergy > 0.16) {
          ctx.strokeStyle = ac[Math.round(clamp(0.18 + 0.32 * Math.max(localAudio, neuralEnergy), 0, 0.48) * 100)];
          ctx.lineWidth = 0.75 * lineScale;
          ctx.beginPath();
          ctx.arc(ex, ey, radius * 2.15, 0, TAU);
          ctx.stroke();
        }
      }
    }

    /* 6b — dendritic side branches and synaptic nodes (crisp structure) */
    this.drawNeuralDendrites(ctx, baseStart, cx, cy, animTime, audioEnergy, audioResponse, activeLink);
    this.drawNeuralNodes(ctx, baseStart, cx, cy, animTime, audioEnergy, audioResponse, activeLink);
    ctx.restore();

    /* 7 — additive particles, pulses, sector hover glow and scanner head */
    const hoverGlow = hover >= 0 ? hover : focus >= 0 ? focus : -1;
    ctx.globalCompositeOperation = 'lighter';

    /* hover/focus sector glow + scanner head */
    if (hoverGlow >= 0 && this.slots[hoverGlow]?.binding.enabled) {
      const mid = baseStart + (hoverGlow + 0.5) * step;
      const gx = cx + Math.cos(mid) * R * 0.93;
      const gy = cy + Math.sin(mid) * R * 0.93;
      const size = R * 0.6;
      ctx.globalAlpha = 0.16;
      ctx.drawImage(this.accentSprite, gx - size / 2, gy - size / 2, size, size);
    }
    if (this.fiberMode) {
      this.drawFiberFocus(ctx, baseStart, hoverGlow, cx, cy, animTime);
      this.drawFiberBeadGlints(ctx, baseStart, cx, cy, animTime, audioResponse);
    }

    /* flowing particle glints along each filament */
    const particleBudget = tier === 'eco' ? 1 : a.motion.level === 'calm' ? 2 : a.ring.filamentDensity > 1.35 ? 3 : a.ring.filamentDensity > 0.7 ? 2 : 1;
    const densityGain = clamp(a.ring.filamentDensity * (tier === 'eco' ? 0.72 : 1), 0.25, 1.9);
    for (let i = 0; i < n; i++) {
      const s = this.slots[i];
      if (!s.binding.enabled) continue;
      const flow = this.flows[i];
      const act = clamp(s.activity, 0, 1);
      const elev = clamp(s.elevate, 0, 1);
      const localAudio = audioResponse[i] ?? 0;
      const linked = activeLink < 0 || i === activeLink || flow.targetIndex === activeLink || this.flows[activeLink]?.targetIndex === i;
      const speed = (0.052 + 0.1 * act + 0.08 * elev + 0.06 * audioEnergy + 0.15 * localAudio) * flow.speed;
      const count = particleBudget + (s.pulse > 0.3 ? 1 : 0) + (activeLink >= 0 && linked ? 1 : 0);
      for (let k = 0; k < count; k++) {
        const t = fract(flow.phase + k * 0.371 + animTime * speed * (1 + k * 0.04));
        if (t < 0.025 || t > 0.975) continue;
        const fade = Math.sin(Math.PI * t);
        let alpha = (
          0.24 + 0.5 * act + 0.32 * elev + 0.1 * audioEnergy + 0.22 * localAudio
        ) * fade * densityGain;
        if (activeLink >= 0) alpha *= linked ? 1.5 : 0.22;
        alpha = clamp(alpha * 0.78, 0, 0.95);
        const p = this.cubicPoint(t, i, baseStart, cx, cy);
        const size = (
          7.5 + 6.5 * act + 5 * elev + 1.5 * audioEnergy + 2.6 * localAudio
        ) * clamp(R / 430, 0.82, 1.3);
        const sprite = s.alert ? this.alertSprite : act > 0.58 || elev > 0.2 ? this.accentSprite : this.primarySprite;
        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, p[0] - size / 2, p[1] - size / 2, size, size);
      }
      /* pulse comet / glow at the sector band */
      if (s.pulse > 0.012) {
        const mid = baseStart + (i + 0.5) * step;
        const gx = cx + Math.cos(mid) * R * 0.932;
        const gy = cy + Math.sin(mid) * R * 0.932;
        const size = R * (0.2 + 0.14 * s.pulse);
        ctx.globalAlpha = clamp(s.pulse * 0.6, 0, 0.75);
        ctx.drawImage(s.alert ? this.alertSprite : this.accentSprite, gx - size / 2, gy - size / 2, size, size);
      }
    }

    /* neural action potentials, synapse blooms, node/dendrite glows and core feedback */
    this.drawNeuralLight(ctx, baseStart, cx, cy, animTime, audioEnergy, activeLink, tier, dir);
    if (this.fiberMode) this.drawFiberBursts(ctx, baseStart, cx, cy);

    /* outer scanner sweep */
    const scanAngle = animTime * (0.11 + 0.04 * audioEnergy) - 0.4;
    const scanR = R * 1.051;
    ctx.globalAlpha = 0.85;
    const headX = cx + Math.cos(scanAngle) * scanR;
    const headY = cy + Math.sin(scanAngle) * scanR;
    ctx.drawImage(this.accentSprite, headX - 18 * lineScale, headY - 18 * lineScale, 36 * lineScale, 36 * lineScale);
    ctx.globalAlpha = 0.65;
    const head2 = scanAngle + Math.PI;
    ctx.drawImage(this.accentSprite, cx + Math.cos(head2) * scanR - 11 * lineScale, cy + Math.sin(head2) * scanR - 11 * lineScale, 22 * lineScale, 22 * lineScale);

    /* Slow gyroscopic bezel arcs: fine mechanical motion around the neural core,
       independent of the faster outer scanner. Frozen by animTime in static mode. */
    const gyroA = animTime * 0.048 * dir + 0.35;
    ctx.strokeStyle = pr[38];
    ctx.lineWidth = 1.05 * lineScale;
    for (let k = 0; k < 3; k++) {
      const a0 = gyroA + k * (TAU / 3);
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.468, a0, a0 + 0.58);
      ctx.stroke();
    }
    const gyroB = -animTime * 0.032 * dir + 0.72;
    ctx.strokeStyle = ac[32];
    ctx.lineWidth = 1.15 * lineScale;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.475, gyroB, gyroB + 0.86);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.475, gyroB + 1.6, gyroB + 1.92);
    ctx.stroke();

    /* core orbit markers */
    const orbitR = R * 0.43;
    const surge = this.neural.coreSurge;
    for (let k = 0; k < 4; k++) {
      const ang = animTime * 0.16 * -dir + k * (Math.PI / 2) + 0.5;
      const sx = cx + Math.cos(ang) * orbitR;
      const sy = cy + Math.sin(ang) * orbitR;
      const size = (7.5 + (k === 0 ? 2 : 0) + surge * (k === 0 ? 10 : 5)) * lineScale;
      ctx.globalAlpha = clamp((k === 0 ? 0.75 : 0.36) + surge * 0.28, 0, 0.95);
      ctx.drawImage(k === 0 ? this.accentSprite : this.primarySprite, sx - size / 2, sy - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'butt';

    /* 8 — crisp arcs: scanner, hover bracket, core hover, pulse rings, alerts */
    ctx.strokeStyle = ac[72];
    ctx.lineWidth = 1.7 * lineScale;
    ctx.beginPath();
    ctx.arc(cx, cy, scanR, scanAngle - 0.5, scanAngle);
    ctx.stroke();
    ctx.strokeStyle = pr[28];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, scanR, head2 - 0.24, head2);
    ctx.stroke();

    /* alert / pulse rings around the barcode band */
    for (let i = 0; i < n; i++) {
      const s = this.slots[i];
      if (!s.binding.enabled) continue;
      const a0 = baseStart + i * step + step * 0.075;
      const a1 = baseStart + (i + 1) * step - step * 0.075;
      if (s.pulse > 0.015) {
        const rr = R * (0.905 + (1 - s.pulse) * 0.055);
        ctx.strokeStyle = (s.alert ? al : ac)[Math.round(clamp(s.pulse * 0.55, 0, 1) * 100)];
        ctx.lineWidth = (1.2 + s.pulse * 1.6) * lineScale;
        ctx.beginPath();
        ctx.arc(cx, cy, rr, a0, a1);
        ctx.stroke();
      }
      if (s.alert) {
        const blink = 0.5 + 0.5 * Math.sin(animTime * 4.2 + i * 0.7);
        ctx.strokeStyle = al[Math.round((0.35 + 0.3 * blink) * 100)];
        ctx.lineWidth = 1.4 * lineScale;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 1.006, a0, a1);
        ctx.stroke();
      }
    }

    if (hoverGlow >= 0 && this.slots[hoverGlow]?.binding.enabled) {
      const a0 = baseStart + hoverGlow * step + step * 0.055;
      const a1 = baseStart + (hoverGlow + 1) * step - step * 0.055;
      ctx.strokeStyle = ac[88];
      ctx.lineWidth = 2.1 * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.016, a0, a1);
      ctx.stroke();
      const innerColor = ac[42];
      ctx.strokeStyle = innerColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.826, a0, a1);
      ctx.stroke();
      for (const boundary of [hoverGlow, hoverGlow + 1]) {
        const ang = baseStart + boundary * step;
        const co = Math.cos(ang);
        const si = Math.sin(ang);
        ctx.beginPath();
        ctx.moveTo(cx + co * R * 0.818, cy + si * R * 0.818);
        ctx.lineTo(cx + co * R * 1.034, cy + si * R * 1.034);
        ctx.stroke();
      }
    }
    if (this.coreHovered) {
      ctx.strokeStyle = ac[86];
      ctx.lineWidth = 1.8 * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.441, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = pr[36];
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.456, 0, TAU);
      ctx.stroke();
    }

    /* optional AI Bridge aura: purely visual feedback around the core */
    if (input.aiPhase !== 'idle') {
      this.drawAiAura(ctx, input.aiPhase, animTime, cx, cy, R, lineScale, ambient);
    }

    /* 9 — labels (never rotated; density adapts to slot count) */
    if (a.ring.showLabels) this.drawLabels(ctx, baseStart, cx, cy, hoverGlow);

    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /**
   * Feed the neural pool with visual-only impulses while the AI is active.
   * Driven by the same draw tick; no timers and no per-frame allocations.
   */
  private advanceAiNeural(
    phase: AiPhase,
    elapsed: number,
    tier: AppearanceConfig['motion']['performanceTier'],
    motionLevel: AppearanceConfig['motion']['level'],
  ): void {
    let interval = 0;
    let count = 1;
    let strength = 0.4;
    if (phase === 'listening') {
      interval = 0.7;
      strength = 0.34;
    } else if (phase === 'thinking') {
      interval = 0.38;
      count = 2;
      strength = 0.46;
    } else if (phase === 'answering') {
      interval = 0.3;
      count = 2;
      strength = 0.52;
    } else if (phase === 'speaking') {
      interval = 0.55;
      strength = 0.4;
    }
    if (!interval) {
      this.aiInjectCooldown = 0;
      return;
    }
    if (tier === 'eco') interval *= 1.35;
    if (motionLevel === 'calm') interval *= 1.3;
    this.aiInjectCooldown -= Math.max(0, elapsed);
    if (this.aiInjectCooldown > 0) return;
    this.aiInjectCooldown = interval * (0.86 + 0.28 * hash(this.aiInjectSeq * 1.37 + 2.9));
    this.aiInjectSeq += 1;
    this.neural.injectAi(this.slots, count, strength, 1);
  }

  /**
   * Static optical-fibre bed for the opt-in FIBER FIELD theme. It is rendered
   * once per geometry/config change; the frame path only draws this cache and
   * a small number of additive glints/bursts on top. No classic theme reads it.
   */
  private drawFiberBed(canvas: HTMLCanvasElement, half: number): void {
    const ctx = canvas.getContext('2d');
    if (!ctx || !this.appearance) return;
    const R = this.R;
    const n = this.slots.length;
    const step = this.step;
    const pr = this.ramps.primary;
    const ac = this.ramps.accent;
    const tier = this.appearance.motion.performanceTier;
    const density = clamp(this.appearance.ring.filamentDensity, 0.25, 2);
    const fiberCount = clamp(
      (tier === 'eco' ? 2 : tier === 'quality' ? 5 : 3) + (density > 1.35 ? 1 : density < 0.6 ? -1 : 0),
      1,
      6,
    );
    const baseStart = TOP;
    ctx.save();
    ctx.translate(half, half);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    /* Ghost rings and moiré arcs: low-contrast engineering paper behind the live layer. */
    ctx.lineWidth = 1;
    const guideRings: Array<[number, string, number?]> = [
      [0.676, pr[12]],
      [0.704, pr[15]],
      [0.728, pr[7]],
      [0.779, pr[12]],
      [0.802, pr[7]],
      [0.855, pr[16], 1.2],
      [1.038, pr[11]],
    ];
    for (const [k, color, width] of guideRings) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width ?? 1;
      ctx.beginPath();
      ctx.arc(0, 0, R * k, 0, TAU);
      ctx.stroke();
    }
    ctx.setLineDash([1.2, 4.6]);
    ctx.lineWidth = 0.85;
    for (let k = 0; k < 3; k++) {
      ctx.strokeStyle = k % 2 === 0 ? ac[17] : pr[14];
      ctx.beginPath();
      ctx.arc(0, 0, R * (0.714 + k * 0.006), 0, TAU);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    let bundles = 0;
    let strands = 0;
    let beads = 0;
    for (let i = 0; i < n; i++) {
      if (!this.slots[i].binding.enabled) continue;
      const sA = baseStart + this.baseCenters[i];
      const routes: Array<{ c1Off: number; c1R: number; c2Off: number; c2R: number; endOff: number; endR: number }> = [this.flows[i]];
      const basal = this.basals[i];
      if (basal) routes.push(basal);

      /* Each real flow becomes a small bundle of near-parallel fibres. The
         overall topology is unchanged; only its visual rendering is richer. */
      for (let routeIndex = 0; routeIndex < routes.length; routeIndex++) {
        bundles += 1;
        const route = routes[routeIndex];
        for (let k = 0; k < fiberCount; k++) {
          const spread = fiberCount > 1 ? k / (fiberCount - 1) - 0.5 : 0;
          const phase = hash(i * 19.37 + routeIndex * 7.11 + k * 3.17 + 4.2);
          const startA = sA + spread * step * 0.2 + (hash(i * 5.31 + k * 8.17 + routeIndex * 2.9) - 0.5) * step * 0.085;
          const startR = this.flowStartR + R * (spread * 0.05 + (phase - 0.5) * 0.018);
          const c1A = sA + route.c1Off + spread * step * 0.12 + (phase - 0.5) * 0.018;
          const c1R = route.c1R + R * (spread * 0.07 + (hash(i * 7.73 + k * 2.37 + routeIndex) - 0.5) * 0.026);
          const c2A = sA + route.c2Off + spread * step * 0.08 + (phase - 0.5) * 0.02;
          const c2R = route.c2R + R * (spread * 0.06 + (hash(i * 4.17 + k * 5.53 + routeIndex) - 0.5) * 0.022);
          const endA = sA + route.endOff + spread * step * 0.04 + (phase - 0.5) * 0.012;
          const endR = route.endR + R * (spread * 0.018 + (hash(i * 9.13 + k * 3.71 + routeIndex) - 0.5) * 0.012);
          const centreStrand = Math.abs(spread) < 0.26;
          ctx.beginPath();
          ctx.moveTo(Math.cos(startA) * startR, Math.sin(startA) * startR);
          ctx.bezierCurveTo(
            Math.cos(c1A) * c1R,
            Math.sin(c1A) * c1R,
            Math.cos(c2A) * c2R,
            Math.sin(c2A) * c2R,
            Math.cos(endA) * endR,
            Math.sin(endA) * endR,
          );
          const alpha = routeIndex === 0
            ? (centreStrand ? 23 : 14) - (tier === 'eco' ? 3 : 0)
            : (centreStrand ? 17 : 10) - (tier === 'eco' ? 2 : 0);
          ctx.strokeStyle = routeIndex === 0 && centreStrand ? ac[alpha] : pr[alpha];
          ctx.lineWidth = (0.42 + (k % 3) * 0.16 + (centreStrand ? 0.16 : 0)) * this.lineScale;
          ctx.stroke();
          strands += 1;
        }
      }

      /* Bead chains: open circles and small filled pupils at fixed radii. */
      const beadTracks = tier === 'eco' ? [0.718, 0.812] : [0.706, 0.724, 0.796, 0.839];
      for (let t = 0; t < beadTracks.length; t++) {
        const count = tier === 'eco' ? 2 : 3;
        for (let k = 0; k < count; k++) {
          const f = (k + 0.5) / count;
          const ang = sA + (f - 0.5) * step * 0.66 + (hash(i * 17.2 + t * 4.1 + k * 9.3) - 0.5) * step * 0.08;
          const rr = R * (beadTracks[t] + (hash(i * 3.7 + t * 5.5 + k * 2.1) - 0.5) * 0.014);
          const x = Math.cos(ang) * rr;
          const y = Math.sin(ang) * rr;
          const radius = (1.05 + 1.35 * hash(i * 6.1 + t * 3.9 + k * 4.2)) * this.lineScale;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, TAU);
          if ((k + t + i) % 3 === 0) {
            ctx.fillStyle = ac[25];
            ctx.fill();
          } else {
            ctx.strokeStyle = pr[37];
            ctx.lineWidth = 0.85 * this.lineScale;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(x, y, radius * 0.36, 0, TAU);
            ctx.fillStyle = pr[42];
            ctx.fill();
          }
          beads += 1;
        }
      }

      /* Needle lace just outside the barcode band. Event bursts extend this language. */
      const outerCount = tier === 'eco' ? 2 : 3;
      ctx.strokeStyle = ac[18];
      ctx.lineWidth = 0.7 * this.lineScale;
      ctx.beginPath();
      for (let k = 0; k < outerCount; k++) {
        const f = hash(i * 11.8 + k * 5.4 + 0.8);
        const ang = sA + step * (0.16 + 0.68 * f) + (hash(i * 3.4 + k * 9.1) - 0.5) * step * 0.08;
        const r0 = R * (1.008 + 0.012 * hash(i * 2.9 + k * 6.3));
        const r1 = r0 + R * (0.012 + 0.026 * f);
        ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
        ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
      }
      ctx.stroke();
    }
    this.fiberBundleCount = bundles;
    this.fiberStrandCount = strands;
    this.fiberBeadCount = beads;
    ctx.restore();
  }

  /** A local magnified fibre lens around the hovered/focused sector. */
  private drawFiberFocus(
    ctx: CanvasRenderingContext2D,
    baseStart: number,
    hoverGlow: number,
    cx: number,
    cy: number,
    animTime: number,
  ): void {
    if (hoverGlow < 0) return;
    const R = this.R;
    const step = this.step;
    const ac = this.ramps.accent;
    const count = this.appearance?.motion.performanceTier === 'eco' ? 4 : 7;
    const centre = baseStart + (hoverGlow + 0.5) * step;
    ctx.lineCap = 'round';
    for (let k = 0; k < count; k++) {
      const f = (k + 0.5) / count;
      const ang0 = centre + (f - 0.5) * step * 0.68 + (hash(hoverGlow * 3.3 + k * 5.17) - 0.5) * step * 0.1;
      const wiggle = Math.sin(animTime * (0.7 + f * 0.3) + hoverGlow * 1.7 + k) * step * 0.07;
      const startA = ang0 - wiggle * 0.2;
      const ctrlA = ang0 + wiggle;
      const endA = ang0 + step * 0.16 + wiggle * 0.5;
      const startR = R * (0.59 + 0.015 * hash(hoverGlow * 7.1 + k));
      const ctrlR = R * (0.69 + 0.035 * f);
      const endR = R * (0.81 + 0.035 * hash(hoverGlow * 4.3 + k * 2.1));
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(startA) * startR, cy + Math.sin(startA) * startR);
      ctx.quadraticCurveTo(
        cx + Math.cos(ctrlA) * ctrlR,
        cy + Math.sin(ctrlA) * ctrlR,
        cx + Math.cos(endA) * endR,
        cy + Math.sin(endA) * endR,
      );
      ctx.strokeStyle = ac[Math.round(clamp(15 + 11 * Math.sin(f * Math.PI) + 5 * Math.sin(animTime * 1.3 + k), 10, 34))];
      ctx.lineWidth = (0.55 + 0.35 * f) * this.lineScale;
      ctx.stroke();
    }
    for (let k = 0; k < 3; k++) {
      const ang = centre + step * (0.2 + 0.26 * k);
      const rr = R * (0.744 + (k % 2) * 0.058);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, (1.6 + k * 0.4) * this.lineScale, 0, TAU);
      ctx.fillStyle = ac[52];
      ctx.fill();
    }
  }

  /** Sparse moving bead glints along the two inner orbits. */
  private drawFiberBeadGlints(
    ctx: CanvasRenderingContext2D,
    baseStart: number,
    cx: number,
    cy: number,
    animTime: number,
    audioResponse: Float32Array,
  ): void {
    const R = this.R;
    const step = this.step;
    const n = this.slots.length;
    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (!slot.binding.enabled) continue;
      const localAudio = audioResponse[i] ?? 0;
      const level = clamp(slot.activity * 0.72 + slot.pulse * 0.7 + slot.elevate * 0.26 + localAudio * 0.52, 0, 1.3);
      if (level < 0.09) continue;
      const centre = baseStart + (i + 0.5) * step;
      for (let k = 0; k < 2; k++) {
        const radius = R * (k === 0 ? 0.722 : 0.812);
        const travel = fract(hash(i * 13.7 + k * 5.3) + animTime * (k === 0 ? 0.018 : -0.012));
        const ang = centre + (travel - 0.5) * step * 0.64;
        const size = (6.5 + 10 * level) * this.lineScale;
        const x = cx + Math.cos(ang) * radius;
        const y = cy + Math.sin(ang) * radius;
        ctx.globalAlpha = clamp((0.12 + 0.4 * level) * (slot.muted ? 0.25 : 1), 0, 0.84);
        ctx.drawImage(
          slot.alert || slot.pulse > 0.55 ? this.alertSprite : level > 0.42 ? this.accentSprite : this.primarySprite,
          x - size / 2,
          y - size / 2,
          size,
          size,
        );
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Real-event radial burst. `slot.pulse` is the same data-driven pulse used by
   * the classic renderer; this method only changes its visual language inside
   * the FIBER FIELD theme. Nothing is emitted when no event is pulsing.
   */
  private drawFiberBursts(ctx: CanvasRenderingContext2D, baseStart: number, cx: number, cy: number): void {
    if (!this.appearance) return;
    const R = this.R;
    const step = this.step;
    const tier = this.appearance.motion.performanceTier;
    const al = this.ramps.alert;
    const ac = this.ramps.accent;
    const needleCount = tier === 'eco' ? 4 : tier === 'quality' ? 10 : 7;
    let any = false;
    let spikes = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (!slot.binding.enabled) continue;
      const pulse = clamp(slot.pulse, 0, 1);
      if (pulse < 0.035) continue;
      const centre = baseStart + (i + 0.5) * step;
      const hot = slot.alert || pulse > 0.58;
      const gain = (slot.muted ? 0.22 : 1) * clamp(0.35 + pulse * 0.85, 0, 1);

      /* Hairline needles: longer and hotter as the pulse rises, like an optical
         fibre fan being struck by a photon burst. They are confined to the
         sector and drawn before labels, so the 12px labels stay on top. */
      ctx.strokeStyle = (hot ? al : ac)[Math.round(clamp(0.28 + pulse * 0.52, 0, 0.9) * gain * 100)];
      ctx.lineWidth = (0.58 + 0.55 * pulse) * this.lineScale;
      ctx.beginPath();
      for (let k = 0; k < needleCount; k++) {
        const f = hash(i * 17.13 + k * 7.19 + 0.49);
        const ang = centre + (f - 0.5) * step * 0.74;
        const r0 = R * (0.978 + 0.012 * hash(i * 2.7 + k * 5.1));
        const len = R * (0.02 + pulse * (0.035 + 0.105 * hash(i * 4.9 + k * 8.3 + 0.2)));
        ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
        ctx.lineTo(cx + Math.cos(ang) * (r0 + len), cy + Math.sin(ang) * (r0 + len));
        spikes += 1;
      }
      ctx.stroke();

      /* Short radial data tabs, echoing the brighter block accents of the
         reference instrument imagery. These only appear during real pulses. */
      if (pulse > 0.18) {
        const tabs = tier === 'eco' ? 2 : 3;
        ctx.strokeStyle = (hot ? al : ac)[Math.round(clamp(0.36 + pulse * 0.48, 0, 0.92) * gain * 100)];
        ctx.lineWidth = (3.1 + 3.6 * pulse) * this.lineScale;
        ctx.beginPath();
        for (let k = 0; k < tabs; k++) {
          const f = hash(i * 9.17 + k * 6.23 + 1.1);
          const ang = centre + (f - 0.5) * step * 0.56;
          const r0 = R * (1.038 + 0.026 * f);
          const r1 = r0 + R * (0.008 + 0.013 * pulse);
          ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
          ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
          spikes += 1;
        }
        ctx.stroke();
      }
      any = true;
    }
    if (any) {
      this.fiberBurstFrames += 1;
      this.fiberSpikeCount += spikes;
    }
  }

  /**
   * AI Bridge visualisation around the core: phase-specific arcs/ticks/wave
   * plus additive halo points. Uses only pre-rendered sprites and precomputed
   * colour ramps. `animTime` is already zero in static mode, and the engine
   * only redraws static frames on state changes.
   */
  private drawAiAura(
    ctx: CanvasRenderingContext2D,
    phase: AiPhase,
    animTime: number,
    cx: number,
    cy: number,
    R: number,
    lineScale: number,
    ambient: boolean,
  ): void {
    const t = ambient ? animTime : 0;
    const ac = this.ramps.accent;
    const pr = this.ramps.primary;
    const al = this.ramps.alert;
    const isError = phase === 'error';
    const isDone = phase === 'done';
    const rBase = R * 0.492;
    const rOuter = R * 0.552;
    const rGlow = R * 0.585;
    const baseRamp = isError ? al : isDone ? pr : ac;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Thin continuous inner orbit anchors the phase to the core.
    ctx.strokeStyle = baseRamp[isDone ? 44 : isError ? 38 : 30];
    ctx.lineWidth = Math.max(1, 1.05 * lineScale);
    ctx.beginPath();
    ctx.arc(cx, cy, rBase, 0, TAU);
    ctx.stroke();

    if (phase === 'listening') {
      ctx.strokeStyle = ac[58];
      ctx.lineWidth = 1.35 * lineScale;
      ctx.beginPath();
      for (let k = 0; k < 32; k++) {
        const ang = t * 0.35 + k * (TAU / 32);
        const wave = ambient ? 0.5 + 0.5 * Math.sin(t * 4.4 + k * 0.79) : 0.62;
        const len = R * (0.014 + 0.024 * wave);
        ctx.moveTo(cx + Math.cos(ang) * rOuter, cy + Math.sin(ang) * rOuter);
        ctx.lineTo(cx + Math.cos(ang) * (rOuter + len), cy + Math.sin(ang) * (rOuter + len));
      }
      ctx.stroke();
      ctx.strokeStyle = ac[64];
      ctx.lineWidth = 1.5 * lineScale;
      for (let k = 0; k < 3; k++) {
        const start = t * 0.52 + k * (TAU / 3);
        const span = 0.62 + 0.16 * Math.sin(t * 1.6 + k * 1.4);
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.085, start, start + span);
        ctx.stroke();
      }
    } else if (phase === 'thinking') {
      ctx.strokeStyle = ac[64];
      ctx.lineWidth = 1.55 * lineScale;
      for (let k = 0; k < 3; k++) {
        const start = t * 0.82 + k * (TAU / 3);
        const span = 0.68 + 0.2 * Math.sin(t * 1.7 + k * 1.2);
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.07, start, start + span);
        ctx.stroke();
      }
      ctx.strokeStyle = pr[56];
      ctx.lineWidth = 1.2 * lineScale;
      for (let k = 0; k < 6; k++) {
        const ang = -t * 0.6 + k * (TAU / 6) + 0.24;
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.155, ang, ang + 0.16);
        ctx.stroke();
      }
    } else if (phase === 'answering') {
      ctx.strokeStyle = ac[82];
      ctx.lineWidth = 1.8 * lineScale;
      for (let k = 0; k < 4; k++) {
        const start = t * 1.65 + k * (TAU / 4);
        const span = 0.56 + 0.12 * Math.sin(t * 3.1 + k * 0.8);
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.07, start, start + span);
        ctx.stroke();
      }
      ctx.strokeStyle = pr[62];
      ctx.lineWidth = 1.2 * lineScale;
      for (let k = 0; k < 3; k++) {
        const start = -t * 1.05 + k * (TAU / 3) + 0.4;
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.155, start, start + 0.72);
        ctx.stroke();
      }
    } else if (phase === 'speaking') {
      ctx.strokeStyle = ac[74];
      ctx.lineWidth = 1.3 * lineScale;
      ctx.beginPath();
      for (let k = 0; k < 56; k++) {
        const ang = t * 0.24 + k * (TAU / 56);
        const wave = Math.abs(Math.sin(t * 6.4 + k * 0.57)) * (0.55 + 0.45 * Math.abs(Math.sin(t * 2.1 + k * 0.23)));
        const len = R * (0.012 + 0.048 * (ambient ? wave : 0.45));
        ctx.moveTo(cx + Math.cos(ang) * rOuter, cy + Math.sin(ang) * rOuter);
        ctx.lineTo(cx + Math.cos(ang) * (rOuter + len), cy + Math.sin(ang) * (rOuter + len));
      }
      ctx.stroke();
      ctx.strokeStyle = pr[60];
      ctx.lineWidth = 1.25 * lineScale;
      for (let k = 0; k < 2; k++) {
        const start = -t * 0.72 + k * Math.PI;
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.085, start, start + 1.15);
        ctx.stroke();
      }
    } else if (isDone) {
      ctx.strokeStyle = ac[76];
      ctx.lineWidth = 1.9 * lineScale;
      for (let k = 0; k < 4; k++) {
        const start = 0.34 + k * (TAU / 4) + t * 0.12;
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.07, start, start + 0.9);
        ctx.stroke();
      }
      ctx.strokeStyle = pr[48];
      ctx.lineWidth = 1.1 * lineScale;
      for (let k = 0; k < 4; k++) {
        const ang = 0.78 + k * (TAU / 4) + t * 0.12;
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.145, ang, ang + 0.34);
        ctx.stroke();
      }
    } else {
      // error: broken alert arcs that breathe, never a fabricated recovery state.
      const blink = ambient ? 0.55 + 0.45 * Math.sin(t * 5.2) : 0.78;
      ctx.strokeStyle = al[Math.round((0.48 + 0.28 * blink) * 100)];
      ctx.lineWidth = 1.7 * lineScale;
      for (let k = 0; k < 6; k++) {
        const start = t * 0.22 + k * (TAU / 6);
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.07, start, start + 0.56);
        ctx.stroke();
      }
      ctx.strokeStyle = al[42];
      ctx.lineWidth = 1.1 * lineScale;
      for (let k = 0; k < 6; k++) {
        const start = -t * 0.16 + k * (TAU / 6) + 0.36;
        ctx.beginPath();
        ctx.arc(cx, cy, rBase * 1.15, start, start + 0.25);
        ctx.stroke();
      }
    }

    // Additive halo points: the same pre-rendered glow sprites used everywhere.
    ctx.globalCompositeOperation = 'lighter';
    const sprite = isError ? this.alertSprite : phase === 'thinking' ? this.primarySprite : this.accentSprite;
    const points = isDone ? 4 : 8;
    const glowSize = R * (phase === 'thinking' ? 0.15 : 0.17);
    const spin = phase === 'thinking' ? 0.26
      : phase === 'answering' ? -0.48
        : phase === 'speaking' ? 0.32
          : phase === 'listening' ? -0.22
            : 0.12;
    const strength = isError ? 0.1 : isDone ? 0.11 : 0.15;
    for (let k = 0; k < points; k++) {
      const ang = t * spin + k * (TAU / points) + (isDone ? 0.28 : 0);
      const wave = ambient ? 0.58 + 0.42 * Math.sin(t * 2.3 + k * 1.61 + (isError ? 1.2 : 0)) : 0.72;
      ctx.globalAlpha = Math.max(0.02, strength * (0.62 + 0.38 * wave));
      ctx.drawImage(
        sprite,
        cx + Math.cos(ang) * rGlow - glowSize / 2,
        cy + Math.sin(ang) * rGlow - glowSize / 2,
        glowSize,
        glowSize,
      );
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* Neural filament layers                                              */
  /* ------------------------------------------------------------------ */

  private neuralRamp(hue: number): string[] {
    return hue === 2 ? this.ramps.alert : hue === 1 ? this.ramps.accent : this.ramps.primary;
  }

  private neuralSprite(hue: number): HTMLCanvasElement {
    return hue === 2 ? this.alertSprite : hue === 1 ? this.accentSprite : this.primarySprite;
  }

  private nodeT(i: number, k: number): number {
    const count = this.neuralNodesPerFlow;
    const base = (k + 1) / (count + 1);
    const jitter = (hash(i * 9.17 + k * 3.41 + 0.5) - 0.5) * 0.035;
    return clamp(base + jitter, 0.12, 0.9);
  }

  private branchesForFlow(i: number): number {
    return 1 + (this.neuralExtraBranches && this.flows[i]?.targetIndex === -1 ? 1 : 0);
  }

  /**
   * Builds one organic dendrite branching off a filament. The branch shares its
   * starting tangent with the parent axon, then peels sideways along the flow
   * normal. branchTipScratchX/Y expose the terminal bouton for the crisp pass.
   */
  private addDendrite(
    ctx: CanvasRenderingContext2D,
    i: number,
    b: number,
    baseStart: number,
    cx: number,
    cy: number,
    animTime: number,
  ): void {
    const a = this.appearance;
    if (!a) return;
    const flow = this.flows[i];
    const density = clamp(a.ring.filamentDensity, 0.6, 1.5);
    const hBase = hash(i * 9.41 + b * 5.17 + 1.7);
    let t0: number;
    let t1: number;
    if (b === 0) {
      t0 = 0.27 + 0.09 * hBase;
      t1 = Math.min(0.86, t0 + 0.2 + 0.06 * hash(i * 2.63 + 0.9));
    } else {
      t0 = 0.54 + 0.07 * hash(i * 3.93 + 7.2);
      t1 = Math.min(0.9, t0 + 0.15 + 0.04 * hash(i * 6.11 + 3.8));
    }
    const side = hash(i * 5.1 + b * 3.3 + 2.2) > 0.5 ? 1 : -1;
    const sway = 0.9 + 0.12 * Math.sin(animTime * (0.5 + 0.22 * hBase) + flow.phase * TAU);
    const lateral = this.R * (b === 0 ? 0.055 + 0.025 * hBase : 0.04 + 0.02 * hBase) * density * sway;

    const p0 = this.cubicPoint(t0, i, baseStart, cx, cy);
    const x0 = p0[0];
    const y0 = p0[1];
    const p1 = this.cubicPoint(t1, i, baseStart, cx, cy);
    const x1 = p1[0];
    const y1 = p1[1];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy) || 1;
    const nx = (-dy / length) * side;
    const ny = (dx / length) * side;
    const c1x = x0 + dx * 0.25 + nx * lateral * 1.35;
    const c1y = y0 + dy * 0.25 + ny * lateral * 1.35;
    const c2x = x0 + dx * 0.72 + nx * lateral * 0.85;
    const c2y = y0 + dy * 0.72 + ny * lateral * 0.85;
    const ex = x1 + dx * 0.12 + nx * lateral * 0.45;
    const ey = y1 + dy * 0.12 + ny * lateral * 0.45;
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, ex, ey);
    this.branchTipScratchX = ex;
    this.branchTipScratchY = ey;
  }

  private drawNeuralDendrites(
    ctx: CanvasRenderingContext2D,
    baseStart: number,
    cx: number,
    cy: number,
    animTime: number,
    audioEnergy: number,
    audioResponse: Float32Array,
    activeLink: number,
  ): void {
    const a = this.appearance;
    if (!a) return;
    const n = this.slots.length;
    const ac = this.ramps.accent;
    const pr = this.ramps.primary;
    const al = this.ramps.alert;
    const lineScale = this.lineScale;
    const energyAt = this.neural.flowEnergy;
    const arrival = this.neural.arrivalFlash;

    /* soft organic understory, one batched stroke */
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if (!this.slots[i].binding.enabled) continue;
      const branches = this.branchesForFlow(i);
      for (let b = 0; b < branches; b++) this.addDendrite(ctx, i, b, baseStart, cx, cy, animTime);
    }
    ctx.strokeStyle = ac[Math.round(clamp(0.065 + audioEnergy * 0.035, 0, 0.2) * 100)];
    ctx.lineWidth = 2.4 * lineScale;
    ctx.stroke();

    let branchSlot = 0;
    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (!slot.binding.enabled) continue;
      const flow = this.flows[i];
      const act = clamp(slot.activity, 0, 1);
      const elev = clamp(slot.elevate, 0, 1);
      const energy = energyAt[i] ?? 0;
      const localAudio = audioResponse[i] ?? 0;
      const linked = activeLink < 0 || i === activeLink || flow.targetIndex === activeLink || this.flows[activeLink]?.targetIndex === i;
      const mode = eColor(slot);
      const hue = slot.alert || mode === 'alert'
        ? 2
        : mode === 'accent' || act > 0.58 || elev > 0.2 || energy > 0.26
          ? 1
          : 0;
      const ramp = hue === 2 ? al : hue === 1 ? ac : pr;
      const branches = this.branchesForFlow(i);
      for (let b = 0; b < branches; b++) {
        const hBase = hash(i * 9.41 + b * 5.17 + 1.7);
        const breathe = 0.5 + 0.5 * Math.sin(
          animTime * (0.62 + 0.24 * hBase + localAudio * 0.55) + flow.phase * TAU + b * 1.9,
        );
        let alpha = (
          0.13 + 0.25 * act + 0.24 * elev + 0.06 * audioEnergy + 0.26 * localAudio
          + 0.52 * energy + 0.08 * breathe
        ) * (slot.muted ? 0.24 : 1);
        if (activeLink >= 0) alpha *= linked ? 1.5 : 0.16;
        alpha = clamp(alpha, 0.025, 0.95);
        ctx.strokeStyle = ramp[Math.round(alpha * 100)];
        ctx.lineWidth = (
          0.72 + 0.2 * elev + 0.45 * energy + 0.2 * localAudio
        ) * (b === 0 ? 1 : 0.85) * lineScale;
        ctx.beginPath();
        this.addDendrite(ctx, i, b, baseStart, cx, cy, animTime);
        ctx.stroke();

        ctx.fillStyle = ramp[Math.round(clamp(alpha * 1.65 + 0.04, 0, 1) * 100)];
        ctx.beginPath();
        ctx.arc(
          this.branchTipScratchX,
          this.branchTipScratchY,
          (1.05 + 0.45 * energy + 0.25 * elev + 0.35 * localAudio) * lineScale,
          0,
          TAU,
        );
        ctx.fill();

        if (branchSlot < this.neuralBranchCount) {
          this.branchTipX[branchSlot] = this.branchTipScratchX;
          this.branchTipY[branchSlot] = this.branchTipScratchY;
          this.branchHue[branchSlot] = hue;
          const glowGain = activeLink >= 0 ? (linked ? 1.25 : 0.12) : 1;
          this.branchGlow[branchSlot] = clamp(
            (0.14 + 0.85 * energy + 0.22 * act + 0.16 * elev + 0.12 * arrival[i] + 0.3 * localAudio)
            * (slot.muted ? 0.25 : 1) * glowGain,
            0,
            1,
          );
          branchSlot += 1;
        }
      }
    }
  }

  private drawNeuralNodes(
    ctx: CanvasRenderingContext2D,
    baseStart: number,
    cx: number,
    cy: number,
    animTime: number,
    audioEnergy: number,
    audioResponse: Float32Array,
    activeLink: number,
  ): void {
    const n = this.slots.length;
    const pr = this.ramps.primary;
    const ac = this.ramps.accent;
    const al = this.ramps.alert;
    const lineScale = this.lineScale;
    const energyAt = this.neural.flowEnergy;
    const arrival = this.neural.arrivalFlash;
    const nodesPerFlow = this.neuralNodesPerFlow;
    let nodeSlot = 0;

    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (!slot.binding.enabled) continue;
      const flow = this.flows[i];
      const act = clamp(slot.activity, 0, 1);
      const elev = clamp(slot.elevate, 0, 1);
      const energy = energyAt[i] ?? 0;
      const localAudio = audioResponse[i] ?? 0;
      const linked = activeLink < 0 || i === activeLink || flow.targetIndex === activeLink || this.flows[activeLink]?.targetIndex === i;
      const mode = eColor(slot);
      const mutedGain = slot.muted ? 0.28 : 1;
      const linkGain = activeLink >= 0 ? (linked ? 1.55 : 0.16) : 1;
      for (let k = 0; k < nodesPerFlow; k++) {
        const t = this.nodeT(i, k);
        const p = this.cubicPoint(t, i, baseStart, cx, cy);
        const x = p[0];
        const y = p[1];
        const spark = this.neural.excitationAt(i, t);
        const phase = hash(i * 7.3 + k * 4.1 + 0.9);
        const breathe = 0.5 + 0.5 * Math.sin(
          animTime * (0.9 + 0.55 * phase + localAudio * 0.5) + flow.phase * TAU + k * 1.7,
        );
        let alpha = (
          0.24 + 0.38 * act + 0.26 * elev + 0.06 * audioEnergy + 0.3 * localAudio + 0.45 * energy + 0.5 * spark
          + 0.08 * breathe + 0.25 * arrival[i]
        ) * mutedGain;
        alpha *= linkGain;
        alpha = clamp(alpha, 0.04, 0.98);
        const hue = slot.alert || mode === 'alert'
          ? 2
          : mode === 'accent' || act > 0.58 || elev > 0.2 || spark > 0.18
            ? 1
            : 0;
        const ramp = hue === 2 ? al : hue === 1 ? ac : pr;
        const radius = (
          1.25 + 0.75 * act + 0.55 * elev + 0.55 * spark + 0.45 * localAudio
        ) * (k === 0 ? 1 : 0.9) * lineScale;

        /* crisp synaptic diamond */
        ctx.fillStyle = ramp[Math.round(alpha * 100)];
        ctx.beginPath();
        ctx.moveTo(x, y - radius * 1.25);
        ctx.lineTo(x + radius, y);
        ctx.lineTo(x, y + radius * 1.25);
        ctx.lineTo(x - radius, y);
        ctx.closePath();
        ctx.fill();
        if (spark > 0.16 || arrival[i] > 0.12) {
          ctx.strokeStyle = ramp[Math.round(clamp(alpha * 0.65 + 0.08, 0, 1) * 100)];
          ctx.lineWidth = 0.75 * lineScale;
          ctx.beginPath();
          ctx.arc(x, y, radius * 2.2 + spark * radius, 0, TAU);
          ctx.stroke();
        }

        if (nodeSlot < this.neuralNodeCount) {
          this.nodeX[nodeSlot] = x;
          this.nodeY[nodeSlot] = y;
          this.nodeHue[nodeSlot] = hue;
          this.nodeGlow[nodeSlot] = clamp(
            alpha * (0.52 + 0.58 * spark + 0.22 * energy + 0.2 * localAudio),
            0,
            0.95,
          );
          this.nodeGlowSize[nodeSlot] = (
            8.5 + 8.5 * act + 6 * spark + 5.5 * elev + 4 * energy + 3.5 * localAudio
          ) * clamp(this.R / 430, 0.8, 1.26) * lineScale;
          nodeSlot += 1;
        }
      }
    }
  }

  private strokeNeuralSlice(
    ctx: CanvasRenderingContext2D,
    i: number,
    from: number,
    to: number,
    segments: number,
    baseStart: number,
    cx: number,
    cy: number,
  ): void {
    const span = to - from;
    if (span <= 0.0001) return;
    ctx.beginPath();
    for (let s = 0; s <= segments; s++) {
      const t = from + (span * s) / segments;
      const p = this.cubicPoint(t, i, baseStart, cx, cy);
      if (s === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    }
    ctx.stroke();
  }

  private drawNeuralLight(
    ctx: CanvasRenderingContext2D,
    baseStart: number,
    cx: number,
    cy: number,
    animTime: number,
    audioEnergy: number,
    activeLink: number,
    tier: AppearanceConfig['motion']['performanceTier'],
    dir: number,
  ): void {
    const R = this.R;
    const lineScale = this.lineScale;
    const n = this.slots.length;
    const pool = this.neural.pool;
    const arrival = this.neural.arrivalFlash;

    /* travelling action potentials: soft coma + incandescent core + bright head */
    for (let k = 0; k < pool.length; k++) {
      const imp = pool[k];
      if (!imp.active || imp.delay > 0) continue;
      const slot = this.slots[imp.origin];
      const flow = this.flows[imp.origin];
      if (!slot || !flow || !slot.binding.enabled) continue;
      const t = clamp(imp.t, 0.01, 1);
      const linked = activeLink < 0 || imp.origin === activeLink || flow.targetIndex === activeLink || this.flows[activeLink]?.targetIndex === imp.origin;
      const gain = clamp((activeLink >= 0 ? (linked ? 1.15 : 0.18) : 1) * (slot.muted ? 0.3 : 1), 0, 1.25);
      const ramp = this.neuralRamp(imp.hue);
      const tailT = Math.max(0, t - imp.tail);
      const hotT = Math.max(0, t - imp.tail * 0.42);

      const softAlpha = clamp(
        (imp.audio
          ? 0.09 + 0.15 * imp.strength
          : (0.11 + 0.2 * imp.strength) * (imp.ambient ? 0.78 : 1)) * gain,
        0.02,
        0.65,
      );
      ctx.strokeStyle = ramp[Math.round(softAlpha * 100)];
      ctx.lineWidth = (imp.audio ? 5.2 : imp.ambient ? 4.6 : 7.2) * lineScale;
      this.strokeNeuralSlice(ctx, imp.origin, tailT, t, imp.audio ? 6 : imp.ambient ? 5 : 8, baseStart, cx, cy);

      const coreAlpha = imp.audio
        ? 0.42 + 0.3 * imp.strength
        : (0.5 + 0.4 * imp.strength) * (imp.ambient ? 0.62 : 1);
      ctx.strokeStyle = ramp[Math.round(clamp(coreAlpha * gain, 0, 0.97) * 100)];
      ctx.lineWidth = (imp.audio ? 1.25 : imp.ambient ? 1.5 : 2.5) * lineScale;
      this.strokeNeuralSlice(ctx, imp.origin, hotT, t, imp.ambient ? 4 : 6, baseStart, cx, cy);

      const p = this.cubicPoint(t, imp.origin, baseStart, cx, cy);
      const hx = p[0];
      const hy = p[1];
      const headSize = (
        imp.audio ? 17 + 10 * imp.strength : imp.ambient ? 15 + 7 * imp.strength : 24 + 17 * imp.strength
      ) * lineScale;
      const headAlpha = imp.audio
        ? 0.3 + 0.24 * imp.strength
        : imp.ambient ? 0.38 : 0.72 + 0.2 * imp.strength;
      ctx.globalAlpha = clamp(headAlpha * gain, 0, 0.95);
      ctx.drawImage(this.neuralSprite(imp.hue), hx - headSize / 2, hy - headSize / 2, headSize, headSize);
      const pinSize = headSize * 0.42;
      const pinAlpha = imp.audio
        ? 0.14 + 0.16 * imp.strength
        : (imp.ambient ? 0.3 : 0.55) * imp.strength;
      ctx.globalAlpha = clamp(pinAlpha * gain, 0, 0.95);
      ctx.drawImage(
        imp.audio && imp.hue === 1 ? this.accentSprite : this.primarySprite,
        hx - pinSize / 2,
        hy - pinSize / 2,
        pinSize,
        pinSize,
      );
    }
    ctx.globalAlpha = 1;

    /* arrival/source synapse bloom at the inner edge of the barcode tunnel */
    for (let i = 0; i < n; i++) {
      const flash = arrival[i] ?? 0;
      if (flash < 0.035) continue;
      const slot = this.slots[i];
      if (!slot.binding.enabled) continue;
      const flow = this.flows[i];
      const linked = activeLink < 0 || i === activeLink || flow.targetIndex === activeLink || this.flows[activeLink]?.targetIndex === i;
      const gain = (activeLink >= 0 ? (linked ? 1.15 : 0.18) : 1) * (slot.muted ? 0.25 : 1);
      if (gain < 0.05) continue;
      const angle = baseStart + this.baseCenters[i];
      const x = cx + Math.cos(angle) * this.flowStartR;
      const y = cy + Math.sin(angle) * this.flowStartR;
      const size = R * (0.1 + 0.12 * Math.min(1, flash));
      ctx.globalAlpha = clamp(flash * 0.58 * gain, 0, 0.75);
      const sprite = slot.alert ? this.alertSprite : slot.pulse > 0.05 || flash > 0.2 || eColor(slot) === 'accent' ? this.accentSprite : this.primarySprite;
      ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;

    /* node halos: event-excited nodes are always shown, quiet nodes use a stride budget */
    const nodeStride = tier === 'quality' ? 1 : tier === 'balanced' ? 2 : 3;
    for (let i = 0; i < this.neuralNodeCount; i++) {
      const glow = this.nodeGlow[i];
      if (glow < 0.08) continue;
      if (nodeStride > 1 && glow < 0.36 && i % nodeStride !== 0) continue;
      const size = this.nodeGlowSize[i];
      ctx.globalAlpha = clamp(glow, 0, 0.92);
      ctx.drawImage(this.neuralSprite(this.nodeHue[i]), this.nodeX[i] - size / 2, this.nodeY[i] - size / 2, size, size);
    }

    /* dendritic terminals glow when their axon carries energy */
    const branchStride = tier === 'quality' ? 1 : tier === 'balanced' ? 2 : 3;
    for (let i = 0; i < this.neuralBranchCount; i++) {
      const glow = this.branchGlow[i];
      if (glow < 0.1) continue;
      if (branchStride > 1 && glow < 0.32 && i % branchStride !== 0) continue;
      const size = (7 + 10 * glow) * lineScale;
      ctx.globalAlpha = clamp(glow * 0.7, 0, 0.72);
      ctx.drawImage(
        this.neuralSprite(this.branchHue[i]),
        this.branchTipX[i] - size / 2,
        this.branchTipY[i] - size / 2,
        size,
        size,
      );
    }
    ctx.globalAlpha = 1;

    /* core feedback: hot rim, radial corona, perimeter glints and two shock rings */
    const surge = this.neural.coreSurge;
    if (surge > 0.012) {
      const ramp = this.neuralRamp(this.neural.coreHue);
      const sprite = this.neuralSprite(this.neural.coreHue);
      ctx.strokeStyle = ramp[Math.round(clamp(surge * 0.3, 0, 0.5) * 100)];
      ctx.lineWidth = (4 + surge * 14) * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.433, 0, TAU);
      ctx.stroke();

      ctx.strokeStyle = ramp[Math.round(clamp(surge * 0.72, 0, 0.82) * 100)];
      ctx.lineWidth = (0.9 + surge * 1.2) * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.434, 0, TAU);
      ctx.stroke();

      const spokes = 24;
      ctx.strokeStyle = ramp[Math.round(clamp(surge * 0.48, 0, 0.7) * 100)];
      ctx.lineWidth = (0.8 + surge * 1.15) * lineScale;
      ctx.beginPath();
      for (let k = 0; k < spokes; k++) {
        const angle = animTime * 0.28 * dir + (k / spokes) * TAU;
        const r0 = R * 0.436;
        const r1 = r0 + R * (0.012 + 0.04 * surge * (0.7 + 0.3 * Math.sin(k * 2.7 + animTime * 3)));
        ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
        ctx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
      }
      ctx.stroke();

      const glints = 12;
      for (let k = 0; k < glints; k++) {
        const angle = animTime * 0.12 * dir + (k / glints) * TAU;
        const size = (10 + 22 * surge) * lineScale;
        const x = cx + Math.cos(angle) * R * 0.432;
        const y = cy + Math.sin(angle) * R * 0.432;
        ctx.globalAlpha = clamp(surge * 0.55, 0, 0.65);
        ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;

      const age = 1 - clamp(surge, 0, 1);
      for (let ring = 0; ring < 2; ring++) {
        const f = clamp(age * (ring === 0 ? 1.15 : 1.8) - ring * 0.12, 0, 1);
        if (f <= 0.02) continue;
        const radius = R * (0.437 + 0.17 * f);
        ctx.strokeStyle = ramp[Math.round(clamp((1 - f) * surge * 0.46, 0, 0.6) * 100)];
        ctx.lineWidth = (1.4 - 0.6 * f) * lineScale;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, TAU);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    /* Music-fed core: a warm living breath and fine receptive cilia, deliberately
       without the sharp shock rings used by urgent events. */
    const audioBloom = clamp(
      this.neural.audioCore * 0.82 + this.neural.audioBreath * 0.52 + audioEnergy * 0.05,
      0,
      0.98,
    );
    if (audioBloom > 0.015) {
      const ac = this.ramps.accent;
      const pr = this.ramps.primary;
      const breathe = 0.9 + 0.1 * Math.sin(animTime * 1.1 + audioBloom * 2.6);
      const radius = R * (0.433 + 0.0045 * audioBloom);
      ctx.strokeStyle = pr[Math.round(clamp(audioBloom * 0.12, 0, 0.16) * 100)];
      ctx.lineWidth = (6 + 11 * audioBloom) * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * breathe, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = ac[Math.round(clamp(audioBloom * 0.34, 0, 0.42) * 100)];
      ctx.lineWidth = (1.2 + 1.25 * audioBloom) * lineScale;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.stroke();

      /* Soft cilia rather than alarm spokes. */
      const feelers = 18;
      ctx.strokeStyle = ac[Math.round(clamp(audioBloom * 0.46, 0, 0.54) * 100)];
      ctx.lineWidth = 0.8 * lineScale;
      ctx.beginPath();
      for (let k = 0; k < feelers; k++) {
        const angle = animTime * 0.08 * dir + (k / feelers) * TAU;
        const response = 0.55 + 0.45 * Math.sin(k * 2.23 + animTime * 1.35 + audioBloom * 3.1);
        const r0 = radius * 1.006;
        const r1 = r0 + R * (0.006 + 0.024 * audioBloom * response);
        ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
        ctx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
      }
      ctx.stroke();

      /* A few slow glints; number is fixed so this never allocates or floods the rim. */
      for (let k = 0; k < 6; k++) {
        const angle = animTime * 0.06 * dir + (k / 6) * TAU + 0.35;
        const size = (8 + 16 * audioBloom) * lineScale;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        ctx.globalAlpha = clamp(audioBloom * 0.26, 0, 0.38);
        ctx.drawImage(k % 2 ? this.accentSprite : this.primarySprite, x - size / 2, y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    }
  }

  private addFlowBezier(ctx: CanvasRenderingContext2D, i: number, baseStart: number, cx: number, cy: number): void {
    const R = this.R;
    const f = this.flows[i];
    const sA = baseStart + this.baseCenters[i];
    const sx = cx + Math.cos(sA) * this.flowStartR;
    const sy = cy + Math.sin(sA) * this.flowStartR;
    const c1A = sA + f.c1Off;
    const c1x = cx + Math.cos(c1A) * f.c1R;
    const c1y = cy + Math.sin(c1A) * f.c1R;
    const c2A = sA + f.c2Off;
    const c2x = cx + Math.cos(c2A) * f.c2R;
    const c2y = cy + Math.sin(c2A) * f.c2R;
    const eA = sA + f.endOff;
    const ex = cx + Math.cos(eA) * f.endR;
    const ey = cy + Math.sin(eA) * f.endR;
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, ex, ey);
    void R;
  }

  /** Permanent inward axon for a slot whose logic flow terminates on another slot. */
  private addBasalBezier(ctx: CanvasRenderingContext2D, i: number, baseStart: number, cx: number, cy: number): boolean {
    const b = this.basals[i];
    if (!b) return false;
    const sA = baseStart + this.baseCenters[i];
    const sx = cx + Math.cos(sA) * this.flowStartR;
    const sy = cy + Math.sin(sA) * this.flowStartR;
    const c1A = sA + b.c1Off;
    const c1x = cx + Math.cos(c1A) * b.c1R;
    const c1y = cy + Math.sin(c1A) * b.c1R;
    const c2A = sA + b.c2Off;
    const c2x = cx + Math.cos(c2A) * b.c2R;
    const c2y = cy + Math.sin(c2A) * b.c2R;
    const eA = sA + b.endOff;
    const ex = cx + Math.cos(eA) * b.endR;
    const ey = cy + Math.sin(eA) * b.endR;
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, ex, ey);
    return true;
  }

  /** Cubic Bézier evaluation into a reusable 2-slot scratch buffer (no allocation). */
  private scratch = [0, 0];
  private cubicPoint(t: number, i: number, baseStart: number, cx: number, cy: number): number[] {
    const f = this.flows[i];
    const sA = baseStart + this.baseCenters[i];
    const sx = cx + Math.cos(sA) * this.flowStartR;
    const sy = cy + Math.sin(sA) * this.flowStartR;
    const c1A = sA + f.c1Off;
    const c1x = cx + Math.cos(c1A) * f.c1R;
    const c1y = cy + Math.sin(c1A) * f.c1R;
    const c2A = sA + f.c2Off;
    const c2x = cx + Math.cos(c2A) * f.c2R;
    const c2y = cy + Math.sin(c2A) * f.c2R;
    const eA = sA + f.endOff;
    const ex = cx + Math.cos(eA) * f.endR;
    const ey = cy + Math.sin(eA) * f.endR;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const d = t * t * t;
    this.scratch[0] = a * sx + b * c1x + c * c2x + d * ex;
    this.scratch[1] = a * sy + b * c1y + c * c2y + d * ey;
    return this.scratch;
  }

  private drawLabels(ctx: CanvasRenderingContext2D, baseStart: number, cx: number, cy: number, hoverGlow: number): void {
    if (!this.appearance) return;
    const n = this.slots.length;
    if (!n) return;
    const pr = this.ramps.primary;
    const ac = this.ramps.accent;
    const al = this.ramps.alert;
    const lr = this.labelR;
    const mode = this.labelMode;
    const s = this.labelSizes;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (!slot.binding.enabled) continue;
      const ang = baseStart + (i + 0.5) * this.step;
      const x = cx + Math.cos(ang) * lr;
      const y = cy + Math.sin(ang) * lr;
      const hovered = i === hoverGlow;
      const alert = slot.alert;
      const ramp = alert ? al : hovered || slot.activity > 0.56 || slot.colorRole === 'accent' ? ac : pr;
      const dim = slot.muted ? 0.3 : hovered ? 1 : 0.88;
      const labelAlpha = Math.round(clamp((hovered ? 0.98 : 0.64) * dim, 0, 1) * 100);
      const valueAlpha = Math.round(clamp((hovered ? 1 : 0.92) * dim, 0, 1) * 100);
      const code = String(i + 1).padStart(2, '0');
      if (mode === 'two') {
        ctx.font = this.fonts.code;
        ctx.fillStyle = slot.muted ? pr[Math.round(0.4 * 100)] : ramp[labelAlpha];
        ctx.fillText(`${code}  ${slot.short}`, x, y - s.value * 0.66);
        ctx.font = this.fonts.value;
        ctx.fillStyle = slot.alert ? al[valueAlpha] : pr[valueAlpha];
        ctx.fillText(slot.compactValue, x, y + s.value * 0.46);
        if (hovered) {
          const lineW = Math.max(24, ctx.measureText(slot.compactValue).width + 10);
          ctx.strokeStyle = ac[70];
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x - lineW / 2, y + s.value * 1.16);
          ctx.lineTo(x + lineW / 2, y + s.value * 1.16);
          ctx.stroke();
        }
      } else {
        ctx.font = this.fonts.code;
        ctx.fillStyle = slot.alert ? al[labelAlpha] : ramp[labelAlpha];
        const full = `${code} ${slot.short} ${slot.compactValue}`;
        const short = `${code} ${slot.short}`;
        let text = code;
        if (mode === 'single') {
          if (hovered) text = full;
          else {
            const budget = this.step * lr * 0.9;
            if (ctx.measureText(full).width <= budget) text = full;
            else if (ctx.measureText(short).width <= budget) text = short;
          }
        } else if (hovered) {
          text = full;
        }
        ctx.fillText(text, x, y);
        if (hovered) {
          const w = ctx.measureText(text).width;
          ctx.strokeStyle = ac[64];
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x - w / 2, y + s.code * 0.9);
          ctx.lineTo(x + w / 2, y + s.code * 0.9);
          ctx.stroke();
        }
      }
    }
  }

  /** Typography diagnostics used by the automated minimum-font-size checks. */
  typography(): { code: number; label: number; value: number; scale: number; mode: 'two' | 'single' | 'compact' } | null {
    if (!this.appearance) return null;
    return { ...this.labelSizes, mode: this.labelMode };
  }

  /** Live neural activity and render budgets, exposed through HudEngine.diagnostics(). */
  neuralDiagnostics(): NeuralSceneDiagnostics | null {
    if (!this.appearance) return null;
    const d = this.neural.diagnostics();
    return {
      ...d,
      nodes: this.neuralNodeCount,
      branches: this.neuralBranchCount,
      basalTrunks: this.neuralBasalCount,
      coreConnections: this.neuralCoreConnections,
      coreContactGapPx: this.neuralCoreGapPx,
      maxActive: this.neural.limit(),
      mode: this.appearance.motion.level,
    };
  }

  /** Evidence for the opt-in FIBER FIELD layer; null fields mean the theme is not active. */
  fiberDiagnostics(): {
    active: boolean;
    cacheReady: boolean;
    bundles: number;
    strands: number;
    beads: number;
    burstFrames: number;
    spikes: number;
    tier: AppearanceConfig['motion']['performanceTier'] | null;
  } {
    return {
      active: this.fiberMode,
      cacheReady: Boolean(this.fiberMode && this.fiberBedCanvas),
      bundles: this.fiberBundleCount,
      strands: this.fiberStrandCount,
      beads: this.fiberBeadCount,
      burstFrames: this.fiberBurstFrames,
      spikes: this.fiberSpikeCount,
      tier: this.appearance?.motion.performanceTier ?? null,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.neural.sleep();
    this.chassisCanvas = null;
    this.matrixCanvas = null;
    this.fiberBedCanvas = null;
    this.slots = [];
  }
}

function eColor(slot: SlotRuntime): 'primary' | 'accent' | 'alert' {
  const override = slot.colorRole;
  if (override === 'accent' || override === 'alert') return override;
  return 'primary';
}

export type { SlotBinding };
export { clamp as clampNumber };

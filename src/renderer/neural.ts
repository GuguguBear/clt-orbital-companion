import type { PerformanceTier } from '../shared/types';
import type { SlotRuntime } from '../runtime/slotRuntime';

/**
 * Framework-free action-potential scheduler for the inner neural filaments.
 *
 * The scheduler owns only the event/ambient propagation state. HudRenderer samples
 * the pool every frame and draws the travelling impulses with its pre-rendered
 * sprites. All impulses are preallocated here so the draw path never creates
 * per-frame objects or arrays.
 */

export type NeuralHue = 0 | 1 | 2;

export interface NeuralFlow {
  targetIndex: number;
  phase: number;
  speed: number;
}

type MotionLevel = 'full' | 'calm' | 'static';

export interface NeuralImpulse {
  active: boolean;
  /** Index of the source slot whose filament this impulse follows. */
  origin: number;
  /** Normalised cubic position 0..1. */
  t: number;
  speed: number;
  strength: number;
  hue: NeuralHue;
  delay: number;
  /** Number of slot-to-slot hops already completed in an event cascade. */
  depth: number;
  ambient: boolean;
  /** Visual-only music-driven impulse (uses the sensory pool, never an event). */
  audio: boolean;
  tail: number;
}

export interface NeuralDiagnostics {
  activeImpulses: number;
  queuedImpulses: number;
  spawnedEvents: number;
  spawnedAmbient: number;
  /** Visual-only impulses injected by the AI HUD state (never counted as events). */
  spawnedAi: number;
  eventPropagations: number;
  eventCoreHits: number;
  coreHits: number;
  coreSurge: number;
  /** Visual-only sensory impulses triggered by live audio. */
  spawnedAudio: number;
  /** Music-driven impulses currently travelling through the filaments. */
  activeAudio: number;
  audioCoreHits: number;
  audioActive: boolean;
  /** Transient music bloom at the core after a sensory wave arrives. */
  audioCore: number;
  /** Continuous tone envelope (bass/mid/high) used by the core's calm breathing. */
  audioBreath: number;
  audioPresence: number;
  /** Strongest local sensory response on the ring (0..1). */
  audioPeak: number;
}

export interface NeuralSceneDiagnostics extends NeuralDiagnostics {
  nodes: number;
  branches: number;
  basalTrunks: number;
  coreConnections: number;
  /** Gap between the outermost axon terminal and the 0.441R core bezel. */
  coreContactGapPx: number;
  maxActive: number;
  mode: 'full' | 'calm' | 'static';
}

const MAX_CASCADE_DEPTH = 2;
const TAU = Math.PI * 2;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
};

function tierLimit(tier: PerformanceTier, motionLevel: MotionLevel): number {
  const base = tier === 'eco' ? 14 : tier === 'quality' ? 36 : 28;
  return motionLevel === 'calm' ? Math.max(8, Math.floor(base * 0.65)) : base;
}

function ambientInterval(tier: PerformanceTier, motionLevel: MotionLevel, filamentDensity: number, seq: number): number {
  const base = tier === 'eco' ? 1.25 : tier === 'quality' ? 0.64 : 0.84;
  const calm = motionLevel === 'calm' ? 1.75 : 1;
  const density = 1 / Math.sqrt(clamp(filamentDensity, 0.5, 1.6));
  return base * calm * density * (0.84 + 0.32 * hash(seq * 2.19 + 4.7));
}

export class NeuralNetwork {
  /** Fixed pool; inactive entries are reused, never replaced. */
  readonly pool: NeuralImpulse[];
  /** Per-slot arrival flash, sampled by the renderer for synapse blooms. */
  arrivalFlash: Float32Array = new Float32Array(0);
  /** Per-flow energy sampled by the renderer for axon/node/dendrite brightness. */
  flowEnergy: Float32Array = new Float32Array(0);
  /** Per-slot, frequency-mapped sensory response used by the renderer. */
  audioReaction: Float32Array = new Float32Array(0);

  coreSurge = 0;
  coreHue: NeuralHue = 1;
  audioCore = 0;
  audioBreath = 0;
  audioPresence = 0;
  audioActive = false;

  private slotCount = 0;
  private flowTargets = new Int32Array(0);
  private lastPulseStart = new Float64Array(0);
  private activeCount = 0;
  private lastLimit = 0;

  private ambientTimer = 0.3;
  private ambientSeq = 0;

  private spawnedEvents = 0;
  private spawnedAmbient = 0;
  private spawnedAi = 0;
  private spawnedAudio = 0;
  private aiSequence = 0;
  private eventPropagations = 0;
  private eventCoreHits = 0;
  private coreHits = 0;
  private audioCoreHits = 0;
  private audioClock = 0;
  private audioCooldown = 0;
  private audioFlowTimer = 0;
  private audioFluxBaseline = 0;
  private audioPrevBands = new Float32Array(64);
  private audioBandDelta = new Float32Array(64);
  private audioTarget = new Float32Array(0);
  private audioLastSpawn = new Float64Array(0);

  constructor(poolSize = 48) {
    this.pool = new Array(poolSize);
    for (let i = 0; i < poolSize; i++) {
      this.pool[i] = {
        active: false,
        origin: 0,
        t: 0,
        speed: 1,
        strength: 0.3,
        hue: 0,
        delay: 0,
        depth: 0,
        ambient: true,
        audio: false,
        tail: 0.2,
      };
    }
  }

  /** Called whenever slots or flow topology change. Resets transient state. */
  configure(slotCount: number, flows: readonly NeuralFlow[]): void {
    this.slotCount = slotCount;
    this.flowTargets = new Int32Array(slotCount);
    this.lastPulseStart = new Float64Array(slotCount);
    this.arrivalFlash = new Float32Array(slotCount);
    this.flowEnergy = new Float32Array(slotCount);
    this.audioReaction = new Float32Array(slotCount);
    this.audioTarget = new Float32Array(slotCount);
    this.audioLastSpawn = new Float64Array(slotCount);
    for (let i = 0; i < slotCount; i++) {
      this.flowTargets[i] = flows[i]?.targetIndex ?? -1;
    }
    this.reset();
  }

  private reset(): void {
    for (const imp of this.pool) imp.active = false;
    this.activeCount = 0;
    this.coreSurge = 0;
    this.coreHue = 1;
    this.arrivalFlash.fill(0);
    this.flowEnergy.fill(0);
    this.audioReaction.fill(0);
    this.audioTarget.fill(0);
    this.audioLastSpawn.fill(-1);
    this.audioPrevBands.fill(0);
    this.audioBandDelta.fill(0);
    this.lastPulseStart.fill(0);
    this.ambientTimer = 0.3;
    this.ambientSeq = 0;
    this.spawnedEvents = 0;
    this.spawnedAmbient = 0;
    this.spawnedAi = 0;
    this.spawnedAudio = 0;
    this.aiSequence = 0;
    this.eventPropagations = 0;
    this.eventCoreHits = 0;
    this.coreHits = 0;
    this.audioCoreHits = 0;
    this.audioCore = 0;
    this.audioBreath = 0;
    this.audioPresence = 0;
    this.audioActive = false;
    this.audioClock = 0;
    this.audioCooldown = 0;
    this.audioFlowTimer = 0;
    this.audioFluxBaseline = 0;
  }

  /**
   * Inject visual-only activity for an active AI phase. These impulses use the
   * existing pooled sprites/core feedback and are marked ambient so they never
   * count as notifications/events or trigger event cascades. Every other
   * impulse prefers a filament that terminates at the core, keeping the HUD's
   * listening/thinking/answering/speaking state visible at the centre.
   */
  injectAi(slots: readonly SlotRuntime[], count: number, strength: number, hue: NeuralHue = 1): number {
    if (this.slotCount <= 0) return 0;
    const limit = this.lastLimit || this.pool.length;
    const total = Math.max(1, Math.min(4, Math.floor(count) || 1));
    let spawned = 0;
    for (let k = 0; k < total; k++) {
      if (this.activeCount >= limit) break;
      const seed = this.aiSequence * 3.71 + k * 2.37;
      const base = Math.floor(hash(seed) * this.slotCount) % this.slotCount;
      const wantCore = k % 2 === 0;
      let chosen = -1;
      for (let pass = 0; pass < (wantCore ? 2 : 1) && chosen < 0; pass++) {
        for (let off = 0; off < this.slotCount; off++) {
          const idx = (base + off * 5 + pass) % this.slotCount;
          if (wantCore && pass === 0 && this.flowTargets[idx] !== -1) continue;
          const slot = slots[idx];
          if (!slot || !slot.binding.enabled || slot.muted) continue;
          chosen = idx;
          break;
        }
      }
      if (chosen < 0) continue;
      const speed = 0.86 + 0.22 * hash(seed * 2.63 + 0.7);
      if (this.spawn(chosen, strength, hue, speed, 0, 0, true, limit)) spawned += 1;
    }
    this.aiSequence += 1;
    this.spawnedAi += spawned;
    return spawned;
  }

  /** Drop travelling impulses when entering static mode; cumulative counters stay. */
  sleep(): void {
    for (const imp of this.pool) imp.active = false;
    this.activeCount = 0;
    this.coreSurge = 0;
    this.audioCore = 0;
    this.audioBreath = 0;
    this.audioPresence = 0;
    this.audioActive = false;
    this.audioCooldown = 0;
    this.audioFlowTimer = 0;
    this.audioFluxBaseline = 0;
    this.flowEnergy.fill(0);
    this.arrivalFlash.fill(0);
    this.audioReaction.fill(0);
    this.audioTarget.fill(0);
    this.audioBandDelta.fill(0);
    this.audioPrevBands.fill(0);
    this.ambientTimer = 0.3;
  }

  /**
   * Translate the music spectrum into sensory activity.
   *
   * - 64 bands are mapped around the physical ring, with a small lateral
   *   diffusion into neighbouring neurons (a living tissue, not 64 isolated EQ bars).
   * - Positive spectral flux triggers sparse, bass/mid/high-coloured action
   *   potentials from the strongest newly excited sector. These have their own
   *   visual counter and never affect event/AI diagnostics.
   * - Sustained passages emit quiet "current" impulses so pads and drones still
   *   make the network breathe; silence releases the response and lets ordinary
   *   spontaneous firing return.
   * - Static motion is a strict freeze: no audio activity is generated.
   *
   * All buffers are preallocated; this runs inside the existing rAF draw and adds
   * no timers, WebAudio nodes, or per-frame objects.
   */
  updateAudio(
    dtRaw: number,
    slots: readonly SlotRuntime[],
    tier: PerformanceTier,
    motionLevel: MotionLevel,
    bands: Float32Array,
    energy: number,
    bass: number,
    mid: number,
    high: number,
    active: boolean,
    baseStart: number,
  ): void {
    const dt = clamp(dtRaw, 0, 0.5);
    const n = this.slotCount;
    const bandCount = bands.length;
    const limit = tierLimit(tier, motionLevel);
    this.lastLimit = limit;
    this.audioClock += dt;
    this.audioCooldown = Math.max(0, this.audioCooldown - dt);
    this.audioFlowTimer -= dt;

    if (motionLevel === 'static' || n <= 0 || bandCount <= 0 || !active || energy <= 0.004) {
      this.audioActive = false;
      const decay = Math.exp(-dt * 2.3);
      for (let i = 0; i < n; i++) {
        const next = this.audioReaction[i] * decay;
        this.audioReaction[i] = next < 0.001 ? 0 : next;
        this.audioTarget[i] = 0;
      }
      this.audioBreath *= Math.exp(-dt * 1.6);
      if (this.audioBreath < 0.002) this.audioBreath = 0;
      this.audioPresence *= Math.exp(-dt * 0.9);
      this.audioFluxBaseline *= Math.exp(-dt * 0.85);
      for (let b = 0; b < 64; b++) {
        this.audioPrevBands[b] = b < bandCount ? clamp(bands[b], 0, 1) : 0;
        this.audioBandDelta[b] = 0;
      }
      return;
    }

    this.audioActive = true;
    const safeEnergy = clamp(energy, 0, 1.5);
    const presenceTarget = clamp(0.35 + safeEnergy * 1.1, 0, 1);
    this.audioPresence += (presenceTarget - this.audioPresence) * (1 - Math.exp(-4 * dt));
    const tone = clamp(bass * 0.58 + mid * 0.32 + high * 0.18, 0, 1);
    const breathRate = tone > this.audioBreath ? 4.8 : 1.5;
    this.audioBreath += (tone - this.audioBreath) * (1 - Math.exp(-breathRate * dt));

    /* Positive spectral flux: a new note/beat/drum transient, not steady loudness. */
    let lowRise = 0;
    let midRise = 0;
    let highRise = 0;
    let totalRise = 0;
    for (let b = 0; b < 64; b++) {
      const now = b < bandCount ? clamp(bands[b], 0, 1) : 0;
      const delta = now - this.audioPrevBands[b];
      const rise = delta > 0 ? delta : 0;
      this.audioBandDelta[b] = rise;
      this.audioPrevBands[b] = now;
      totalRise += rise;
      if (b < 8) lowRise += rise;
      else if (b < 36) midRise += rise;
      else highRise += rise;
    }
    lowRise /= 8;
    midRise /= 28;
    highRise /= 28;
    totalRise /= 64;
    const fluxRaw = lowRise * 1.25 + midRise * 0.9 + highRise * 0.75 + totalRise * 1.4;
    const novelty = clamp((fluxRaw - this.audioFluxBaseline * 1.12) * 3.0, 0, 1);
    this.audioFluxBaseline += (fluxRaw - this.audioFluxBaseline) * (1 - Math.exp(-0.8 * dt));

    const audioCap = Math.max(2, Math.floor(limit * 0.78));
    const span = Math.max(1, Math.min(6, Math.round(bandCount / n)));
    const rotation = ((baseStart / TAU) % 1 + 1) % 1;
    let bestSlot = -1;
    let secondSlot = -1;
    let bestScore = 0;
    let secondScore = 0;

    /* Sensory map: frequency bands illuminate the neurons physically nearest
       their angle on the ring, then diffuse gently into their neighbours. */
    for (let i = 0; i < n; i++) {
      const slot = slots[i];
      let target = 0;
      if (slot) {
        const position = ((((rotation + (i + 0.5) / n) % 1) + 1) % 1) * bandCount;
        const start = Math.floor(position - span * 0.5);
        let sum = 0;
        let peak = 0;
        let deltaSum = 0;
        for (let k = 0; k < span; k++) {
          const index = (((start + k) % bandCount) + bandCount) % bandCount;
          const value = bands[index];
          sum += value;
          if (value > peak) peak = value;
          deltaSum += this.audioBandDelta[index];
        }
        const local = (sum / span) * 0.62 + peak * 0.38;
        const localDelta = deltaSum / span;
        const available = slot.binding.enabled && !slot.muted;
        if (available) target = clamp(local * (0.72 + 0.28 * clamp(safeEnergy, 0, 1.5)), 0, 1);
        if (available && this.audioClock - this.audioLastSpawn[i] > 0.26) {
          const score = localDelta * (0.45 + local) * (0.55 + 0.45 * target);
          if (score > bestScore) {
            secondScore = bestScore;
            secondSlot = bestSlot;
            bestScore = score;
            bestSlot = i;
          } else if (score > secondScore) {
            secondScore = score;
            secondSlot = i;
          }
        }
      }
      this.audioTarget[i] = target;
    }

    for (let i = 0; i < n; i++) {
      const prev = i === 0 ? n - 1 : i - 1;
      const next = i === n - 1 ? 0 : i + 1;
      const slot = slots[i];
      const target = slot && slot.binding.enabled && !slot.muted
        ? clamp(
            this.audioTarget[i] * 0.72 + this.audioTarget[prev] * 0.14 + this.audioTarget[next] * 0.14,
            0,
            1,
          )
        : 0;
      const current = this.audioReaction[i];
      const rate = target > current ? 18 : 2.6;
      const value = current + (target - current) * (1 - Math.exp(-rate * dt));
      this.audioReaction[i] = value < 0.001 ? 0 : value;
    }

    const audioHue: NeuralHue = midRise + highRise * 0.85 > lowRise * 0.95 ? 1 : 0;

    if (bestSlot >= 0 && novelty > 0.18 && this.audioCooldown <= 0 && this.activeCount < audioCap) {
      const strength = clamp(
        0.25 + 0.34 * novelty + 0.18 * clamp(safeEnergy, 0, 1) + 0.12 * clamp(bass, 0, 1),
        0.24,
        0.76,
      );
      const speed = 0.66 + 0.28 * strength + 0.04 * clamp(high, 0, 1);
      let spawned = 0;
      if (this.spawn(bestSlot, strength, audioHue, speed, 0, 0, true, limit, true)) {
        spawned += 1;
        this.audioLastSpawn[bestSlot] = this.audioClock;
      }
      // A strong onset blooms into a quieter neighbouring echo (never a cascade explosion).
      if (secondSlot >= 0 && novelty > 0.36 && this.activeCount < audioCap) {
        const delay = 0.035 + 0.05 * hash(this.audioClock * 7.3 + 1.1);
        if (this.spawn(secondSlot, strength * 0.64, audioHue === 1 ? 0 : 1, speed * 0.94, delay, 0, true, limit, true)) {
          spawned += 1;
          this.audioLastSpawn[secondSlot] = this.audioClock + 0.12;
        }
      }
      if (spawned > 0) {
        this.spawnedAudio += spawned;
        this.audioCooldown = (tier === 'quality' ? 0.09 : tier === 'balanced' ? 0.12 : 0.17)
          * (motionLevel === 'calm' ? 1.25 : 1);
        const sustain = (tier === 'quality' ? 0.46 : tier === 'balanced' ? 0.64 : 0.92)
          * (motionLevel === 'calm' ? 1.3 : 1);
        if (this.audioFlowTimer < sustain * 0.55) this.audioFlowTimer = sustain * 0.55;
      }
    }

    /* Quiet currents keep legato music and calm pads alive between transients. */
    if (this.audioFlowTimer <= 0 && this.activeCount < audioCap) {
      let pick = -1;
      let bestLevel = 0.12;
      for (let i = 0; i < n; i++) {
        const slot = slots[i];
        if (!slot || !slot.binding.enabled || slot.muted) continue;
        if (this.audioClock - this.audioLastSpawn[i] <= 0.24) continue;
        if (this.audioReaction[i] > bestLevel) {
          bestLevel = this.audioReaction[i];
          pick = i;
        }
      }
      if (pick >= 0) {
        const strength = clamp(0.16 + bestLevel * 0.22 + clamp(bass, 0, 1) * 0.08, 0.18, 0.4);
        const hue: NeuralHue = high + mid * 0.6 > bass * 0.9 ? 1 : 0;
        if (this.spawn(pick, strength, hue, 0.58 + 0.25 * strength, 0, 0, true, limit, true)) {
          this.spawnedAudio += 1;
          this.audioLastSpawn[pick] = this.audioClock;
        }
      }
      this.audioFlowTimer = (tier === 'quality' ? 0.44 : tier === 'balanced' ? 0.62 : 0.9)
        * (motionLevel === 'calm' ? 1.35 : 1);
      if (this.audioFlowTimer < 0.18) this.audioFlowTimer = 0.18;
    }
  }

  /**
   * Advance neural time. The renderer only calls this while motion is ambient;
   * the static motion level therefore freezes the network without a separate flag.
   * Positional arguments avoid allocating an options object on every frame.
   */
  update(
    dtRaw: number,
    slots: readonly SlotRuntime[],
    flows: readonly NeuralFlow[],
    tier: PerformanceTier,
    motionLevel: MotionLevel,
    filamentDensity: number,
    allowSpontaneous = true,
  ): void {
    const dt = clamp(dtRaw, 0, 0.5);
    const limit = tierLimit(tier, motionLevel);
    this.lastLimit = limit;

    const flashDecay = Math.exp(-dt * 3.2);
    const flowDecay = Math.exp(-dt * 2.7);
    for (let i = 0; i < this.slotCount; i++) {
      this.arrivalFlash[i] *= flashDecay;
      this.flowEnergy[i] *= flowDecay;
    }
    this.coreSurge *= Math.exp(-dt * 2.15);
    if (this.coreSurge < 0.002) this.coreSurge = 0;
    this.audioCore *= Math.exp(-dt * 2.35);
    if (this.audioCore < 0.002) this.audioCore = 0;

    /* 1 — new slot pulses become action potentials on their own outgoing filament. */
    for (let i = 0; i < this.slotCount; i++) {
      const slot = slots[i];
      if (!slot) continue;
      const started = slot.pulseStartedAt;
      if (!slot.binding.enabled) {
        this.lastPulseStart[i] = started;
        continue;
      }
      if (started <= 0 || started === this.lastPulseStart[i]) continue;
      this.lastPulseStart[i] = started;
      if (slot.pulse <= 0.01) continue;

      const strength = clamp(slot.pulse, 0.2, 1);
      const hue = this.eventHue(slot, strength);
      const flow = flows[i];
      const baseSpeed = (0.82 + 0.42 * strength) * clamp(flow?.speed ?? 1, 0.5, 1.5);
      if (!this.spawn(i, strength, hue, baseSpeed, 0, 0, false, limit)) continue;
      this.spawnedEvents += 1;
      this.arrivalFlash[i] = Math.max(this.arrivalFlash[i], strength * 0.65);
      /* Warnings and critical events double-fire for a more urgent silhouette. */
      if (strength >= 0.78) {
        this.spawn(i, strength * 0.78, hue, baseSpeed * 0.86, 0.11, 0, false, limit);
      }
    }

    /* 2 — advance, test synapse arrivals and cascade along configured flowTargets. */
    for (let i = 0; i < this.pool.length; i++) {
      const imp = this.pool[i];
      if (!imp.active) continue;
      if (imp.delay > 0) {
        imp.delay -= dt;
        if (imp.delay > 0) continue;
        imp.t += -imp.delay * imp.speed;
        imp.delay = 0;
      } else {
        imp.t += dt * imp.speed;
      }

      if (imp.t < 1) {
        const wave = imp.strength * Math.sin(Math.PI * clamp(imp.t, 0, 1));
        if (wave > this.flowEnergy[imp.origin]) this.flowEnergy[imp.origin] = wave;
        continue;
      }

      imp.active = false;
      this.activeCount = Math.max(0, this.activeCount - 1);
      const target = this.flowTargets[imp.origin] ?? -1;
      if (target >= 0 && target < this.slotCount) {
        const targetSlot = slots[target];
        this.arrivalFlash[target] = Math.max(this.arrivalFlash[target], imp.strength);
        if (!imp.ambient) this.eventPropagations += 1;
        // Music waves relay through one synapse without becoming event cascades.
        const audioRelay = imp.audio && imp.depth < 1 && imp.strength >= 0.34;
        if (
          (!imp.ambient || audioRelay) &&
          imp.depth < MAX_CASCADE_DEPTH &&
          targetSlot &&
          targetSlot.binding.enabled &&
          !targetSlot.muted
        ) {
          const nextStrength = imp.strength * (imp.audio ? 0.6 : 0.86);
          const nextSpeed = imp.audio
            ? (0.66 + 0.28 * nextStrength) * clamp(flows[target]?.speed ?? 1, 0.5, 1.5)
            : (0.82 + 0.42 * nextStrength) * clamp(flows[target]?.speed ?? 1, 0.5, 1.5);
          this.spawn(
            target,
            nextStrength,
            imp.hue,
            nextSpeed,
            imp.audio ? 0.035 : 0.025,
            imp.depth + 1,
            imp.audio,
            limit,
            imp.audio,
          );
        }
      } else {
        this.coreHits += 1;
        if (imp.audio) {
          this.audioCoreHits += 1;
          this.audioCore = Math.max(this.audioCore, clamp(imp.strength * 0.88 + 0.07, 0, 0.92));
        } else {
          const surge = clamp(imp.strength * 0.95 + 0.08, 0, 0.98);
          if (surge > this.coreSurge || (surge === this.coreSurge && !imp.ambient)) {
            this.coreSurge = surge;
            this.coreHue = imp.hue;
          }
          if (!imp.ambient) this.eventCoreHits += 1;
        }
      }
    }

    /* 3 — spontaneous background firing keeps the network alive without events. */
    if (allowSpontaneous && motionLevel !== 'static') {
      this.ambientTimer -= dt;
      if (this.ambientTimer <= 0) {
        // While music is present the sensory pool owns the network's tempo;
        // spontaneous firing becomes sparse so the rhythm belongs to the sound.
        const audioSlowdown = 1 + 1.6 * clamp(this.audioPresence, 0, 1);
        this.ambientTimer = ambientInterval(tier, motionLevel, filamentDensity, this.ambientSeq) * audioSlowdown;
        this.ambientSeq += 1;
        if (this.activeCount < Math.floor(limit * 0.72)) this.spawnAmbient(slots, flows, limit);
      }
    }
  }

  /** Current proximity of a travelling impulse to a node at normalised t on one flow. */
  excitationAt(origin: number, t: number): number {
    let best = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const imp = this.pool[i];
      if (!imp.active || imp.delay > 0 || imp.origin !== origin) continue;
      const d = (imp.t - t) / 0.09;
      const v = Math.exp(-d * d) * imp.strength * (imp.ambient ? 0.72 : 1);
      if (v > best) best = v;
    }
    return best;
  }

  diagnostics(): NeuralDiagnostics {
    let active = 0;
    let queued = 0;
    let activeAudio = 0;
    let audioPeak = 0;
    for (const imp of this.pool) {
      if (!imp.active) continue;
      active += 1;
      if (imp.delay > 0) queued += 1;
      if (imp.audio) activeAudio += 1;
    }
    for (let i = 0; i < this.audioReaction.length; i++) {
      if (this.audioReaction[i] > audioPeak) audioPeak = this.audioReaction[i];
    }
    return {
      activeImpulses: active,
      queuedImpulses: queued,
      spawnedEvents: this.spawnedEvents,
      spawnedAmbient: this.spawnedAmbient,
      spawnedAi: this.spawnedAi,
      eventPropagations: this.eventPropagations,
      eventCoreHits: this.eventCoreHits,
      coreHits: this.coreHits,
      coreSurge: this.coreSurge,
      spawnedAudio: this.spawnedAudio,
      activeAudio,
      audioCoreHits: this.audioCoreHits,
      audioActive: this.audioActive,
      audioCore: this.audioCore,
      audioBreath: this.audioBreath,
      audioPresence: this.audioPresence,
      audioPeak,
    };
  }

  limit(): number {
    return this.lastLimit || this.pool.length;
  }

  private eventHue(slot: SlotRuntime, strength: number): NeuralHue {
    if (slot.alert || strength >= 0.9) return 2;
    if (slot.colorRole === 'accent' || slot.activity > 0.58 || slot.elevate > 0.2 || strength >= 0.55) return 1;
    return 0;
  }

  private spawnAmbient(
    slots: readonly SlotRuntime[],
    flows: readonly NeuralFlow[],
    limit: number,
  ): void {
    if (this.slotCount <= 0) return;
    const seq = this.ambientSeq;
    const attempts = Math.min(8, this.slotCount);
    for (let a = 0; a < attempts; a++) {
      const index = Math.floor(hash(seq * 13.73 + a * 7.31 + 1.9) * this.slotCount) % this.slotCount;
      const slot = slots[index];
      const flow = flows[index];
      if (!slot || !flow || !slot.binding.enabled || slot.muted || slot.pulse > 0.1) continue;
      const strength = 0.22 + 0.2 * hash(seq * 3.17 + 0.8);
      const hue: NeuralHue = slot.alert || slot.colorRole === 'alert'
        ? 2
        : slot.colorRole === 'accent' || slot.activity > 0.6
          ? 1
          : hash(seq * 5.71 + 2.4) > 0.62 ? 1 : 0;
      const speed = (0.3 + 0.18 * hash(seq * 2.63 + 0.2)) * clamp(flow.speed, 0.5, 1.5);
      if (this.spawn(index, strength, hue, speed, 0, 0, true, limit)) {
        this.spawnedAmbient += 1;
        return;
      }
    }
  }

  private spawn(
    origin: number,
    strength: number,
    hue: NeuralHue,
    speed: number,
    delay: number,
    depth: number,
    ambient: boolean,
    limit: number,
    audio = false,
  ): boolean {
    if (this.activeCount >= limit) return false;
    for (let i = 0; i < this.pool.length; i++) {
      const imp = this.pool[i];
      if (imp.active) continue;
      imp.active = true;
      imp.origin = origin;
      imp.t = 0;
      imp.speed = Math.max(0.12, speed);
      imp.strength = clamp(strength, 0.12, 1);
      imp.hue = hue;
      imp.delay = delay;
      imp.depth = depth;
      imp.ambient = ambient;
      imp.audio = audio;
      imp.tail = audio
        ? 0.24 + 0.13 * imp.strength
        : ambient
          ? 0.2 + 0.1 * hash(i * 2.7 + 1.1)
          : 0.16 + 0.13 * imp.strength;
      this.activeCount += 1;
      return true;
    }
    return false;
  }
}

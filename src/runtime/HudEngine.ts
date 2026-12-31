import { createDefaultConfig, ensureSlotCapacity } from '../shared/defaults';
import { validateConfig } from '../shared/config';
import { createT, localizeSlotText, type TFunc } from '../shared/i18n';
import {
  BUCKET_BY_KEY,
  EVENT_BUCKETS,
  METRIC_BY_KEY,
  clamp,
  formatBytes,
  formatMetric,
  formatMetricCompact,
  formatRate,
  isAlertMetric,
  normalizeMetric,
} from '../shared/metrics';
import { isAppBlacklisted, maskedCopyText } from '../shared/privacy';
import type {
  AiPhase,
  AlertSeverity,
  BucketKey,
  CompanionConfig,
  HudConfig,
  HudEvent,
  Language,
  LinkStatus,
  MediaControlAction,
  MediaState,
  NetAuditResult,
  NetProbeKind,
  NetProbeOutcome,
  NetQualityResult,
  NextTraceResult,
  NextTraceStatus,
  ProcessInfo,
  RuntimeBadge,
  SlotBinding,
  TelemetrySnapshot,
  Trigger,
} from '../shared/types';
import { mapWeProperties } from '../platform/mapProperties';
import type { WallpaperHost } from '../platform/weHost';
import { HudRenderer, type HitResult } from '../renderer/HudRenderer';
import type { NeuralSceneDiagnostics } from '../renderer/neural';
import { AudioAnalyzer } from './audio';
import { AiClient, type AiStateView } from './aiClient';
import { CompanionClient, type ControlResultView } from './companionClient';
import { EventStore, countRecent, eventMatchesSlot } from './eventStore';
import { Simulator } from './simulator';
import {
  sanitizeNetAuditResult,
  sanitizeNetQualityResult,
  sanitizeNextTraceResult,
  sanitizeNextTraceStatus,
} from './netAudit';
import { createSlotRuntime, type SlotRuntime } from './slotRuntime';
import { cloneTelemetrySnapshot, TelemetrySmoother } from './telemetrySmoother';
import { TelemetryScopes, type ScopeKind } from './telemetryScopes';
import { TriggerEngine, type TriggerFire } from './triggerEngine';
import {
  displayAddress,
  formatLinkSpeed,
  formatProcessStarted,
  networkQualityScore,
  processPathDisplay,
  TRACE_SAMPLE_INTERVAL_SEC,
  TRACE_WINDOW_SECONDS,
} from './uiFormat';
import {
  emptySnapshot,
  type FeedBadge,
  type HoverState,
  type UiSlot,
  type UiState,
} from './uiState';

const STORAGE_KEY = 'cltOrbitalHud.v1.runtime';
const MAX_READ_IDS = 400;
/** 60 s trace at 4 samples/s; the scope canvas interpolates the moving head. */
const HISTORY_LEN = Math.round(TRACE_WINDOW_SECONDS / TRACE_SAMPLE_INTERVAL_SEC);
const HISTORY_INTERVAL = TRACE_SAMPLE_INTERVAL_SEC;
const HISTORY_WINDOW_SEC = TRACE_WINDOW_SECONDS;

const SEV_RANK: Record<AlertSeverity, number> = { info: 0, notice: 1, warning: 2, critical: 3 };
const isSev = (v: unknown): v is AlertSeverity => typeof v === 'string' && v in SEV_RANK;
const maxSeverity = (a: AlertSeverity, b: AlertSeverity): AlertSeverity => (SEV_RANK[b] > SEV_RANK[a] ? b : a);

function severityPulse(sev: AlertSeverity): number {
  switch (sev) {
    case 'critical': return 1;
    case 'warning': return 0.68;
    case 'notice': return 0.45;
    default: return 0.36;
  }
}

function findProcess(snapshot: TelemetrySnapshot, pid: number, name: string): ProcessInfo | undefined {
  return snapshot.processes.find((p) => p.pid === pid && p.name === name);
}

function processErrorKey(reason: string): string {
  switch (reason) {
    case 'protected': return 'proc_err_protected';
    case 'access-denied': return 'proc_err_access';
    case 'not-found': return 'proc_err_not_found';
    case 'name-mismatch': return 'proc_err_mismatch';
    case 'forbidden-origin': return 'proc_err_origin';
    case 'disabled': return 'proc_err_disabled';
    case 'busy': return 'proc_err_busy';
    default: return 'proc_err_generic';
  }
}

function netProbeErrorKey(reason: string): string {
  switch (reason) {
    case 'busy': return 'net_probe_busy';
    case 'disabled':
    case 'unavailable': return 'net_probe_need_token';
    case 'forbidden-origin': return 'proc_err_origin';
    case 'timeout': return 'net_probe_timeout';
    default: return 'net_probe_failed';
  }
}

export function isWithinQuietHours(nowMs: number, quiet: { enabled: boolean; start: string; end: string }): boolean {
  if (!quiet.enabled || quiet.start === quiet.end) return false;
  const match = (value: string) => /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  const s = match(quiet.start);
  const e = match(quiet.end);
  if (!s || !e) return false;
  const d = new Date(nowMs);
  const mins = d.getHours() * 60 + d.getMinutes();
  const start = Number(s[1]) * 60 + Number(s[2]);
  const end = Number(e[1]) * 60 + Number(e[2]);
  if (start < end) return mins >= start && mins < end;
  return mins >= start || mins < end;
}

interface PersistedRuntime {
  readIds: string[];
  mutedSlots: string[];
  stealth: boolean;
  dndManual: boolean;
}

type Listener = (ui: UiState) => void;
type DisplayListener = (snapshot: TelemetrySnapshot, offline: boolean) => void;

export interface HudDiagnostics {
  running: boolean;
  paused: boolean;
  frameTicks: number;
  draws: number;
  scopeDraws: number;
  displayUpdates: number;
  effectiveFps: number;
  fpsLimit: number;
  linkStatus: LinkStatus;
  liveMode: boolean;
  blockedCount: number;
  ringStored: number;
  ringEvicted: number;
  lastUiAt: number;
  lastDrawAt: number;
  audioActive: boolean;
  errors: number;
  canvasTypography: { code: number; label: number; value: number; scale: number; mode: 'two' | 'single' | 'compact' } | null;
  neural: NeuralSceneDiagnostics | null;
  ai: {
    connected: boolean;
    assistantAvailable: boolean;
    assistantActive: boolean;
    phase: AiPhase;
    provider: string;
    model: string;
  };
}

/**
 * Business/orchestration layer of the wallpaper.
 * Owns the single rAF loop, telemetry source arbitration, event pipeline,
 * privacy filtering, trigger evaluation, UI state snapshots and pause/resume.
 */
export class HudEngine {
  private host: WallpaperHost;
  private lang: Language;
  private t: TFunc;
  private config: HudConfig = createDefaultConfig();
  private slots: SlotRuntime[] = [];
  private snapshot: TelemetrySnapshot = emptySnapshot(0, 'zh');
  private store = new EventStore(96);
  private triggers = new TriggerEngine();
  private simulator: Simulator;
  private companion: CompanionClient;
  private aiClient: AiClient;
  private analyzer = new AudioAnalyzer();
  private renderer: HudRenderer | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private smoother: TelemetrySmoother = new TelemetrySmoother(emptySnapshot(0, 'zh'));
  private scopes = new TelemetryScopes();
  private displayListeners = new Set<DisplayListener>();

  private linkStatus: LinkStatus = 'off';
  private linkDetail = '';
  private companionServer = '';
  private companionBuckets: BucketKey[] = [];
  private companionCapabilities: string[] = [];
  private liveMode = false;
  private fallbackAt = 0;
  private studioOverride = false;
  private hasLiveSnapshot = false;
  private pendingLiveSnapshot: TelemetrySnapshot | null = null;
  private pendingCompanionEvents: HudEvent[] = [];
  private aiCapable = false;
  private aiConnected = false;
  private aiPhase: AiPhase = 'idle';
  private aiProvider = '';
  private aiModel = '';
  private aiAssistantAvailable = false;
  private aiAssistantActive = false;
  private aiUserText = '';
  private aiAssistantText = '';
  private aiError = '';

  private paused = true;
  private disposed = false;
  private rafId = 0;
  private lastRafAt = 0;
  private lastTickAt = 0;
  private lastDrawAt = 0;
  private fpsAccum = 0;
  private animOrigin = 0;
  private pausedAt = 0;
  private effectiveFps = 30;

  private readIds = new Set<string>();
  private mutedSlotIds = new Set<string>();
  private dndManual = false;
  private dndSchedule = false;
  private dndActive = false;
  private stealth = false;
  private drawerSlotId: string | null = null;
  private processPanel: { pid: number; name: string } | null = null;
  private pendingProcessKill: { requestId: string; pid: number; name: string } | null = null;
  private processRequestSeq = 0;
  private networkPanel = false;
  private pendingNetProbe: { requestId: string; probe: NetProbeKind } | null = null;
  private netProbeResults: NetProbeOutcome[] = [];
  private pendingNetTool: { requestId: string; action: 'net-audit' | 'net-quality' | 'nexttrace-status' | 'nexttrace-trace' } | null = null;
  private netAudit: NetAuditResult | null = null;
  private netQuality: NetQualityResult | null = null;
  private nextTrace: NextTraceResult | null = null;
  private nextTraceStatus: NextTraceStatus | null = null;
  private netToolError = '';
  private netToolSeq = 0;
  private netProbeSeq = 0;
  private focusSlotId: string | null = null;
  private focusUntil = 0;
  private hover: HoverState = null;
  private lastHoverMoveAt = 0;
  private blockedCount = 0;
  private unreadTotal = 0;
  private cpuHistory: number[] = [];
  private netDownHistory: number[] = [];
  private netUpHistory: number[] = [];
  private historyAccum = 0;
  private toast: { id: number; text: string; expiresAt: number } | null = null;
  private toastSeq = 0;
  private copyBuffer = '';

  private uiDirty = true;
  private drawDirty = true;
  private uiBuilt = false;
  private uiImmediate = false;
  private lastUiAt = 0;
  private lastUiSecond = -1;
  private uiThrottleMs = 250;
  private ui!: UiState;
  private listeners = new Set<Listener>();
  private offs: Array<() => void> = [];
  private ruleEventSeq = 0;
  private diag = {
    frameTicks: 0,
    draws: 0,
    scopeDraws: 0,
    displayUpdates: 0,
    errors: 0,
    lastDrawAt: 0,
    lastUiAt: 0,
  };

  constructor(host: WallpaperHost) {
    this.host = host;
    this.lang = host.language;
    this.t = createT(this.lang);
    this.paused = host.paused;
    this.loadPersistedState();
    this.animOrigin = performance.now();
    this.lastRafAt = this.animOrigin;
    this.lastTickAt = this.animOrigin;
    this.lastDrawAt = this.animOrigin;
    this.lastUiAt = this.animOrigin;
    this.simulator = new Simulator(this.lang);
    this.store = new EventStore(96);
    this.companion = new CompanionClient({
      onStatus: (status, detail) => this.onCompanionStatus(status, detail),
      onSnapshot: (snapshot) => {
        this.pendingLiveSnapshot = snapshot;
        this.uiImmediate = true;
      },
      onEvents: (events) => {
        this.pendingCompanionEvents.push(...events);
      },
      onCapabilities: (server, version, buckets, capabilities) => {
        this.companionServer = `${server}${version ? ` ${version}` : ''}`.trim();
        this.companionBuckets = buckets.slice();
        this.companionCapabilities = capabilities.slice();
        if (this.pendingProcessKill && !capabilities.includes('process-controls')) {
          this.pendingProcessKill = null;
          this.pushToast(this.t('proc_control_interrupted'));
        }
        if (this.pendingNetProbe && !capabilities.includes('net-probes')) {
          this.failPendingNetProbe('interrupted');
        }
        if (this.pendingNetTool && (
          (this.pendingNetTool.action.startsWith('nexttrace') && !capabilities.includes('nexttrace'))
          || (!this.pendingNetTool.action.startsWith('nexttrace') && !capabilities.includes('net-audit'))
        )) {
          this.failPendingNetTool('interrupted');
        }
        this.aiCapable = capabilities.includes('ai-bridge');
        this.syncAiClient();
        this.purgeSimulatedCoveredEvents();
        this.uiDirty = true;
        this.uiImmediate = true;
      },
      onControlResult: (result) => this.onControlResult(result),
    });
    this.aiClient = new AiClient({
      onConnection: (connected, detail) => this.onAiConnection(connected, detail),
      onState: (state) => this.onAiState(state),
    });
    this.triggers = new TriggerEngine();
    this.attachHost();
    const mapped = mapWeProperties(host.rawProps, this.lang);
    this.applyConfig(mapped.config, mapped.warnings, true);
    const backlog = this.simulator.start(Date.now(), true);
    // Strict live mode never ingests generated events, not even the boot backlog.
    if (this.config.companion.fallbackSimulation) {
      for (const ev of backlog) this.ingestEvent(ev, performance.now());
    }
    this.updateDnd(performance.now(), Date.now());
    this.ui = this.buildUi();
    this.uiBuilt = true;
    if (this.host.paused) {
      this.paused = true;
      this.pausedAt = performance.now();
      this.companion.setPaused(true, this.pausedAt);
      this.aiClient.setPaused(true, this.pausedAt);
    } else {
      this.paused = false;
      this.scheduleFrame();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Host wiring                                                         */
  /* ------------------------------------------------------------------ */

  private attachHost(): void {
    this.offs.push(
      this.host.on('props', (raw) => {
        if (this.studioOverride) return;
        try {
          const mapped = mapWeProperties(raw, this.lang);
          this.applyConfig(mapped.config, mapped.warnings);
        } catch (err) {
          this.diag.errors += 1;
          console.error('[CLT:HUD] property mapping failed', err);
        }
      }),
    );
    this.offs.push(
      this.host.on('general', (general) => {
        const langChanged = general.language !== this.lang;
        this.lang = general.language;
        this.t = createT(this.lang);
        this.simulator.setLanguage(this.lang);
        if (langChanged) {
          if (this.studioOverride) {
            this.refreshSlotText();
            this.uiDirty = true;
            this.drawDirty = true;
            this.uiImmediate = true;
          } else {
            const mapped = mapWeProperties(this.host.rawProps, this.lang);
            this.applyConfig(mapped.config, mapped.warnings);
          }
        }
        this.updateEffectiveFps();
        this.uiDirty = true;
        this.uiImmediate = true;
      }),
    );
    this.offs.push(
      this.host.on('pause', (paused) => {
        if (paused) this.pause();
        else this.resume();
      }),
    );
    this.offs.push(
      this.host.on('media', () => {
        this.uiDirty = true;
      }),
    );
    this.offs.push(
      this.host.on('externalConfig', (cfg) => this.applyStudioConfig(cfg)),
    );
    this.offs.push(
      this.host.on('toast', (message) => {
        this.pushToast(message);
        this.publishUi();
      }),
    );
  }

  private applyStudioConfig(input: HudConfig): void {
    const res = validateConfig(input);
    if (!res.ok) {
      console.warn('[CLT:HUD] Studio config rejected', res.errors);
      return;
    }
    this.studioOverride = true;
    this.applyConfig(res.value, []);
  }

  /* ------------------------------------------------------------------ */
  /* Runtime state persistence                                           */
  /* ------------------------------------------------------------------ */

  private loadPersistedState(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw) as Partial<PersistedRuntime>;
      if (Array.isArray(data.readIds)) {
        this.readIds = new Set(data.readIds.filter((x): x is string => typeof x === 'string').slice(-MAX_READ_IDS));
      }
      if (Array.isArray(data.mutedSlots)) {
        this.mutedSlotIds = new Set(data.mutedSlots.filter((x): x is string => typeof x === 'string').slice(0, 96));
      }
      this.stealth = data.stealth === true;
      this.dndManual = data.dndManual === true;
    } catch {
      /* localStorage may be unavailable or hold old data — defaults are safe */
    }
  }

  private persistState(): void {
    try {
      const data: PersistedRuntime = {
        readIds: Array.from(this.readIds).slice(-MAX_READ_IDS),
        mutedSlots: Array.from(this.mutedSlotIds).slice(0, 96),
        stealth: this.stealth,
        dndManual: this.dndManual,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* ignore quota / privacy mode errors */
    }
  }

  /* ------------------------------------------------------------------ */
  /* Configuration                                                       */
  /* ------------------------------------------------------------------ */

  private updateEffectiveFps(): void {
    const m = this.config.appearance.motion;
    const tierCap = m.performanceTier === 'eco' ? 30 : m.performanceTier === 'balanced' ? 60 : 240;
    const motionCap = m.level === 'static' ? 15 : 240;
    const hostLimit = Number.isFinite(this.host.fps) && this.host.fps > 0 ? this.host.fps : 30;
    this.effectiveFps = Math.max(5, Math.min(hostLimit, tierCap, motionCap));
  }

  private refreshSlotText(): void {
    for (const slot of this.slots) {
      const text = localizeSlotText(slot.binding, this.lang);
      slot.label = text.label;
      slot.short = text.short;
    }
  }

  private applyConfig(config: HudConfig, warnings: string[], initial = false): void {
    const wasFallback = this.config.companion.fallbackSimulation;
    this.config = config;
    this.uiThrottleMs = config.aggregator.uiThrottleMs;
    const ring = config.appearance.ring;
    const visibleCount = Math.max(1, Math.min(64, Math.floor(ring.slotCount)));
    const bindings = ensureSlotCapacity(config.slots, visibleCount).slice(0, visibleCount);
    this.slots = bindings.map((binding, index) => createSlotRuntime(binding, index));
    this.refreshSlotText();
    for (const slot of this.slots) {
      slot.muted = this.mutedSlotIds.has(slot.binding.id);
    }
    this.store.configure(config.aggregator.ringSizePerSlot);
    this.triggers.setTriggers(config.triggers);
    this.simulator.setLanguage(this.lang);
    if (!config.companion.fallbackSimulation) {
      // Strict live mode: discard simulated events and, while offline, replace
      // the last displayed sample with an honest "--" snapshot immediately.
      if (wasFallback || initial) this.purgeSimulatedEvents();
      if (!this.liveMode) this.acceptSnapshot(emptySnapshot(Date.now(), this.lang), 'offline', Date.now());
    }
    this.updateEffectiveFps();
    const removed = this.store.removeWhere((ev) => isAppBlacklisted(ev.app, config.privacy.blacklistApps));
    this.blockedCount += removed;
    this.updateDnd(performance.now(), Date.now());
    this.updateSlotTargets(performance.now(), Date.now());
    this.recomputeUnread();
    if (this.renderer) this.renderer.setConfig(config, this.slots, this.lang);
    const now = performance.now();
    this.companion.configure(
      { enabled: config.companion.enabled, port: config.companion.port, token: config.companion.token },
      now,
    );
    this.syncAiClient(now);
    if (warnings.length) this.pushToast(warnings[0]);
    this.uiDirty = true;
    this.drawDirty = true;
    this.uiImmediate = true;
    if (!initial) {
      this.drawDirty = true;
      this.publishUi();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Canvas attachment                                                   */
  /* ------------------------------------------------------------------ */

  attachCanvas(canvas: HTMLCanvasElement): void {
    if (this.canvasEl === canvas && this.renderer) return;
    if (this.renderer) this.renderer.dispose();
    this.canvasEl = canvas;
    this.renderer = new HudRenderer(canvas);
    this.renderer.setConfig(this.config, this.slots, this.lang);
    this.drawDirty = true;
  }

  detachCanvas(canvas: HTMLCanvasElement): void {
    if (this.canvasEl !== canvas) return;
    this.renderer?.dispose();
    this.renderer = null;
    this.canvasEl = null;
  }

  resizeStage(width: number, height: number): void {
    this.renderer?.resize(width, height);
    this.drawDirty = true;
  }

  /** Called once when local font faces finish loading: rebuild cached glyph metrics. */
  refreshFonts(): void {
    if (this.disposed) return;
    if (this.renderer) this.renderer.setConfig(this.config, this.slots, this.lang);
    this.drawDirty = true;
  }

  /* ------------------------------------------------------------------ */
  /* Loop / pause / resume                                               */
  /* ------------------------------------------------------------------ */

  private scheduleFrame(): void {
    if (this.disposed || this.paused || this.rafId) return;
    this.rafId = requestAnimationFrame(this.loop);
  }

  private loop = (nowMs: number): void => {
    if (this.paused || this.disposed) {
      this.rafId = 0;
      return;
    }
    this.rafId = requestAnimationFrame(this.loop);
    const rawDt = (nowMs - this.lastRafAt) / 1000;
    this.lastRafAt = nowMs;
    const dt = Math.min(Math.max(rawDt, 0), 1);
    this.fpsAccum += dt;
    const interval = 1 / this.effectiveFps;
    // 2 ms tolerance keeps 60 Hz rAF from halving to 30 FPS at a 60 FPS cap.
    if (this.fpsAccum + 0.002 < interval) return;
    this.fpsAccum = Math.max(0, this.fpsAccum - interval);
    if (this.fpsAccum > interval) this.fpsAccum = 0;
    this.tick(nowMs);
  };

  private pause(): void {
    if (this.paused || this.disposed) return;
    this.paused = true;
    this.pausedAt = performance.now();
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    // Stop the only background work that would otherwise survive a paused page:
    // the loopback WebSocket. The rAF loop (simulation, triggers, UI snapshots and
    // audio analysis) is already cancelled above and no setInterval exists.
    this.companion.setPaused(true, this.pausedAt);
    this.aiClient.setPaused(true, this.pausedAt);
    this.pendingCompanionEvents.length = 0;
    this.pendingLiveSnapshot = null;
  }

  private resume(): void {
    if (!this.paused || this.disposed) return;
    const now = performance.now();
    // Keep animation time continuous across the pause: shift the origin by the gap.
    this.animOrigin += now - this.pausedAt;
    this.paused = false;
    this.lastRafAt = now;
    this.lastTickAt = now;
    this.lastDrawAt = now;
    this.lastUiAt = now;
    this.fpsAccum = 0;
    this.companion.setPaused(false, now);
    this.aiClient.setPaused(false, now);
    this.uiDirty = true;
    this.drawDirty = true;
    this.uiImmediate = true;
    this.scheduleFrame();
  }

  /* ------------------------------------------------------------------ */
  /* Per-frame tick                                                      */
  /* ------------------------------------------------------------------ */

  private tick(nowMs: number): void {
    this.diag.frameTicks += 1;
    const nowWall = Date.now();
    const nowPerf = nowMs;
    const tickElapsed = Math.min(Math.max((nowMs - this.lastTickAt) / 1000, 0), 0.6);
    this.lastTickAt = nowMs;

    /* 1 — companion client retry timer (no setInterval) */
    this.companion.tick(nowPerf);
    this.aiClient.tick(nowPerf);

    /* 2 — pending live snapshot / events from the WebSocket callback */
    if (this.pendingLiveSnapshot) {
      const snap = this.pendingLiveSnapshot;
      this.pendingLiveSnapshot = null;
      const wasLive = this.liveMode;
      this.liveMode = true;
      this.hasLiveSnapshot = true;
      this.linkStatus = this.companion.getStatus();
      this.linkDetail = this.linkDetail || this.companion.getServerLabel();
      this.acceptSnapshot(snap, 'live', nowWall);
      if (!wasLive) this.purgeSimulatedCoveredEvents();
      this.fallbackAt = 0;
    }
    if (this.pendingCompanionEvents.length) {
      const queued = this.pendingCompanionEvents.splice(0, this.pendingCompanionEvents.length);
      for (const ev of queued) this.ingestEvent(ev, nowPerf);
    }

    /* 3 — fallback arbitration. A live snapshot keeps fallbackAt at 0. Losing the
       socket (or reconnecting without a fresh snapshot) arms a short grace deadline;
       when it expires the simulator takes over, unless strict live mode is on — then
       the HUD drops to an honest offline snapshot and every channel shows "--". */
    if ((this.liveMode || this.hasLiveSnapshot) && this.fallbackAt > 0 && nowPerf >= this.fallbackAt) {
      this.liveMode = false;
      this.hasLiveSnapshot = false;
      this.fallbackAt = 0;
      if (!this.config.companion.fallbackSimulation) {
        this.acceptSnapshot(emptySnapshot(nowWall, this.lang), 'offline', nowWall);
      }
      this.uiDirty = true;
      this.drawDirty = true;
      this.uiImmediate = true;
    }

    /* 4 — simulator drives event signals and telemetry only when fallback is
       enabled. Strict live mode never advances it, so no generated value is
       produced, retained or displayed. */
    if (this.config.companion.fallbackSimulation) {
      const simStep = this.simulator.advance(nowWall, tickElapsed, this.lang);
      if (simStep.snapshotDue && !this.liveMode) {
        this.acceptSnapshot(simStep.snapshot, 'sim', nowWall);
      }
      for (let i = 0; i < simStep.events.length; i++) {
        const ev = simStep.events[i];
        if (this.liveMode && this.companionBuckets.includes(ev.bucket)) continue;
        this.ingestEvent(ev, nowPerf);
      }
    } else if (!this.liveMode && this.snapshot.source !== 'offline') {
      // Defensive: strict mode must never keep live or simulated values offline.
      this.acceptSnapshot(emptySnapshot(nowWall, this.lang), 'offline', nowWall);
    }

    /* 5 — metric triggers (debounced by the trigger engine) */
    const fires = this.triggers.evaluateMetrics(this.snapshot, nowPerf, this.lang);
    if (fires.length) this.applyMetricFires(fires, nowPerf, nowWall);

    /* 6 — time-dependent visual state */
    this.updateDynamicState(nowPerf, nowWall);

    /* 7 — audio analysis for this drawn frame */
    this.analyzer.update(
      this.host.audio,
      this.host.audioStamp,
      nowPerf,
      tickElapsed,
      this.config.appearance.motion.audioReactivity,
    );

    /* 8 — continuous display layer: glide values, sample traces, notify leaf bindings.
       Structural React snapshots stay throttled; numeric DOM and canvas labels update
       at this draw cadence. Static motion snaps instead of tweening. */
    const motion = this.config.appearance.motion.level;
    const ambient = motion !== 'static';
    this.smoother.advance(tickElapsed, ambient);
    this.updateDisplaySlots();
    this.sampleHistory(tickElapsed);
    this.publishDisplay();

    /* 9 — throttled UI snapshot + clock second */
    const second = Math.floor(nowWall / 1000);
    const clockChanged = second !== this.lastUiSecond;
    const uiDue = this.uiImmediate || (this.uiDirty && nowPerf - this.lastUiAt >= this.uiThrottleMs);
    if (uiDue || clockChanged) {
      this.publishUi();
    }

    /* 10 — draw (always in full/calm; only on data/alert changes in static mode) */
    let anyPulse = false;
    if (!ambient) {
      for (let i = 0; i < this.slots.length; i++) {
        const s = this.slots[i];
        if (s.pulse > 0.01 || s.alert) {
          anyPulse = true;
          break;
        }
      }
    }
    const renderRequested = ambient || this.drawDirty || anyPulse;
    const animTime = ambient ? (nowPerf - this.animOrigin) / 1000 : 0;
    const elapsed = Math.min(Math.max((nowPerf - this.lastDrawAt) / 1000, 0), 0.25);
    if (this.renderer && renderRequested) {
      const drawInput = {
        nowMs: nowPerf,
        elapsed,
        animTime,
        audioBands: this.analyzer.bands,
        audioEnergy: this.analyzer.energy,
        audioBass: this.analyzer.bass,
        audioMid: this.analyzer.mid,
        audioHigh: this.analyzer.high,
        audioActive: this.analyzer.active,
        ambient,
        tier: this.config.appearance.motion.performanceTier,
        aiPhase: this.aiConnected ? this.aiPhase : 'idle',
      };
      try {
        this.renderer.draw(drawInput);
      } catch (err) {
        this.diag.errors += 1;
        console.error('[CLT:HUD] draw error', err);
      }
      this.lastDrawAt = nowPerf;
      this.diag.draws += 1;
      this.diag.lastDrawAt = nowPerf;
    }
    if (renderRequested && this.scopes.hasBindings()) {
      try {
        const display = this.smoother.display;
        const traceSamples = Math.max(this.cpuHistory.length, this.netDownHistory.length, this.netUpHistory.length);
        const traceWindow = Math.min(
          HISTORY_WINDOW_SEC,
          Math.max(HISTORY_INTERVAL, (Math.max(1, traceSamples) - 1) * HISTORY_INTERVAL + this.historyAccum),
        );
        this.scopes.draw({
          colors: this.config.appearance.colors,
          cpuHistory: this.cpuHistory,
          netDownHistory: this.netDownHistory,
          netUpHistory: this.netUpHistory,
          currentCpu: display.metrics.cpuLoad,
          currentNetDown: display.metrics.netDownBps,
          currentNetUp: display.metrics.netUpBps,
          headAge: this.historyAccum,
          sampleInterval: HISTORY_INTERVAL,
          windowSec: traceWindow,
          elapsed,
          ambient,
        });
        this.diag.scopeDraws += 1;
      } catch (err) {
        this.diag.errors += 1;
        console.error('[CLT:HUD] scope draw error', err);
      }
    }
    if (renderRequested) this.drawDirty = false;
  }

  /* ------------------------------------------------------------------ */
  /* Telemetry ----------------------------------------------------------- */
  /* ------------------------------------------------------------------ */

  private acceptSnapshot(snapshot: TelemetrySnapshot, kind: 'live' | 'sim' | 'offline', nowWall: number): void {
    this.snapshot = snapshot;
    this.smoother.setTarget(snapshot);
    if (kind === 'offline') {
      this.clearHistory();
      this.scopes.resetScale();
    } else if (this.cpuHistory.length === 0) {
      this.seedHistory();
    }
    this.updateSlotTargets(performance.now(), nowWall);
    this.uiDirty = true;
    this.drawDirty = true;
  }

  private clearHistory(): void {
    this.cpuHistory.length = 0;
    this.netDownHistory.length = 0;
    this.netUpHistory.length = 0;
    this.historyAccum = 0;
  }

  private seedHistory(): void {
    const display = this.smoother.display;
    this.cpuHistory.push(display.metrics.cpuLoad);
    this.netDownHistory.push(display.metrics.netDownBps);
    this.netUpHistory.push(display.metrics.netUpBps);
    this.historyAccum = 0;
  }

  /** Append displayed values at a fixed cadence, independent of snapshot arrival. */
  private sampleHistory(elapsed: number): void {
    if (this.cpuHistory.length === 0) return;
    this.historyAccum += Math.max(0, elapsed);
    if (this.historyAccum < HISTORY_INTERVAL) return;
    const steps = Math.floor(this.historyAccum / HISTORY_INTERVAL);
    this.historyAccum -= steps * HISTORY_INTERVAL;
    const display = this.smoother.display;
    for (let step = 0; step < steps; step++) {
      this.cpuHistory.push(display.metrics.cpuLoad);
      this.netDownHistory.push(display.metrics.netDownBps);
      this.netUpHistory.push(display.metrics.netUpBps);
      if (this.cpuHistory.length > HISTORY_LEN) this.cpuHistory.shift();
      if (this.netDownHistory.length > HISTORY_LEN) this.netDownHistory.shift();
      if (this.netUpHistory.length > HISTORY_LEN) this.netUpHistory.shift();
    }
  }

  /** Update visible strings and activity targets from the smoothed display copy. */
  private updateDisplaySlots(): void {
    const display = this.smoother.display;
    const t = createT(this.lang);
    // Strict offline snapshots (and simulated snapshots, which never contain
    // core/rank data) must render an explicit "--" instead of the zeroed placeholders.
    if (display.source === 'offline') {
      for (const slot of this.slots) {
        if (!slot.binding.enabled) continue;
        slot.value = '--';
        slot.compactValue = '--';
        slot.targetActivity = 0;
        slot.eventRate = 0;
        slot.baseAlert = false;
      }
      return;
    }
    const ranked = this.slots.some((s) => s.source.type === 'cpuRank') ? this.rankedLiveProcesses() : [];
    for (const slot of this.slots) {
      const b = slot.binding;
      if (!b.enabled) continue;
      if (slot.source.type === 'metric') {
        const key = slot.source.metric;
        slot.value = formatMetric(key, display, this.lang);
        slot.compactValue = formatMetricCompact(key, display);
        slot.targetActivity = normalizeMetric(key, display);
        slot.baseAlert = isAlertMetric(key, display);
      } else if (slot.source.type === 'process') {
        const wanted = slot.source.processName.toLowerCase().replace(/\.exe$/i, '');
        const proc = display.processes.find((p) => p.name.toLowerCase().replace(/\.exe$/i, '') === wanted);
        slot.value = proc ? `${proc.cpu.toFixed(1)}%` : t('process_off');
        slot.compactValue = proc ? `${Math.round(proc.cpu)}%` : 'OFF';
        slot.targetActivity = proc ? clamp(proc.cpu / 45, 0, 1) : 0;
        slot.baseAlert = Boolean(proc && proc.cpu >= 85);
      } else if (slot.source.type === 'core') {
        const live = display.source === 'live';
        const v = live ? display.metrics.cpuCoreLoads[slot.source.coreIndex - 1] : undefined;
        const ok = typeof v === 'number' && Number.isFinite(v);
        slot.value = ok ? `${v.toFixed(1)}%` : '--';
        slot.compactValue = ok ? `${Math.round(v)}%` : '--';
        slot.targetActivity = ok ? clamp(v / 100, 0, 1) : 0;
        slot.baseAlert = Boolean(ok && v >= 90);
      } else if (slot.source.type === 'cpuRank') {
        const proc = ranked[slot.source.processRank - 1];
        slot.value = proc ? `${proc.cpu.toFixed(1)}%` : '--';
        slot.compactValue = proc ? `${Math.round(proc.cpu)}%` : '--';
        slot.targetActivity = proc ? clamp(proc.cpu / 45, 0, 1) : 0;
        slot.baseAlert = Boolean(proc && proc.cpu >= 85);
      }
    }
  }

  /** Live CPU ranking; simulated and offline snapshots never produce a rank. */
  private rankedLiveProcesses(): ProcessInfo[] {
    if (this.snapshot.source !== 'live') return [];
    return this.snapshot.processes.slice().sort((a, b) => b.cpu - a.cpu);
  }

  private updateSlotTargets(nowPerf: number, nowWall: number): void {
    const snapshot = this.snapshot;
    const t = createT(this.lang);
    const windowMs = this.config.aggregator.windowSec * 1000;
    const allEvents = this.store.all();
    const ranked = this.slots.some((s) => s.source.type === 'cpuRank') ? this.rankedLiveProcesses() : [];
    for (const slot of this.slots) {
      const b = slot.binding;
      if (!b.enabled) {
        slot.value = '--';
        slot.compactValue = '--';
        slot.targetActivity = 0;
        slot.eventRate = 0;
        slot.baseAlert = false;
        continue;
      }
      if (snapshot.source === 'offline') {
        slot.value = '--';
        slot.compactValue = '--';
        slot.targetActivity = 0;
        slot.eventRate = 0;
        slot.baseAlert = false;
      } else if (slot.source.type === 'metric') {
        const key = slot.source.metric;
        slot.value = formatMetric(key, snapshot, this.lang);
        slot.compactValue = formatMetricCompact(key, snapshot);
        slot.targetActivity = normalizeMetric(key, snapshot);
        slot.baseAlert = isAlertMetric(key, snapshot);
        slot.eventRate = 0;
      } else if (slot.source.type === 'process') {
        const wanted = slot.source.processName.toLowerCase().replace(/\.exe$/i, '');
        const proc = snapshot.processes.find((p) => p.name.toLowerCase().replace(/\.exe$/i, '') === wanted);
        const cpu = proc ? proc.cpu : 0;
        slot.value = proc ? `${cpu.toFixed(1)}%` : t('process_off');
        slot.compactValue = proc ? `${Math.round(cpu)}%` : 'OFF';
        slot.targetActivity = proc ? clamp(cpu / 45, 0, 1) : 0;
        slot.baseAlert = Boolean(proc && cpu >= 85);
        slot.eventRate = 0;
      } else if (slot.source.type === 'core') {
        const live = snapshot.source === 'live';
        const v = live ? snapshot.metrics.cpuCoreLoads[slot.source.coreIndex - 1] : undefined;
        const ok = typeof v === 'number' && Number.isFinite(v);
        slot.value = ok ? `${v.toFixed(1)}%` : '--';
        slot.compactValue = ok ? `${Math.round(v)}%` : '--';
        slot.targetActivity = ok ? clamp(v / 100, 0, 1) : 0;
        slot.baseAlert = Boolean(ok && v >= 90);
        slot.eventRate = 0;
      } else if (slot.source.type === 'cpuRank') {
        const proc = ranked[slot.source.processRank - 1];
        slot.value = proc ? `${proc.cpu.toFixed(1)}%` : '--';
        slot.compactValue = proc ? `${Math.round(proc.cpu)}%` : '--';
        slot.targetActivity = proc ? clamp(proc.cpu / 45, 0, 1) : 0;
        slot.baseAlert = Boolean(proc && proc.cpu >= 85);
        slot.eventRate = 0;
      } else {
        const bucket = slot.source.bucket;
        if (bucket === 'reserve') {
          slot.value = t('slot_standby');
          slot.compactValue = '--';
          slot.targetActivity = 0.06;
          slot.baseAlert = false;
          slot.eventRate = 0;
          continue;
        }
        let count = 0;
        for (let i = 0; i < allEvents.length; i++) {
          const ev = allEvents[i];
          if (nowWall - ev.ts > windowMs) continue;
          if (eventMatchesSlot(ev, b)) count += 1;
        }
        slot.eventRate = count / this.config.aggregator.windowSec;
        slot.value = t('slot_event_count', { count, seconds: this.config.aggregator.windowSec });
        slot.compactValue = String(count);
        slot.targetActivity = clamp(0.16 + slot.eventRate * 0.38 + Math.min(slot.unread, 8) * 0.045 + slot.pulse * 0.16, 0, 1);
        slot.baseAlert = false;
      }
    }
  }

  private recomputeUnread(): void {
    let total = 0;
    const events = this.store.all();
    for (const slot of this.slots) {
      if (!slot.binding.enabled) {
        slot.unread = 0;
        continue;
      }
      let count = 0;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!this.readIds.has(ev.id) && eventMatchesSlot(ev, slot.binding)) count += 1;
      }
      slot.unread = count;
      total += count;
    }
    this.unreadTotal = total;
  }

  /**
   * When a companion starts covering an event bucket, discard older simulated
   * events from that bucket so the live feed never mixes fake notifications
   * with real ones. Companion and rule events are kept.
   */
  private purgeSimulatedCoveredEvents(): number {
    if (!this.companionBuckets.length) return 0;
    const removed = this.store.removeWhere((ev) => ev.origin === 'sim' && this.companionBuckets.includes(ev.bucket));
    if (removed > 0) {
      this.recomputeUnread();
      this.updateSlotTargets(performance.now(), Date.now());
      this.drawDirty = true;
    }
    return removed;
  }

  /** Strict mode never keeps generated events, regardless of bucket coverage. */
  private purgeSimulatedEvents(): number {
    const removed = this.store.removeWhere((ev) => ev.origin === 'sim');
    if (removed > 0) {
      this.recomputeUnread();
      this.updateSlotTargets(performance.now(), Date.now());
      this.drawDirty = true;
    }
    return removed;
  }

  /* ------------------------------------------------------------------ */
  /* Events + triggers                                                    */
  /* ------------------------------------------------------------------ */

  private ingestEvent(ev: HudEvent, nowPerf: number): void {
    if (this.disposed || !ev || ev.bucket === 'reserve') return;
    if (isAppBlacklisted(ev.app, this.config.privacy.blacklistApps)) {
      this.blockedCount += 1;
      this.uiDirty = true;
      return;
    }
    if (this.store.find(ev.id)) return;
    const nowWall = Date.now();
    const dnd = this.isDndActive(nowWall);

    /* event-triggered rules can elevate severity / pin before the event enters the store */
    const fires = this.triggers.evaluateEvent(ev, nowPerf);
    const effectiveFires: TriggerFire[] = [];
    for (const fire of fires) {
      const eff = fire.effects;
      const critical = eff.alert === 'critical' || ev.severity === 'critical';
      if (!critical && dnd) continue;
      if (ev.origin === 'rule') continue; // no recursion: rule alerts never trigger rules
      effectiveFires.push(fire);
      if (eff.alert !== 'none') ev.severity = maxSeverity(ev.severity, eff.alert);
      if (critical) ev.severity = 'critical';
      if (eff.pinMs > 0) ev.pinnedUntil = Math.max(ev.pinnedUntil ?? 0, nowWall + eff.pinMs);
      if (fire.trigger.target !== 'auto' && ev.slotId === undefined) ev.slotId = fire.trigger.target;
    }

    this.store.add(ev);
    const isCritical = ev.severity === 'critical';
    /* default pulse for every matching sector */
    const basePulse = severityPulse(ev.severity);
    for (const slot of this.slots) {
      if (!eventMatchesSlot(ev, slot.binding)) continue;
      const muted = this.mutedSlotIds.has(slot.binding.id);
      if ((dnd && !isCritical) || (muted && !isCritical)) continue;
      slot.pulse = Math.max(slot.pulse, basePulse);
      slot.pulseStartedAt = nowPerf;
      if (isCritical) {
        slot.hotUntil = Math.max(slot.hotUntil, nowPerf + 3200);
        slot.hotBoost = Math.max(slot.hotBoost, 0.48);
        slot.alertUntil = Math.max(slot.alertUntil, nowWall + 6000);
      } else if (ev.severity === 'warning') {
        slot.hotUntil = Math.max(slot.hotUntil, nowPerf + 1800);
        slot.hotBoost = Math.max(slot.hotBoost, 0.22);
      }
    }

    /* richer rule effects */
    for (const fire of effectiveFires) {
      const eff = fire.effects;
      const critical = ev.severity === 'critical' || eff.alert === 'critical';
      const targets = this.resolveEventTargets(fire, ev);
      for (const slot of targets) {
        const muted = this.mutedSlotIds.has(slot.binding.id);
        if (muted && !critical) continue;
        slot.pulse = Math.max(slot.pulse, eff.pulse > 0 ? eff.pulse : basePulse);
        slot.pulseStartedAt = nowPerf;
        if (eff.holdMs > 0) {
          slot.hotUntil = Math.max(slot.hotUntil, nowPerf + eff.holdMs);
          slot.hotBoost = Math.max(slot.hotBoost, eff.elevate);
        }
        if (eff.alert !== 'none') {
          slot.alertUntil = Math.max(slot.alertUntil, nowWall + Math.max(3000, eff.holdMs || 0));
        }
      }
    }

    this.updateSlotTargets(nowPerf, nowWall);
    this.recomputeUnread();
    this.uiDirty = true;
    this.drawDirty = true;
  }

  private resolveEventTargets(fire: TriggerFire, ev: HudEvent): SlotRuntime[] {
    const target = fire.trigger.target;
    if (target !== 'auto') {
      const found = this.slots.find((s) => s.binding.id === target && s.binding.enabled);
      return found ? [found] : [];
    }
    return this.slots.filter((s) => eventMatchesSlot(ev, s.binding));
  }

  private resolveMetricTargets(fire: TriggerFire): SlotRuntime[] {
    const target = fire.trigger.target;
    if (target !== 'auto') {
      const found = this.slots.find((s) => s.binding.id === target && s.binding.enabled);
      if (found) return [found];
    }
    const when = fire.trigger.when;
    if (when.type !== 'metric') return [];
    return this.slots.filter((s) => s.binding.enabled && s.source.type === 'metric' && s.source.metric === when.metric);
  }

  private applyMetricFires(fires: TriggerFire[], nowPerf: number, nowWall: number): void {
    const dnd = this.isDndActive(nowWall);
    const t = createT(this.lang);
    let storedRuleEvent = false;
    for (const fire of fires) {
      const eff = fire.effects;
      const critical = eff.alert === 'critical';
      if (dnd && !critical) continue;
      const targets = this.resolveMetricTargets(fire);
      const effectiveTargets: SlotRuntime[] = [];
      for (const slot of targets) {
        const muted = this.mutedSlotIds.has(slot.binding.id);
        if (muted && !critical) continue;
        effectiveTargets.push(slot);
        slot.pulse = Math.max(slot.pulse, eff.pulse > 0 ? eff.pulse : 0.5);
        slot.pulseStartedAt = nowPerf;
        if (eff.holdMs > 0) {
          slot.hotUntil = Math.max(slot.hotUntil, nowPerf + eff.holdMs);
          slot.hotBoost = Math.max(slot.hotBoost, eff.elevate);
        }
        if (eff.alert !== 'none') {
          slot.alertUntil = Math.max(slot.alertUntil, nowWall + Math.max(3000, eff.holdMs || 0));
        }
      }
      if (eff.alert !== 'none' && effectiveTargets.length) {
        const targetSlot = effectiveTargets[0];
        const alertEvent: HudEvent = {
          id: `rule-${fire.trigger.id}-${nowWall.toString(36)}-${this.ruleEventSeq++}`,
          ts: nowWall,
          bucket: 'system',
          app: t('rule_engine'),
          title: fire.trigger.name,
          body: fire.detail ?? '',
          severity: eff.alert,
          origin: 'rule',
          slotId: targetSlot.binding.id,
          ...(eff.pinMs > 0 ? { pinnedUntil: nowWall + eff.pinMs } : {}),
        };
        // Rule alerts can be frequent: only the newest 24 are kept in the system bucket.
        this.store.add(alertEvent);
        storedRuleEvent = true;
      }
      this.uiDirty = true;
      this.drawDirty = true;
    }
    if (storedRuleEvent) {
      this.recomputeUnread();
      this.updateSlotTargets(nowPerf, nowWall);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Time-dependent state                                                */
  /* ------------------------------------------------------------------ */

  private isDndActive(nowWall: number): boolean {
    return this.dndManual || isWithinQuietHours(nowWall, this.config.quietHours);
  }

  private updateDnd(_nowPerf: number, nowWall: number): void {
    const schedule = isWithinQuietHours(nowWall, this.config.quietHours);
    const active = this.dndManual || schedule;
    if (schedule !== this.dndSchedule || active !== this.dndActive) {
      this.dndSchedule = schedule;
      this.dndActive = active;
      this.uiDirty = true;
      this.uiImmediate = true;
    }
  }

  private updateDynamicState(nowPerf: number, nowWall: number): void {
    this.updateDnd(nowPerf, nowWall);
    for (const slot of this.slots) {
      slot.targetElevate = nowPerf < slot.hotUntil ? clamp(slot.hotBoost, 0, 1) : 0;
      if (nowPerf >= slot.hotUntil && slot.hotBoost !== 0) slot.hotBoost = 0;
      const alert = slot.baseAlert || nowWall < slot.alertUntil;
      if (alert !== slot.alert) {
        slot.alert = alert;
        if (this.config.appearance.motion.level === 'static') this.drawDirty = true;
      }
      if (slot.binding.enabled && slot.source.type === 'bucket') {
        // unread counts change only through known actions; activity includes pulse energy
        const target = clamp(0.16 + slot.eventRate * 0.38 + Math.min(slot.unread, 8) * 0.045 + slot.pulse * 0.16, 0, 1);
        if (slot.source.bucket === 'reserve') slot.targetActivity = 0.06;
        else slot.targetActivity = target;
      }
    }
    if (this.toast && nowPerf >= this.toast.expiresAt) {
      this.toast = null;
      this.uiDirty = true;
      this.uiImmediate = true;
    }
    if (this.focusSlotId && nowPerf >= this.focusUntil) {
      this.focusSlotId = null;
      this.focusUntil = 0;
      this.renderer?.setFocusSlot(null);
      this.uiDirty = true;
      this.drawDirty = true;
      this.uiImmediate = true;
    }
    if (this.hover && nowPerf - this.lastHoverMoveAt > 9000) {
      this.clearHoverInternal();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Companion callbacks                                                 */
  /* ------------------------------------------------------------------ */

  private onCompanionStatus(status: LinkStatus, detail: string): void {
    const prev = this.linkStatus;
    this.linkStatus = status;
    this.linkDetail = detail;
    if (status !== 'linked') {
      // The AI Bridge is hosted by the companion process; its capability is
      // only valid for the lifetime of the current companion WebSocket session.
      this.aiCapable = false;
      this.syncAiClient();
    }
    const now = performance.now();
    if (status === 'linked') {
      this.companionServer = this.companion.getServerLabel() || this.companionServer;
      // First snapshot gets 5 s to arrive; onSnapshot resets fallbackAt to 0.
      this.fallbackAt = now + 5000;
    } else if (this.liveMode || this.hasLiveSnapshot) {
      this.fallbackAt = now + (status === 'retrying' ? 2500 : 0);
    } else {
      this.fallbackAt = 0;
    }
    if (this.pendingProcessKill && status !== 'linked') {
      this.pendingProcessKill = null;
      this.pushToast(this.t('proc_control_interrupted'));
    }
    if (this.pendingNetProbe && status !== 'linked') {
      this.failPendingNetProbe('interrupted');
    }
    if (this.pendingNetTool && status !== 'linked') {
      this.failPendingNetTool('interrupted');
    }
    if (prev !== status) {
      this.uiDirty = true;
      this.uiImmediate = true;
      this.drawDirty = true;
    }
  }

  /** Enable/disable the AI WebSocket strictly from authenticated companion hello metadata. */
  private syncAiClient(now = performance.now()): void {
    const port = this.companion.getAiPort() || this.config.companion.port + 1;
    const token = this.config.companion.token;
    const enabled = this.aiCapable
      && this.linkStatus === 'linked'
      && this.config.companion.enabled
      && this.companionCapabilities.includes('ai-bridge')
      && token.length > 0;
    this.aiClient.configure({ enabled, port, token }, now);
  }

  private onAiConnection(connected: boolean, _detail: string): void {
    if (this.aiConnected === connected) return;
    this.aiConnected = connected;
    if (!connected) {
      this.aiPhase = 'idle';
      this.aiProvider = '';
      this.aiModel = '';
      this.aiAssistantAvailable = false;
      this.aiAssistantActive = false;
      this.aiUserText = '';
      this.aiAssistantText = '';
      this.aiError = '';
    }
    this.uiDirty = true;
    this.uiImmediate = true;
    this.drawDirty = true;
  }

  private onAiState(state: AiStateView): void {
    const phaseChanged = state.phase !== this.aiPhase;
    this.aiPhase = state.phase;
    this.aiProvider = state.provider.slice(0, 64);
    this.aiModel = state.model.slice(0, 200);
    this.aiAssistantAvailable = state.assistantAvailable === true;
    this.aiAssistantActive = state.assistantActive === true;
    if (state.phase === 'idle') {
      this.aiUserText = '';
      this.aiAssistantText = '';
      this.aiError = '';
    } else {
      this.aiUserText = state.userText.slice(0, 1600);
      this.aiAssistantText = state.assistantText.slice(0, 6000);
      this.aiError = state.error.slice(0, 360);
    }
    this.uiDirty = true;
    if (phaseChanged) {
      this.uiImmediate = true;
      this.drawDirty = true;
    }
  }

  private computeBadge(): { badge: RuntimeBadge; feedBadge: FeedBadge } {
    const strict = !this.config.companion.fallbackSimulation;
    const covered = this.companionBuckets;
    const allCovered = EVENT_BUCKETS.length > 0 && EVENT_BUCKETS.every((b) => covered.includes(b));
    let feedBadge: FeedBadge;
    if (this.liveMode) {
      // Strict mode has no generated events at all, so partial bucket coverage
      // is still honestly "live" rather than "mixed".
      feedBadge = strict || allCovered ? 'live' : covered.length > 0 ? 'mixed' : 'sim';
    } else {
      feedBadge = strict ? 'offline' : 'sim';
    }
    let badge: RuntimeBadge;
    if (this.liveMode) badge = strict || allCovered ? 'live' : 'mixed';
    else badge = strict ? 'offline' : 'sim';
    return { badge, feedBadge };
  }

  /* ------------------------------------------------------------------ */
  /* UI snapshot                                                         */
  /* ------------------------------------------------------------------ */

  private buildUi(): UiState {
    const nowWall = Date.now();
    const uiSlots = this.buildUiSlots();
    const { badge, feedBadge } = this.computeBadge();
    const events = this.buildFeed(nowWall);
    const drawerEvents = this.drawerSlotId ? this.buildDrawerEvents(this.drawerSlotId) : [];
    const nextAgenda = this.findNextAgenda(nowWall);
    const media = this.sanitizeMedia(this.host.media);
    const dndSchedule = isWithinQuietHours(nowWall, this.config.quietHours);
    const dndActive = this.dndManual || dndSchedule;
    // Keep cached DND fields aligned even when called outside tick (UI actions).
    this.dndSchedule = dndSchedule;
    this.dndActive = dndActive;
    this.lastUiAt = performance.now();
    this.lastUiSecond = Math.floor(nowWall / 1000);
    this.uiDirty = false;
    this.uiImmediate = false;
    this.diag.lastUiAt = this.lastUiAt;
    return {
      ready: true,
      lang: this.lang,
      config: this.config,
      snapshot: this.snapshot,
      displaySnapshot: cloneTelemetrySnapshot(this.smoother.display),
      badge,
      feedBadge,
      linkStatus: this.linkStatus,
      linkDetail: this.linkDetail,
      companionServer: this.companionServer,
      companionBuckets: this.companionBuckets.slice(),
      mediaControlsAvailable: this.liveMode && this.linkStatus === 'linked' && this.companionCapabilities.includes('controls'),
      processControlsAvailable: this.canControlProcesses(),
      processControlPending: Boolean(this.pendingProcessKill),
      processPanel: this.processPanel ? { ...this.processPanel } : null,
      networkPanel: this.networkPanel,
      networkProbesAvailable: this.canProbeNetwork(),
      networkProbePending: this.pendingNetProbe ? this.pendingNetProbe.probe : null,
      networkProbeResults: this.netProbeResults.map((item) => ({
        ...item,
        metrics: { ...item.metrics, ...(item.metrics.addresses ? { addresses: [...item.metrics.addresses] } : {}) },
      })),
      networkAuditAvailable: this.liveMode && this.linkStatus === 'linked' && this.companionCapabilities.includes('net-audit'),
      nextTraceAvailable: this.liveMode && this.linkStatus === 'linked' && this.companionCapabilities.includes('nexttrace'),
      networkAudit: this.netAudit,
      networkAuditPending: this.pendingNetTool?.action === 'net-audit',
      networkQuality: this.netQuality,
      networkQualityPending: this.pendingNetTool?.action === 'net-quality',
      nextTrace: this.nextTrace,
      nextTracePending: this.pendingNetTool?.action === 'nexttrace-trace',
      nextTraceStatus: this.nextTraceStatus,
      nextTraceStatusPending: this.pendingNetTool?.action === 'nexttrace-status',
      networkToolError: this.netToolError,
      effectiveFps: this.effectiveFps,
      fpsLimit: this.host.fps,
      now: nowWall,
      events,
      drawerSlotId: this.drawerSlotId,
      drawerEvents,
      slots: uiSlots,
      hover: this.hover,
      readIds: new Set(this.readIds),
      mutedSlotIds: new Set(this.mutedSlotIds),
      focusedSlotId: this.focusSlotId,
      unreadTotal: this.unreadTotal,
      blockedCount: this.blockedCount,
      ringStored: this.store.stats().total,
      ringEvicted: this.store.stats().evicted,
      dndManual: this.dndManual,
      dndSchedule,
      dndActive,
      stealth: this.stealth,
      cpuHistory: this.cpuHistory.slice(),
      netDownHistory: this.netDownHistory.slice(),
      netUpHistory: this.netUpHistory.slice(),
      nextAgenda,
      toast: this.toast ? { id: this.toast.id, text: this.toast.text } : null,
      media,
      audioActive: this.analyzer.active,
      audioEnergy: this.analyzer.energy,
      offlineFallback: !this.liveMode && !this.config.companion.fallbackSimulation,
      ai: this.aiConnected
        ? {
            connected: true,
      assistantAvailable: this.aiAssistantAvailable,
      assistantActive: this.aiAssistantActive,
            phase: this.aiPhase,
            provider: this.aiProvider,
            model: this.aiModel,
            userText: this.aiUserText,
            assistantText: this.aiAssistantText,
            error: this.aiError,
          }
        : {
            connected: false,
      assistantAvailable: false,
      assistantActive: false,
            phase: 'idle',
            provider: '',
            model: '',
            userText: '',
            assistantText: '',
            error: '',
          },
    };
  }

  private sanitizeMedia(media: MediaState): MediaState {
    const copy: MediaState = { ...media };
    if (!copy.cover || !copy.cover.startsWith('data:image/')) copy.cover = '';
    if (copy.duration < 0) copy.duration = 0;
    if (copy.position < 0) copy.position = 0;
    for (const key of ['title', 'artist', 'album'] as const) {
      if (typeof copy[key] !== 'string') copy[key] = '';
    }
    return copy;
  }

  private buildUiSlots(): UiSlot[] {
    const t = createT(this.lang);
    const labelById = new Map<string, string>();
    for (const slot of this.slots) labelById.set(slot.binding.id, slot.label);
    return this.slots.map((slot) => {
      const b = slot.binding;
      let sourceKey = '';
      let sourceLabel = '';
      let sourceHint = '';
      if (slot.source.type === 'metric') {
        sourceKey = slot.source.metric;
        const def = METRIC_BY_KEY[slot.source.metric];
        sourceLabel = def ? def.label[this.lang] : slot.source.metric;
        sourceHint = def ? def.hint[this.lang] : '';
      } else if (slot.source.type === 'bucket') {
        sourceKey = slot.source.bucket;
        const def = BUCKET_BY_KEY[slot.source.bucket];
        sourceLabel = def ? def.label[this.lang] : slot.source.bucket;
        sourceHint = t('source_hint_bucket');
      } else if (slot.source.type === 'process') {
        sourceKey = slot.source.processName;
        sourceLabel = slot.source.processName;
        sourceHint = t('source_hint_process', { name: slot.source.processName });
      } else if (slot.source.type === 'core') {
        const code = String(slot.source.coreIndex).padStart(2, '0');
        sourceKey = `core-${code}`;
        sourceLabel = `CORE ${code}`;
        sourceHint = t('cpu_load');
      } else {
        const code = String(slot.source.processRank).padStart(2, '0');
        const proc = this.snapshot.source === 'live' ? this.rankedLiveProcesses()[slot.source.processRank - 1] : undefined;
        sourceKey = `rank-${code}`;
        sourceLabel = `#${code} · ${proc ? proc.name : '--'}`;
        sourceHint = t('top_processes');
      }
      const flowLabel = b.flowTarget === 'core' ? t('core_flow') : labelById.get(b.flowTarget) ?? b.flowTarget;
      return {
        id: b.id,
        index: slot.index,
        code: String(slot.index + 1).padStart(2, '0'),
        label: slot.label,
        short: slot.short,
        enabled: b.enabled,
        sourceType: b.sourceType,
        sourceKey,
        sourceLabel,
        sourceHint,
        group: b.group,
        keywords: b.keywords.slice(),
        regex: b.regex,
        flowTarget: b.flowTarget,
        flowLabel,
        colorOverride: b.colorOverride,
        value: slot.value,
        compactValue: slot.compactValue,
        activity: slot.activity,
        eventRate: slot.eventRate,
        unread: slot.unread,
        muted: slot.muted,
        alert: slot.alert,
        pulse: slot.pulse,
        elevate: slot.elevate,
      };
    });
  }

  private buildFeed(nowWall: number): HudEvent[] {
    const all = this.store.all();
    const pinned: HudEvent[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < all.length && pinned.length < 3; i++) {
      const ev = all[i];
      if (ev.pinnedUntil && ev.pinnedUntil > nowWall && !seen.has(ev.id)) {
        pinned.push(ev);
        seen.add(ev.id);
      }
    }
    const out: HudEvent[] = pinned.slice();
    for (let i = 0; i < all.length && out.length < 32; i++) {
      const ev = all[i];
      if (seen.has(ev.id)) continue;
      out.push(ev);
      seen.add(ev.id);
    }
    return out;
  }

  private buildDrawerEvents(slotId: string): HudEvent[] {
    const slot = this.slots.find((s) => s.binding.id === slotId);
    if (!slot) return [];
    const out: HudEvent[] = [];
    const all = this.store.all();
    for (let i = 0; i < all.length && out.length < 48; i++) {
      if (eventMatchesSlot(all[i], slot.binding)) out.push(all[i]);
    }
    return out;
  }

  private findNextAgenda(nowWall: number): HudEvent | null {
    let best: HudEvent | null = null;
    for (const ev of this.store.all()) {
      if (ev.dueAt && ev.dueAt > nowWall && (best === null || ev.dueAt < (best.dueAt ?? Infinity))) best = ev;
    }
    return best;
  }

  private publishUi(): void {
    if (!this.uiBuilt || this.disposed) {
      this.uiDirty = true;
      return;
    }
    this.ui = this.buildUi();
    for (const listener of this.listeners) {
      try {
        listener(this.ui);
      } catch (err) {
        this.diag.errors += 1;
        console.error('[CLT:HUD] UI listener error', err);
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getUi(): UiState {
    return this.ui;
  }

  /** Live trigger fire counts. Used by the opt-in FIBER FIELD signal trace; read-only. */
  triggerStats(): Record<string, { count: number; lastFired: number; armed: boolean }> {
    return this.triggers.stats();
  }

  /** Subscribe to frame-cadence numeric display updates without re-rendering React. */
  subscribeDisplay(listener: DisplayListener): () => void {
    this.displayListeners.add(listener);
    return () => this.displayListeners.delete(listener);
  }

  private publishDisplay(): void {
    const snapshot = this.smoother.display;
    const offline = this.computeBadge().badge === 'offline';
    for (const listener of this.displayListeners) {
      try {
        listener(snapshot, offline);
      } catch (err) {
        this.diag.errors += 1;
        console.error('[CLT:HUD] display listener error', err);
      }
    }
    this.diag.displayUpdates += 1;
  }

  /** Current smoothed telemetry for imperative bindings and scope charts. */
  getDisplaySnapshot(): TelemetrySnapshot {
    return this.smoother.display;
  }

  /** Latest smoothed reading for a ring slot (used by hover/drawer detail views). */
  getLiveSlotValue(slotId: string): string {
    return this.slots.find((slot) => slot.binding.id === slotId)?.value ?? '--';
  }

  getLiveSlotActivity(slotId: string): number {
    const slot = this.slots.find((s) => s.binding.id === slotId);
    if (!slot) return 0;
    return clamp(slot.activity + slot.elevate * 0.2, 0, 1);
  }

  isDisplayOffline(): boolean {
    return this.computeBadge().badge === 'offline';
  }

  /** Latest media state (with positionAt) for the continuous media progress line. */
  getDisplayMedia(): MediaState {
    return this.sanitizeMedia(this.host.media);
  }

  attachScope(canvas: HTMLCanvasElement, kind: ScopeKind): () => void {
    const detach = this.scopes.attach(canvas, kind);
    this.drawDirty = true;
    return detach;
  }

  resizeScope(canvas: HTMLCanvasElement, width: number, height: number): void {
    if (this.scopes.resize(canvas, width, height)) this.drawDirty = true;
  }

  diagnostics(): HudDiagnostics {
    const stats = this.store.stats();
    return {
      running: this.rafId !== 0 && !this.paused,
      paused: this.paused,
      frameTicks: this.diag.frameTicks,
      draws: this.diag.draws,
      scopeDraws: this.diag.scopeDraws,
      displayUpdates: this.diag.displayUpdates,
      effectiveFps: this.effectiveFps,
      fpsLimit: this.host.fps,
      linkStatus: this.linkStatus,
      liveMode: this.liveMode,
      blockedCount: this.blockedCount,
      ringStored: stats.total,
      ringEvicted: stats.evicted,
      lastUiAt: this.lastUiAt,
      lastDrawAt: this.lastDrawAt,
      audioActive: this.analyzer.active,
      errors: this.diag.errors,
      canvasTypography: this.renderer?.typography() ?? null,
      neural: this.renderer?.neuralDiagnostics() ?? null,
      ai: {
        connected: this.aiConnected,
        assistantAvailable: this.aiAssistantAvailable,
        assistantActive: this.aiAssistantActive,
        phase: this.aiConnected ? this.aiPhase : 'idle',
        provider: this.aiProvider,
        model: this.aiModel,
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /* UI actions (no keyboard, right click or wheel required)             */
  /* ------------------------------------------------------------------ */

  private pushToast(text: string): void {
    this.toastSeq += 1;
    this.toast = { id: this.toastSeq, text, expiresAt: performance.now() + 3400 };
    this.uiDirty = true;
    this.uiImmediate = true;
  }

  private showToastAndPublish(text: string): void {
    this.pushToast(text);
    this.publishUi();
  }

  private clearHoverInternal(): void {
    this.hover = null;
    this.renderer?.setHoverSlot(null);
    this.renderer?.setCoreHover(false);
    this.uiDirty = true;
    this.drawDirty = true;
  }

  updateHoverFromPointer(localX: number, localY: number, clientX: number, clientY: number): void {
    if (this.paused || this.disposed || !this.renderer) return;
    if (this.drawerSlotId) return;
    this.lastHoverMoveAt = performance.now();
    // Move the DOM tooltip cheaply with CSS variables (no Preact render per mouse move).
    const root = document.documentElement.style;
    const tx = Math.max(12, Math.min(window.innerWidth - 330, clientX + 22));
    const ty = Math.max(12, Math.min(window.innerHeight - 180, clientY + 22));
    root.setProperty('--clt-tip-x', `${tx}px`);
    root.setProperty('--clt-tip-y', `${ty}px`);
    const hit = this.renderer.hitTest(localX, localY);
    const next: HoverState = hit?.kind === 'core'
      ? { kind: 'core' }
      : hit?.kind === 'slot'
        ? { kind: 'slot', slotId: hit.slotId }
        : null;
    const same = (next === null && this.hover === null)
      || (next?.kind === 'core' && this.hover?.kind === 'core')
      || (next?.kind === 'slot' && this.hover?.kind === 'slot' && next.slotId === this.hover.slotId);
    if (same) return;
    this.hover = next;
    this.renderer.setHoverSlot(next?.kind === 'slot' ? next.slotId : null);
    this.renderer.setCoreHover(next?.kind === 'core');
    this.uiDirty = true;
    this.drawDirty = true;
    this.publishUi();
  }

  clearHover(): void {
    if (!this.hover) return;
    this.lastHoverMoveAt = performance.now();
    this.clearHoverInternal();
    this.publishUi();
  }

  handleStageClick(localX: number, localY: number): void {
    if (this.paused || this.disposed || !this.renderer) return;
    const hit: HitResult | null = this.renderer.hitTest(localX, localY);
    if (this.drawerSlotId) {
      if (!hit || hit.kind === 'core') {
        this.closeDrawer();
        if (hit?.kind === 'core') this.toggleStealth();
        return;
      }
      this.openDrawer(hit.slotId);
      return;
    }
    if (!hit) return;
    if (hit.kind === 'core') {
      this.toggleStealth();
    } else {
      this.openDrawer(hit.slotId);
    }
  }

  openDrawer(slotId: string): void {
    const exists = this.slots.some((s) => s.binding.id === slotId && s.binding.enabled);
    if (!exists) return;
    this.drawerSlotId = slotId;
    this.processPanel = null;
    this.networkPanel = false;
    this.clearHoverInternal();
    this.uiDirty = true;
    this.publishUi();
  }

  closeDrawer(): void {
    if (!this.drawerSlotId) return;
    this.drawerSlotId = null;
    this.uiDirty = true;
    this.publishUi();
  }

  openProcess(pid: number, name: string): void {
    const exists = Boolean(findProcess(this.snapshot, pid, name) ?? findProcess(this.smoother.display, pid, name));
    if (!exists) return;
    this.processPanel = { pid, name };
    this.drawerSlotId = null;
    this.networkPanel = false;
    this.clearHoverInternal();
    this.uiDirty = true;
    this.publishUi();
  }

  closeProcess(): void {
    if (!this.processPanel) return;
    this.processPanel = null;
    this.uiDirty = true;
    this.publishUi();
  }

  openNetwork(): void {
    this.networkPanel = true;
    this.drawerSlotId = null;
    this.processPanel = null;
    this.clearHoverInternal();
    this.uiDirty = true;
    this.publishUi();
  }

  closeNetwork(): void {
    if (!this.networkPanel) return;
    this.networkPanel = false;
    this.uiDirty = true;
    this.publishUi();
  }

  private canProbeNetwork(): boolean {
    return this.liveMode
      && this.linkStatus === 'linked'
      && this.companionCapabilities.includes('net-probes');
  }

  requestNetProbe(probe: NetProbeKind): boolean {
    if (this.paused || this.disposed) return false;
    if (this.pendingNetProbe || this.pendingNetTool) {
      this.showToastAndPublish(this.t('net_probe_busy'));
      return false;
    }
    if (!this.canProbeNetwork()) {
      this.showToastAndPublish(this.t('net_probe_need_token'));
      return false;
    }
    this.netProbeSeq += 1;
    const requestId = `net-${Date.now().toString(36)}-${this.netProbeSeq}`;
    const accepted = this.companion.sendNetProbe(probe, requestId);
    if (!accepted) {
      this.showToastAndPublish(this.t('net_probe_need_token'));
      return false;
    }
    this.pendingNetProbe = { requestId, probe };
    this.uiDirty = true;
    this.uiImmediate = true;
    this.publishUi();
    return true;
  }

  private canUseNetAudit(): boolean {
    return this.liveMode && this.linkStatus === 'linked' && this.companionCapabilities.includes('net-audit');
  }

  private canUseNextTrace(): boolean {
    return this.liveMode && this.linkStatus === 'linked' && this.companionCapabilities.includes('nexttrace');
  }

  private startNetTool(action: 'net-audit' | 'net-quality' | 'nexttrace-status' | 'nexttrace-trace', send: (requestId: string) => boolean): boolean {
    if (this.paused || this.disposed) return false;
    if (this.pendingNetProbe || this.pendingNetTool) {
      this.showToastAndPublish(this.t('net_probe_busy'));
      return false;
    }
    const needsNextTrace = action === 'nexttrace-status' || action === 'nexttrace-trace';
    if (needsNextTrace ? !this.canUseNextTrace() : !this.canUseNetAudit()) {
      this.showToastAndPublish(this.t('net_probe_need_token'));
      return false;
    }
    this.netToolSeq += 1;
    const requestId = `${action.replace('nexttrace', 'nt')}-${Date.now().toString(36)}-${this.netToolSeq}`;
    if (!send(requestId)) {
      this.showToastAndPublish(this.t('net_probe_need_token'));
      return false;
    }
    this.pendingNetTool = { requestId, action };
    this.netToolError = '';
    this.uiDirty = true;
    this.uiImmediate = true;
    this.publishUi();
    return true;
  }

  requestNetAudit(): boolean {
    return this.startNetTool('net-audit', (id) => this.companion.sendNetAudit(id));
  }

  requestNetQuality(target?: string): boolean {
    const clean = typeof target === 'string' ? target.trim().slice(0, 253) : '';
    return this.startNetTool('net-quality', (id) => this.companion.sendNetQuality(clean || undefined, id));
  }

  requestNextTraceStatus(): boolean {
    return this.startNetTool('nexttrace-status', (id) => this.companion.sendNextTraceStatus(id));
  }

  requestNextTrace(target: string, geo: boolean): boolean {
    const clean = typeof target === 'string' ? target.trim().slice(0, 253) : '';
    if (!clean) {
      this.showToastAndPublish(this.t('net_route_bad_target'));
      return false;
    }
    return this.startNetTool('nexttrace-trace', (id) => this.companion.sendNextTraceTrace(clean, geo, id));
  }

  private failPendingNetTool(reason: string): void {
    if (!this.pendingNetTool) return;
    this.pendingNetTool = null;
    this.netToolError = reason;
    this.uiDirty = true;
    this.uiImmediate = true;
    this.pushToast(this.t('net_probe_interrupted'));
  }

  private failPendingNetProbe(reason: string): void {
    const pending = this.pendingNetProbe;
    if (!pending) return;
    this.pendingNetProbe = null;
    this.netProbeResults = [{
      id: pending.requestId,
      probe: pending.probe,
      target: '',
      ok: false,
      reason,
      metrics: {},
      ts: Date.now(),
    }, ...this.netProbeResults].slice(0, 4);
    this.uiDirty = true;
    this.uiImmediate = true;
    this.pushToast(this.t('net_probe_interrupted'));
  }

  private canControlProcesses(): boolean {
    return this.liveMode
      && this.linkStatus === 'linked'
      && this.companionCapabilities.includes('process-controls');
  }

  requestProcessKill(pid: number, name: string): boolean {
    if (this.paused || this.disposed) return false;
    if (this.pendingProcessKill) {
      this.showToastAndPublish(this.t('proc_control_pending'));
      return false;
    }
    if (!this.canControlProcesses()) {
      this.showToastAndPublish(this.t('proc_control_unavailable'));
      return false;
    }
    if (!findProcess(this.snapshot, pid, name)) {
      this.showToastAndPublish(this.t('proc_err_not_found'));
      return false;
    }
    this.processRequestSeq += 1;
    const requestId = `proc-${Date.now().toString(36)}-${this.processRequestSeq}`;
    const accepted = this.companion.sendProcessKill(pid, name, requestId);
    if (!accepted) {
      this.showToastAndPublish(this.t('proc_control_unavailable'));
      return false;
    }
    this.pendingProcessKill = { requestId, pid, name };
    this.uiDirty = true;
    this.uiImmediate = true;
    this.publishUi();
    return true;
  }

  private onControlResult(result: ControlResultView): void {
    if (result.action === 'net-audit' || result.action === 'net-quality' || result.action === 'nexttrace-status' || result.action === 'nexttrace-trace') {
      const pending = this.pendingNetTool;
      if (!pending || result.requestId !== pending.requestId || result.action !== pending.action) return;
      this.pendingNetTool = null;
      if (result.action === 'net-audit') {
        const audit = result.ok ? sanitizeNetAuditResult(result.payload) : null;
        if (audit) {
          this.netAudit = audit;
          this.netToolError = '';
        } else {
          this.netToolError = result.reason || 'audit-failed';
        }
      } else if (result.action === 'net-quality') {
        const quality = result.ok ? sanitizeNetQualityResult(result.payload) : null;
        if (quality) {
          this.netQuality = quality;
          this.netToolError = '';
        } else {
          this.netToolError = result.reason || 'quality-failed';
        }
      } else if (result.action === 'nexttrace-status') {
        const status = result.ok ? sanitizeNextTraceStatus(result.payload) : null;
        if (status) {
          this.nextTraceStatus = status;
          this.netToolError = '';
        } else {
          this.netToolError = result.reason || 'nexttrace-failed';
        }
      } else {
        const trace = result.ok ? sanitizeNextTraceResult(result.payload) : null;
        if (trace) {
          this.nextTrace = trace;
          this.netToolError = '';
        } else {
          this.netToolError = result.reason || 'nexttrace-failed';
        }
      }
      this.uiDirty = true;
      this.uiImmediate = true;
      this.publishUi();
      return;
    }
    if (result.action === 'net-probe') {
      const pending = this.pendingNetProbe;
      if (!pending || result.requestId !== pending.requestId) return;
      this.pendingNetProbe = null;
      this.netProbeResults = [{
        id: pending.requestId,
        probe: pending.probe,
        target: result.target,
        ok: result.ok,
        reason: result.reason,
        metrics: result.result ?? {},
        ts: Date.now(),
      }, ...this.netProbeResults].slice(0, 4);
      this.uiDirty = true;
      this.uiImmediate = true;
      this.publishUi();
      return;
    }
    if (result.action !== 'kill-process') return;
    const pending = this.pendingProcessKill;
    if (!pending || result.requestId !== pending.requestId || result.pid !== pending.pid) return;
    this.pendingProcessKill = null;
    if (result.ok) {
      if (this.processPanel && this.processPanel.pid === pending.pid && this.processPanel.name === pending.name) {
        this.processPanel = null;
      }
      this.showToastAndPublish(this.t('proc_control_ok', { name: pending.name }));
    } else {
      this.showToastAndPublish(this.t(processErrorKey(result.reason)));
    }
  }

  /** Copy a masked, local-only snapshot of the selected process. */
  async copyProcess(pid: number, name: string, field: 'pid' | 'path' | 'info'): Promise<void> {
    const proc = findProcess(this.snapshot, pid, name) ?? findProcess(this.smoother.display, pid, name);
    if (!proc) {
      this.showToastAndPublish(this.t('proc_err_not_found'));
      return;
    }
    let text = '';
    if (field === 'pid') {
      text = String(proc.pid);
    } else {
      const pathDisplay = processPathDisplay(proc.path ?? '', this.config.privacy);
      if (field === 'path') {
        text = pathDisplay.text === '--' ? '' : pathDisplay.text;
      } else {
        const lines = [
          proc.name,
          `PID: ${proc.pid}`,
          `${this.t('proc_cpu')}: ${proc.cpu.toFixed(1)}%`,
          `${this.t('proc_memory')}: ${proc.memMb.toFixed(1)} MB (${proc.memPct.toFixed(2)}%)`,
        ];
        if (pathDisplay.text !== '--') lines.push(`${this.t('proc_path')}: ${pathDisplay.text}`);
        const started = proc.startedAt !== null && proc.startedAt !== undefined ? formatProcessStarted(proc.startedAt) : '--';
        if (started !== '--') lines.push(`${this.t('proc_started')}: ${started}`);
        lines.push('CLT // ORBITAL');
        text = lines.join('\n');
      }
    }
    if (!text) {
      this.showToastAndPublish(this.t('proc_path_none'));
      return;
    }
    const ok = await this.writeClipboard(text);
    if (!ok) this.copyBuffer = text;
    this.showToastAndPublish(this.t(ok ? 'toast_process_copied' : 'toast_copy_failed'));
  }

  /** Copy a masked, local-only network snapshot for bug reports or sharing. */
  async copyNetworkSummary(): Promise<void> {
    const snap = this.snapshot;
    const net = snap.network;
    const m = snap.metrics;
    const privacy = this.config.privacy;
    const offline = !this.liveMode && !this.config.companion.fallbackSimulation;
    const latency = m.netLatencyMs !== null ? `${Math.round(m.netLatencyMs)} ms` : '--';
    const jitter = m.netJitterMs !== null ? `${Math.round(m.netJitterMs)} ms` : '--';
    const loss = net.lossPct !== null && net.lossPct !== undefined ? `${net.lossPct.toFixed(1)}%` : '--';
    const dns = (net.dns ?? []).map((ip) => displayAddress(ip, privacy)).join(', ') || '--';
    const lines = [
      'CLT // ORBITAL — NETWORK',
      `${this.t('net_iface')}: ${net.iface || '--'}`,
      `RX: ${formatRate(m.netDownBps)} · TX: ${formatRate(m.netUpBps)}`,
      `${this.t('net_latency')}: ${latency} · ${this.t('net_jitter')}: ${jitter} · ${this.t('net_loss')}: ${loss}`,
      `${this.t('net_link_rate')}: ${formatLinkSpeed(net.linkSpeedMbps)} · ${net.linkStatus || '--'}`,
      `${this.t('net_ipv4')}: ${displayAddress(net.ipv4 ?? '', privacy)}`,
      `${this.t('net_gateway')}: ${displayAddress(net.gateway ?? '', privacy)}`,
      `${this.t('net_dns')}: ${dns}`,
      `${this.t('net_session')}: RX ${formatBytes(net.rxBytes ?? 0)} · TX ${formatBytes(net.txBytes ?? 0)}`,
      `TCP ${net.tcpConnections ?? 0} (${net.tcpEstablished ?? 0} / ${net.tcpListen ?? 0} / ${net.tcpTimeWait ?? 0}) · UDP ${net.udpEndpoints ?? 0}`,
      `${this.t('net_quality')}: ${networkQualityScore(snap, offline)} / 100`,
      'CLT // ORBITAL',
    ];
    const text = lines.join('\n');
    const ok = await this.writeClipboard(text);
    if (!ok) this.copyBuffer = text;
    this.showToastAndPublish(this.t(ok ? 'net_summary_copied' : 'toast_copy_failed'));
  }

  sendMediaControl(action: MediaControlAction): boolean {
    if (this.paused || this.disposed) return false;
    const ok = this.companion.sendControl(action);
    if (!ok) this.showToastAndPublish(this.t('media_controls_unavailable'));
    return ok;
  }

  toggleDnd(): void {
    this.dndManual = !this.dndManual;
    this.persistState();
    this.updateDnd(performance.now(), Date.now());
    this.uiDirty = true;
    this.showToastAndPublish(this.t(this.dndActive ? 'toast_dnd_on' : 'toast_dnd_off'));
  }

  /** Click-to-talk for the optional desktop assistant, using the AI WebSocket. */
  toggleAssistantVoice(): void {
    if (!this.aiConnected || !this.aiAssistantAvailable) {
      this.showToastAndPublish(this.t('ai_error_default'));
      return;
    }
    if (!this.aiClient.sendAssistantToggle()) {
      this.showToastAndPublish(this.t('ai_error_default'));
    }
  }

  toggleStealth(): void {
    this.stealth = !this.stealth;
    this.persistState();
    this.uiDirty = true;
    this.showToastAndPublish(this.t(this.stealth ? 'toast_stealth_on' : 'toast_stealth_off'));
  }

  markEventRead(id: string): void {
    if (this.readIds.has(id)) return;
    this.readIds.add(id);
    while (this.readIds.size > MAX_READ_IDS) {
      const first = this.readIds.values().next().value as string | undefined;
      if (first === undefined) break;
      this.readIds.delete(first);
    }
    this.persistState();
    this.recomputeUnread();
    this.updateSlotTargets(performance.now(), Date.now());
    this.uiDirty = true;
    this.publishUi();
  }

  markSlotRead(slotId: string): void {
    const slot = this.slots.find((s) => s.binding.id === slotId);
    if (!slot) return;
    let changed = false;
    for (const ev of this.store.all()) {
      if (!this.readIds.has(ev.id) && eventMatchesSlot(ev, slot.binding)) {
        this.readIds.add(ev.id);
        changed = true;
      }
    }
    while (this.readIds.size > MAX_READ_IDS) {
      const first = this.readIds.values().next().value as string | undefined;
      if (first === undefined) break;
      this.readIds.delete(first);
    }
    if (changed) {
      this.persistState();
      this.recomputeUnread();
      this.updateSlotTargets(performance.now(), Date.now());
      this.uiDirty = true;
      this.showToastAndPublish(this.t('toast_read_all'));
    } else {
      this.publishUi();
    }
  }

  toggleMuteSlot(slotId: string): void {
    const slot = this.slots.find((s) => s.binding.id === slotId);
    if (!slot) return;
    const wasMuted = this.mutedSlotIds.has(slotId);
    if (wasMuted) this.mutedSlotIds.delete(slotId);
    else this.mutedSlotIds.add(slotId);
    for (const s of this.slots) s.muted = this.mutedSlotIds.has(s.binding.id);
    this.persistState();
    this.uiDirty = true;
    this.showToastAndPublish(this.t(wasMuted ? 'toast_unmuted' : 'toast_muted', { name: slot.label }));
  }

  locateEvent(id: string): void {
    const ev = this.store.find(id);
    if (!ev) return;
    let target: SlotRuntime | undefined;
    if (ev.slotId) target = this.slots.find((s) => s.binding.id === ev.slotId && s.binding.enabled);
    if (!target) target = this.slots.find((s) => eventMatchesSlot(ev, s.binding));
    if (!target) {
      this.showToastAndPublish(this.t('toast_core_flow'));
      return;
    }
    this.focusSlotId = target.binding.id;
    this.focusUntil = performance.now() + 3400;
    this.renderer?.setFocusSlot(target.binding.id);
    this.drawerSlotId = null;
    this.drawDirty = true;
    this.uiDirty = true;
    this.showToastAndPublish(this.t('toast_located'));
  }

  async copyEvent(id: string): Promise<void> {
    const ev = this.store.find(id);
    if (!ev) return;
    const text = maskedCopyText(ev, this.config.privacy, this.stealth, this.lang);
    const ok = await this.writeClipboard(text);
    if (!ok) this.copyBuffer = text;
    this.showToastAndPublish(this.t(ok ? 'toast_copied' : 'toast_copy_failed'));
  }

  /** Copy the non-sensitive live reading shown in the drawer header. */
  async copySlotReading(slotId: string): Promise<void> {
    const slot = this.slots.find((s) => s.binding.id === slotId);
    if (!slot) return;
    const text = `${slot.label} ${slot.value} — CLT // ORBITAL`;
    const ok = await this.writeClipboard(text);
    this.showToastAndPublish(this.t(ok ? 'toast_copied_reading' : 'toast_copy_failed'));
  }

  private async writeClipboard(text: string): Promise<boolean> {
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch {
        ok = false;
      }
    }
    return ok;
  }

  /* ------------------------------------------------------------------ */
  /* Diagnostics / lifecycle                                             */
  /* ------------------------------------------------------------------ */

  getCopyBuffer(): string {
    return this.copyBuffer;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.companion.destroy();
    this.aiClient.destroy();
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.listeners.clear();
    this.renderer?.dispose();
    this.renderer = null;
    this.canvasEl = null;
  }
}

export type { CompanionConfig, SlotBinding, Trigger };

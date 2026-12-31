import type {
  AiHudState,
  BucketKey,
  HudConfig,
  HudEvent,
  Language,
  LinkStatus,
  MediaState,
  NetProbeKind,
  NetProbeOutcome,
  NetAuditResult,
  NetQualityResult,
  NextTraceResult,
  NextTraceStatus,
  RuntimeBadge,
  TelemetrySnapshot,
  SlotSourceType,
} from '../shared/types';
import { createT } from '../shared/i18n';

export interface UiSlot {
  id: string;
  index: number;
  code: string;
  label: string;
  short: string;
  enabled: boolean;
  sourceType: SlotSourceType;
  sourceKey: string;
  sourceLabel: string;
  sourceHint: string;
  group: string;
  keywords: string[];
  regex: string;
  flowTarget: string;
  flowLabel: string;
  colorOverride: string;
  value: string;
  compactValue: string;
  activity: number;
  eventRate: number;
  unread: number;
  muted: boolean;
  alert: boolean;
  pulse: number;
  elevate: number;
}

export type HoverState = { kind: 'slot'; slotId: string } | { kind: 'core' } | null;
export type FeedBadge = 'live' | 'mixed' | 'sim' | 'offline';

export interface UiState {
  ready: boolean;
  lang: Language;
  config: HudConfig;
  /** Raw latest telemetry: used for truth, triggers, alerts and diagnostics. */
  snapshot: TelemetrySnapshot;
  /** Smoothed display copy: updated continuously for numbers, curves and ring labels. */
  displaySnapshot: TelemetrySnapshot;
  badge: RuntimeBadge;
  feedBadge: FeedBadge;
  linkStatus: LinkStatus;
  linkDetail: string;
  companionServer: string;
  companionBuckets: BucketKey[];
  mediaControlsAvailable: boolean;
  processControlsAvailable: boolean;
  processControlPending: boolean;
  processPanel: { pid: number; name: string } | null;
  networkPanel: boolean;
  networkProbesAvailable: boolean;
  networkProbePending: NetProbeKind | null;
  networkProbeResults: NetProbeOutcome[];
  networkAuditAvailable: boolean;
  nextTraceAvailable: boolean;
  networkAudit: NetAuditResult | null;
  networkAuditPending: boolean;
  networkQuality: NetQualityResult | null;
  networkQualityPending: boolean;
  nextTrace: NextTraceResult | null;
  nextTracePending: boolean;
  nextTraceStatus: NextTraceStatus | null;
  nextTraceStatusPending: boolean;
  networkToolError: string;
  effectiveFps: number;
  fpsLimit: number;
  now: number;
  events: HudEvent[];
  drawerSlotId: string | null;
  drawerEvents: HudEvent[];
  slots: UiSlot[];
  hover: HoverState;
  readIds: Set<string>;
  mutedSlotIds: Set<string>;
  focusedSlotId: string | null;
  unreadTotal: number;
  blockedCount: number;
  ringStored: number;
  ringEvicted: number;
  dndManual: boolean;
  dndSchedule: boolean;
  dndActive: boolean;
  stealth: boolean;
  cpuHistory: number[];
  netDownHistory: number[];
  netUpHistory: number[];
  nextAgenda: HudEvent | null;
  toast: { id: number; text: string } | null;
  media: MediaState;
  audioActive: boolean;
  audioEnergy: number;
  offlineFallback: boolean;
  /** Read-only visual state received from the optional local AI Bridge. */
  ai: AiHudState;
}

export function emptySnapshot(now: number, lang: Language): TelemetrySnapshot {
  const t = createT(lang);
  return {
    ts: now,
    source: 'offline',
    host: {
      hostname: t('host_waiting'),
      os: t('host_companion_offline'),
      arch: '--',
      uptimeSec: 0,
      cpuModel: '--',
      cores: 0,
      threads: 0,
      totalMemBytes: 0,
      gpuModel: '--',
      gpuMemBytes: null,
      diskLabel: '--',
      account: '',
      ip: '',
    },
    metrics: {
      cpuLoad: 0,
      cpuCoreLoads: [],
      cpuTemp: null,
      cpuFreqGhz: null,
      gpuLoad: null,
      gpuTemp: null,
      gpuVramUsedPct: null,
      memUsedPct: 0,
      memUsedBytes: 0,
      memTotalBytes: 0,
      diskUsedPct: null,
      diskUsedBytes: null,
      diskTotalBytes: null,
      diskReadBps: 0,
      diskWriteBps: 0,
      netDownBps: 0,
      netUpBps: 0,
      netLatencyMs: null,
      netJitterMs: null,
      batteryPct: null,
      processCount: 0,
      portCount: null,
    },
    processes: [],
    network: {
      iface: '--', mode: 'unknown', detail: '--', ports: [],
      adapter: '', ipv4: '', prefixLength: null, gateway: '', dns: [],
      linkSpeedMbps: null, linkStatus: '',
      rxBytes: 0, txBytes: 0, rxPackets: 0, txPackets: 0, rxPps: 0, txPps: 0,
      rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0,
      utilPct: null, lossPct: null, latencyMinMs: null, latencyAvgMs: null, latencyMaxMs: null, latencyTarget: '',
      tcpConnections: 0, tcpEstablished: 0, tcpListen: 0, tcpTimeWait: 0, tcpOther: 0, udpEndpoints: 0,
    },
    activeWindow: null,
  };
}

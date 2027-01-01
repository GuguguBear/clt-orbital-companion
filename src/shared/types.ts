/**
 * Shared, framework-free types for the CLT // ORBITAL HUD.
 * Used by the wallpaper runtime, the Preset Studio and the companion protocol.
 */

/**
 * The twelve most-used Steam languages, which are also the set recommended by
 * Wallpaper Engine's translation guide. `zh` is Simplified Chinese and
 * `zh-tw` is Traditional Chinese; unsupported WE locale codes fall back to
 * English at runtime.
 */
export type Language = 'en' | 'zh' | 'ru' | 'es' | 'pt' | 'de' | 'ja' | 'fr' | 'pl' | 'ko' | 'tr' | 'zh-tw';
export type AiPhase = 'idle' | 'listening' | 'thinking' | 'answering' | 'speaking' | 'done' | 'error';
export interface AiHudState {
  connected: boolean;
  /** True when the optional Windows desktop voice helper is ready. */
  assistantAvailable: boolean;
  /** True only while the desktop voice assistant is listening, thinking, answering or speaking. */
  assistantActive: boolean;
  phase: AiPhase;
  provider: string;
  model: string;
  userText: string;
  assistantText: string;
  error: string;
}
export type MetricKey =
  | 'cpu.load'
  | 'cpu.temp'
  | 'gpu.load'
  | 'gpu.temp'
  | 'gpu.mem'
  | 'mem.usedPct'
  | 'disk.usedPct'
  | 'disk.read'
  | 'disk.write'
  | 'net.down'
  | 'net.up'
  | 'net.latency'
  | 'net.jitter'
  | 'battery.level'
  | 'proc.count'
  | 'ports.count'
  | 'system.uptime';

export type BucketKey =
  | 'notification'
  | 'im'
  | 'mail'
  | 'calendar'
  | 'clipboard'
  | 'task'
  | 'download'
  | 'build'
  | 'security'
  | 'media'
  | 'system'
  | 'reserve';

export type SlotSourceType = 'metric' | 'bucket' | 'process' | 'core' | 'cpuRank';
export type ColorRole = 'auto' | 'primary' | 'accent' | 'alert';

export interface SlotBinding {
  id: string;
  label: string;
  short: string;
  enabled: boolean;
  sourceType: SlotSourceType;
  metric?: MetricKey;
  bucket?: BucketKey;
  processName?: string;
  /** 1-based logical CPU index for sourceType === 'core'. */
  coreIndex?: number;
  /** 1-based live CPU% rank for sourceType === 'cpuRank'. */
  processRank?: number;
  group: string;
  keywords: string[];
  regex: string;
  /** 'core' (primary convergent filament) or the id of another slot. */
  flowTarget: string;
  colorOverride: ColorRole;
}

export type ThemeId = 'silver' | 'frost' | 'gold' | 'ember' | 'violet' | 'oxide' | 'harbour' | 'drift' | 'custom';
/** Surface treatment: the original silver ring or the SHIPBOARD terminal skin. */
export type SkinId = 'orbital' | 'shipboard';
/** Structural UI architecture — deliberately independent from the colour palette. */
export type ArchitectureId =
  | 'orbital'
  | 'command'
  | 'bento'
  | 'sidecar'
  | 'cinema'
  | 'cockpit'
  | 'zenith'
  | 'twinrack'
  | 'spine'
  | 'monolith'
  | 'fiber';
export type FontDisplay = 'Rajdhani' | 'Orbitron';
export type FontMono = 'JetBrains Mono' | 'Share Tech Mono';
export type PerformanceTier = 'quality' | 'balanced' | 'eco';
export type MotionLevel = 'full' | 'calm' | 'static';

export interface Palette {
  primary: string;
  accent: string;
  alert: string;
}

export interface AppearanceConfig {
  skin: SkinId;
  theme: ThemeId;
  architecture: ArchitectureId;
  colors: Palette;
  fonts: {
    display: FontDisplay;
    mono: FontMono;
    scale: number;
  };
  ring: {
    scale: number;
    offsetX: number;
    offsetY: number;
    rotationSpeed: number;
    rotationDirection: 'cw' | 'ccw';
    slotCount: number;
    matrixDensity: number;
    filamentDensity: number;
    showLabels: boolean;
  };
  material: {
    scanlines: number;
    grain: number;
    vignette: number;
    /** Frosted-glass intensity: lower = more transparent panels, higher = more opaque + blur. */
    frost: number;
  };
  motion: {
    level: MotionLevel;
    performanceTier: PerformanceTier;
    audioReactivity: number;
  };
  modules: {
    leftRail: boolean;
    rightRail: boolean;
    processes: boolean;
    network: boolean;
    events: boolean;
    media: boolean;
    clock: boolean;
    footer: boolean;
  };
}

export type MaskMode = 'full' | 'partial' | 'masked';

export interface PrivacyConfig {
  maskNotifications: MaskMode;
  maskClipboard: boolean;
  maskAccount: boolean;
  blurSensitive: boolean;
  blacklistApps: string[];
  redactKeywords: string[];
}

export type MetricOp = 'gt' | 'gte' | 'lt' | 'lte';
export type EventOp = 'contains' | 'equals' | 'regex';
export type AlertSeverity = 'info' | 'notice' | 'warning' | 'critical';

export interface MetricCondition {
  type: 'metric';
  metric: MetricKey;
  op: MetricOp;
  value: number;
  forMs: number;
}

export interface EventCondition {
  type: 'event';
  field: 'text' | 'app' | 'title' | 'body' | 'bucket';
  op: EventOp;
  value: string;
  bucket?: BucketKey;
}

export interface TriggerEffects {
  pulse: number;
  elevate: number;
  holdMs: number;
  pinMs: number;
  alert: 'none' | 'info' | 'notice' | 'warning' | 'critical';
}

export interface Trigger {
  id: string;
  name: string;
  enabled: boolean;
  when: MetricCondition | EventCondition;
  target: 'auto' | string;
  then: TriggerEffects;
  cooldownMs: number;
}

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export interface AggregatorConfig {
  windowSec: number;
  uiThrottleMs: number;
  ringSizePerSlot: number;
  criticalFloor: boolean;
}

export interface CompanionConfig {
  enabled: boolean;
  port: number;
  token: string;
  fallbackSimulation: boolean;
}

export interface HudConfig {
  $schema?: string;
  version: 1;
  meta: {
    name: string;
    description: string;
    updatedAt: string;
  };
  appearance: AppearanceConfig;
  slots: SlotBinding[];
  privacy: PrivacyConfig;
  triggers: Trigger[];
  quietHours: QuietHours;
  aggregator: AggregatorConfig;
  companion: CompanionConfig;
}

/* ------------------------------------------------------------------ */
/* Telemetry                                                           */
/* ------------------------------------------------------------------ */

export interface HostInfo {
  hostname: string;
  os: string;
  arch: string;
  uptimeSec: number;
  cpuModel: string;
  cores: number;
  threads: number;
  totalMemBytes: number;
  gpuModel: string;
  gpuMemBytes: number | null;
  diskLabel: string;
  account: string;
  ip: string;
}

export interface Metrics {
  cpuLoad: number;
  /** Per-logical-processor load, in host order (at most 64 entries). */
  cpuCoreLoads: number[];
  cpuTemp: number | null;
  cpuFreqGhz: number | null;
  gpuLoad: number | null;
  gpuTemp: number | null;
  gpuVramUsedPct: number | null;
  memUsedPct: number;
  memUsedBytes: number;
  memTotalBytes: number;
  diskUsedPct: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  diskReadBps: number;
  diskWriteBps: number;
  netDownBps: number;
  netUpBps: number;
  netLatencyMs: number | null;
  netJitterMs: number | null;
  batteryPct: number | null;
  processCount: number;
  portCount: number | null;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cpu: number;
  memPct: number;
  memMb: number;
  /** Executable path when the local companion can read it (never required). */
  path?: string;
  /** Start time as Unix milliseconds when the local companion can read it. */
  startedAt?: number | null;
}

export interface PortInfo {
  port: number;
  proto: string;
  count: number;
}

export interface NetworkInfo {
  iface: string;
  mode: 'direct' | 'proxy' | 'vpn' | 'offline' | 'unknown';
  detail: string;
  ports: PortInfo[];
  /** Full adapter description / local link facts (all optional for older companions). */
  adapter?: string;
  ipv4?: string;
  prefixLength?: number | null;
  gateway?: string;
  dns?: string[];
  linkSpeedMbps?: number | null;
  linkStatus?: string;
  rxBytes?: number;
  txBytes?: number;
  rxPackets?: number;
  txPackets?: number;
  rxPps?: number;
  txPps?: number;
  rxErrors?: number;
  txErrors?: number;
  rxDropped?: number;
  txDropped?: number;
  utilPct?: number | null;
  lossPct?: number | null;
  latencyMinMs?: number | null;
  latencyAvgMs?: number | null;
  latencyMaxMs?: number | null;
  latencyTarget?: string;
  tcpConnections?: number;
  tcpEstablished?: number;
  tcpListen?: number;
  tcpTimeWait?: number;
  tcpOther?: number;
  udpEndpoints?: number;
}

export interface ActiveWindowInfo {
  app: string;
  title: string;
}

export type TelemetrySource = 'live' | 'sim' | 'offline';

export interface TelemetrySnapshot {
  ts: number;
  source: TelemetrySource;
  host: HostInfo;
  metrics: Metrics;
  processes: ProcessInfo[];
  network: NetworkInfo;
  activeWindow: ActiveWindowInfo | null;
}

export type EventOrigin = 'sim' | 'companion' | 'rule';

export interface HudEvent {
  id: string;
  ts: number;
  bucket: BucketKey;
  app: string;
  title: string;
  body: string;
  severity: AlertSeverity;
  origin: EventOrigin;
  pinnedUntil?: number;
  dueAt?: number;
  meta?: string;
  /** Rule alerts carry the sector they targeted, so the drawer can show them there too. */
  slotId?: string;
}

export interface MediaState {
  enabled: boolean;
  available: boolean;
  title: string;
  artist: string;
  album: string;
  contentType: string;
  cover: string;
  primaryColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  state: 0 | 1 | 2;
  position: number;
  duration: number;
  positionAt: number;
}

export type MediaControlAction = 'prev' | 'next' | 'playpause' | 'volup' | 'voldown' | 'mute';

export type LinkStatus = 'off' | 'connecting' | 'linked' | 'retrying';

export type RuntimeBadge = 'live' | 'mixed' | 'sim' | 'offline';

export type NetProbeKind = 'ping-gateway' | 'ping-public' | 'dns' | 'tcp' | 'http';

export interface NetProbeMetrics {
  sent?: number;
  received?: number;
  lossPct?: number | null;
  minMs?: number | null;
  avgMs?: number | null;
  maxMs?: number | null;
  jitterMs?: number | null;
  durationMs?: number | null;
  port?: number | null;
  addresses?: string[];
  httpStatus?: number | null;
  dnsMs?: number | null;
  connectMs?: number | null;
  tlsMs?: number | null;
  ttfbMs?: number | null;
  totalMs?: number | null;
}

/** One completed on-demand network probe, kept for the inspector log. */
export interface NetProbeOutcome {
  id: string;
  probe: NetProbeKind;
  target: string;
  ok: boolean;
  reason: string;
  metrics: NetProbeMetrics;
  ts: number;
}

/** One provider's view of the public exit address. */
export interface NetAuditProvider {
  id: string;
  provider: string;
  ok: boolean;
  error?: string;
  ip?: string;
  family?: string;
  countryCode?: string;
  country?: string;
  region?: string;
  city?: string;
  isp?: string;
  org?: string;
  asn?: string;
  connectionType?: string;
  domain?: string;
  note?: string;
}

export interface NetAuditAdapter {
  name: string;
  description: string;
  ipv4: string[];
  ipv6: string[];
  gateway: string;
  tunnel: boolean;
}

export interface NetAuditDnsLookup {
  ok: boolean;
  ip?: string;
  countryCode?: string;
  country?: string;
  asn?: string;
  org?: string;
  connectionType?: string;
}

export interface NetAuditDnsCheck {
  server: string;
  ok: boolean;
  resolverIp?: string;
  error?: string;
  lookup?: NetAuditDnsLookup;
}

/** Raw observations from the user-triggered exit/proxy/DNS audit. */
export interface NetAuditResult {
  generatedAt: number;
  dryRun: boolean;
  providers: NetAuditProvider[];
  local: {
    iface: string;
    adapter: string;
    alias: string;
    ipv4: string;
    gateway: string;
    dns: string[];
    mode: string;
    linkStatus: string;
    linkSpeedMbps: number | null;
    routeSourceIpv4: string | null;
    routeSourceIpv6: string | null;
    adapters: NetAuditAdapter[];
  };
  proxy: {
    env: { http: string | null; https: string | null; all: string | null; noProxy: string | null };
    wininetEnabled: boolean;
    wininetServer: string;
    autoConfigUrl: string;
  };
  dns: NetAuditDnsCheck[];
}

export interface NetQualitySample {
  id: string;
  target: string;
  ok: boolean;
  reason?: string;
  sent?: number;
  received?: number;
  lossPct?: number | null;
  minMs?: number | null;
  avgMs?: number | null;
  maxMs?: number | null;
  jitterMs?: number | null;
  sourceIp?: string | null;
}

export interface NetQualityResult {
  generatedAt: number;
  dryRun: boolean;
  samples: NetQualitySample[];
}

export interface NextTraceHop {
  ttl: number;
  sent: number;
  received: number;
  lossPct: number;
  ip?: string;
  hostname?: string;
  minMs?: number;
  avgMs?: number;
  maxMs?: number;
  jitterMs?: number;
  asn?: string;
  country?: string;
  countryEn?: string;
  prov?: string;
  city?: string;
  isp?: string;
  owner?: string;
}

export interface NextTraceResult {
  generatedAt: number;
  dryRun: boolean;
  target: string;
  geo: boolean;
  hops: NextTraceHop[];
  stopReason?: string;
  stopHop?: number | null;
}

export interface NextTraceStatus {
  available: boolean;
  version: string;
  dryRun: boolean;
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* Companion protocol                                                  */
/* ------------------------------------------------------------------ */

export interface CompanionHello {
  protocol: 'clt-hud';
  v: 1;
  type: 'hello';
  ts: number;
  data: {
    server: string;
    version: string;
    capabilities: string[];
    eventBuckets: BucketKey[];
    /** Loopback port of the optional companion-hosted AI Bridge (omitted when unavailable). */
    aiPort?: number;
  };
}

export interface CompanionSnapshot {
  protocol: 'clt-hud';
  v: 1;
  type: 'snapshot';
  ts: number;
  data: TelemetrySnapshot;
}

export interface CompanionEvents {
  protocol: 'clt-hud';
  v: 1;
  type: 'events';
  ts: number;
  data: HudEvent[];
}

export interface CompanionControlResult {
  protocol: 'clt-hud';
  v: 1;
  type: 'control-result';
  ts: number;
  data: {
    requestId: string;
    action: string;
    ok: boolean;
    pid?: number;
    name?: string;
    probe?: string;
    target?: string;
    result?: NetProbeMetrics;
    reason?: string;
  };
}

export interface CompanionPong {
  protocol: 'clt-hud';
  v: 1;
  type: 'pong';
  ts: number;
}

export type CompanionMessage =
  | CompanionHello
  | CompanionSnapshot
  | CompanionEvents
  | CompanionControlResult
  | CompanionPong;

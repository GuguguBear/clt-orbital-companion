import { BUCKET_KEYS, clamp } from '../shared/metrics';
import type {
  ActiveWindowInfo,
  AlertSeverity,
  BucketKey,
  CompanionMessage,
  HudEvent,
  PortInfo,
  ProcessInfo,
  TelemetrySnapshot,
} from '../shared/types';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 120): string => (typeof v === 'string' ? v.slice(0, max) : '');
const n = (v: unknown, fallback: number, min: number, max: number): number => {
  const x = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(x) ? clamp(x, min, max) : fallback;
};
const nn = (v: unknown, min: number, max: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(x) ? clamp(x, min, max) : null;
};

export function parseCompanionMessage(text: string): CompanionMessage | null {
  if (typeof text !== 'string' || text.length > 600_000) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(obj) || obj.protocol !== 'clt-hud' || obj.v !== 1 || typeof obj.type !== 'string') return null;
  return obj as unknown as CompanionMessage;
}

const EMPTY_HOST = {
  hostname: 'UNKNOWN-HOST',
  os: 'Unknown',
  arch: '',
  uptimeSec: 0,
  cpuModel: '',
  cores: 0,
  threads: 0,
  totalMemBytes: 0,
  gpuModel: '',
  gpuMemBytes: null as number | null,
  diskLabel: '',
  account: '',
  ip: '',
};

export function sanitizeSnapshot(raw: unknown, nowMs: number): TelemetrySnapshot | null {
  if (!isRecord(raw)) return null;
  const metricsRaw = isRecord(raw.metrics) ? raw.metrics : null;
  if (!metricsRaw) return null;
  const hostRaw = isRecord(raw.host) ? raw.host : {};
  const memoryTotal = n(metricsRaw.memTotalBytes, n(hostRaw.totalMemBytes, 0, 0, Number.MAX_SAFE_INTEGER), 0, Number.MAX_SAFE_INTEGER);
  const memPct = n(metricsRaw.memUsedPct, 0, 0, 100);
  const processes: ProcessInfo[] = Array.isArray(raw.processes)
    ? raw.processes
        .filter(isRecord)
        .slice(0, 40)
        .map((p) => ({
          pid: Math.round(n(p.pid, 0, 0, 2_147_483_647)),
          name: str(p.name, 80) || 'unknown',
          cpu: n(p.cpu, 0, 0, 100),
          memPct: n(p.memPct, 0, 0, 100),
          memMb: n(p.memMb, 0, 0, 4_000_000),
          path: str(p.path, 260),
          startedAt: nn(p.startedAt, 0, 8_640_000_000_000_000),
        }))
    : [];
  const networkRaw = isRecord(raw.network) ? raw.network : {};
  const cpuCoreLoads = Array.isArray(metricsRaw.cpuCoreLoads)
    ? metricsRaw.cpuCoreLoads
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .slice(0, 64)
        .map((v) => clamp(v, 0, 100))
    : [];
  const portsRaw = Array.isArray(networkRaw.ports) ? networkRaw.ports : [];
  const ports: PortInfo[] = portsRaw
    .filter(isRecord)
    .slice(0, 16)
    .map((p) => ({
      port: Math.round(n(p.port, 0, 0, 65535)),
      proto: str(p.proto, 8).toUpperCase() || 'TCP',
      count: Math.round(n(p.count, 0, 0, 9999)),
    }));
  const dns = Array.isArray(networkRaw.dns)
    ? networkRaw.dns.filter((item): item is string => typeof item === 'string').map((item) => str(item, 64)).filter(Boolean).slice(0, 4)
    : [];
  const prefixRaw = nn(networkRaw.prefixLength, 0, 128);
  const modes = ['direct', 'proxy', 'vpn', 'offline', 'unknown'];
  let activeWindow: ActiveWindowInfo | null = null;
  if (isRecord(raw.activeWindow)) {
    const app = str(raw.activeWindow.app, 80);
    const title = str(raw.activeWindow.title, 160);
    if (app) activeWindow = { app, title };
  }
  return {
    ts: nowMs,
    source: 'live',
    host: {
      hostname: str(hostRaw.hostname, 80) || EMPTY_HOST.hostname,
      os: str(hostRaw.os, 120) || EMPTY_HOST.os,
      arch: str(hostRaw.arch, 24),
      uptimeSec: n(hostRaw.uptimeSec, 0, 0, 10 * 365 * 86400),
      cpuModel: str(hostRaw.cpuModel, 140),
      cores: Math.round(n(hostRaw.cores, 0, 0, 1024)),
      threads: Math.round(n(hostRaw.threads, 0, 0, 4096)),
      totalMemBytes: n(hostRaw.totalMemBytes, memoryTotal, 0, 4 * 1024 ** 4),
      gpuModel: str(hostRaw.gpuModel, 140),
      gpuMemBytes: nn(hostRaw.gpuMemBytes, 0, 1024 ** 4),
      diskLabel: str(hostRaw.diskLabel, 40),
      account: str(hostRaw.account, 80),
      ip: str(hostRaw.ip, 60),
    },
    metrics: {
      cpuLoad: n(metricsRaw.cpuLoad, 0, 0, 100),
      cpuCoreLoads,
      cpuTemp: nn(metricsRaw.cpuTemp, -20, 150),
      cpuFreqGhz: nn(metricsRaw.cpuFreqGhz, 0, 12),
      gpuLoad: nn(metricsRaw.gpuLoad, 0, 100),
      gpuTemp: nn(metricsRaw.gpuTemp, -20, 150),
      gpuVramUsedPct: nn(metricsRaw.gpuVramUsedPct, 0, 100),
      memUsedPct: memPct,
      memUsedBytes: n(metricsRaw.memUsedBytes, memoryTotal * (memPct / 100), 0, 4 * 1024 ** 4),
      memTotalBytes: memoryTotal,
      diskUsedPct: nn(metricsRaw.diskUsedPct, 0, 100),
      diskUsedBytes: nn(metricsRaw.diskUsedBytes, 0, 1024 ** 5),
      diskTotalBytes: nn(metricsRaw.diskTotalBytes, 0, 1024 ** 5),
      diskReadBps: n(metricsRaw.diskReadBps, 0, 0, 100 * 1024 ** 3),
      diskWriteBps: n(metricsRaw.diskWriteBps, 0, 0, 100 * 1024 ** 3),
      netDownBps: n(metricsRaw.netDownBps, 0, 0, 100 * 1024 ** 3),
      netUpBps: n(metricsRaw.netUpBps, 0, 0, 100 * 1024 ** 3),
      netLatencyMs: nn(metricsRaw.netLatencyMs, 0, 10_000),
      netJitterMs: nn(metricsRaw.netJitterMs, 0, 5000),
      batteryPct: nn(metricsRaw.batteryPct, 0, 100),
      processCount: Math.round(n(metricsRaw.processCount, processes.length, 0, 100_000)),
      portCount: nn(metricsRaw.portCount, 0, 100_000),
    },
    processes,
    network: {
      iface: str(networkRaw.iface, 80),
      mode: modes.includes(String(networkRaw.mode)) ? (networkRaw.mode as TelemetrySnapshot['network']['mode']) : 'unknown',
      detail: str(networkRaw.detail, 100),
      ports,
      adapter: str(networkRaw.adapter, 160),
      ipv4: str(networkRaw.ipv4, 64),
      prefixLength: prefixRaw === null ? null : Math.round(prefixRaw),
      gateway: str(networkRaw.gateway, 64),
      dns,
      linkSpeedMbps: nn(networkRaw.linkSpeedMbps, 0, 1_000_000),
      linkStatus: str(networkRaw.linkStatus, 24),
      rxBytes: n(networkRaw.rxBytes, 0, 0, 1e15),
      txBytes: n(networkRaw.txBytes, 0, 0, 1e15),
      rxPackets: n(networkRaw.rxPackets, 0, 0, 1e15),
      txPackets: n(networkRaw.txPackets, 0, 0, 1e15),
      rxPps: n(networkRaw.rxPps, 0, 0, 10_000_000),
      txPps: n(networkRaw.txPps, 0, 0, 10_000_000),
      rxErrors: n(networkRaw.rxErrors, 0, 0, 1e9),
      txErrors: n(networkRaw.txErrors, 0, 0, 1e9),
      rxDropped: n(networkRaw.rxDropped, 0, 0, 1e9),
      txDropped: n(networkRaw.txDropped, 0, 0, 1e9),
      utilPct: nn(networkRaw.utilPct, 0, 100),
      lossPct: nn(networkRaw.lossPct, 0, 100),
      latencyMinMs: nn(networkRaw.latencyMinMs, 0, 10_000),
      latencyAvgMs: nn(networkRaw.latencyAvgMs, 0, 10_000),
      latencyMaxMs: nn(networkRaw.latencyMaxMs, 0, 10_000),
      latencyTarget: str(networkRaw.latencyTarget, 120),
      tcpConnections: n(networkRaw.tcpConnections, 0, 0, 200_000),
      tcpEstablished: n(networkRaw.tcpEstablished, 0, 0, 200_000),
      tcpListen: n(networkRaw.tcpListen, 0, 0, 200_000),
      tcpTimeWait: n(networkRaw.tcpTimeWait, 0, 0, 200_000),
      tcpOther: n(networkRaw.tcpOther, 0, 0, 200_000),
      udpEndpoints: n(networkRaw.udpEndpoints, 0, 0, 200_000),
    },
    activeWindow,
  };
}

const SEVERITIES: AlertSeverity[] = ['info', 'notice', 'warning', 'critical'];

export function sanitizeEvents(raw: unknown, nowMs: number): HudEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: HudEvent[] = [];
  for (const item of raw.slice(0, 32)) {
    if (!isRecord(item)) continue;
    const bucket = BUCKET_KEYS.includes(item.bucket as BucketKey) ? (item.bucket as BucketKey) : 'notification';
    if (bucket === 'reserve') continue;
    const title = str(item.title, 240) || 'Signal';
    const app = str(item.app, 80) || 'Companion';
    const body = str(item.body, 600);
    const ts = Number.isFinite(Number(item.ts)) ? clamp(Number(item.ts), nowMs - 86_400_000, nowMs + 60_000) : nowMs;
    out.push({
      id: `c-${str(item.id, 64) || `${nowMs.toString(36)}-${out.length}`}`,
      ts,
      bucket,
      app,
      title,
      body,
      severity: SEVERITIES.includes(item.severity as AlertSeverity) ? (item.severity as AlertSeverity) : 'info',
      origin: 'companion',
      ...(Number.isFinite(Number(item.dueAt)) ? { dueAt: clamp(Number(item.dueAt), 0, Number.MAX_SAFE_INTEGER) } : {}),
    });
  }
  return out;
}

import type {
  Metrics,
  PortInfo,
  ProcessInfo,
  TelemetrySnapshot,
} from '../shared/types';

/**
 * Numeric fields that can be interpolated between telemetry samples.
 * Strings, booleans and event counts are intentionally not included: they are
 * discrete facts and interpolating them would fabricate values.
 */
const SMOOTH_METRIC_KEYS = [
  'cpuLoad',
  'cpuTemp',
  'cpuFreqGhz',
  'gpuLoad',
  'gpuTemp',
  'gpuVramUsedPct',
  'memUsedPct',
  'memUsedBytes',
  'memTotalBytes',
  'diskUsedPct',
  'diskUsedBytes',
  'diskTotalBytes',
  'diskReadBps',
  'diskWriteBps',
  'netDownBps',
  'netUpBps',
  'netLatencyMs',
  'netJitterMs',
  'batteryPct',
  'processCount',
  'portCount',
] as const satisfies readonly (keyof Metrics)[];

type NumericMetricKey = (typeof SMOOTH_METRIC_KEYS)[number];
type NumericMetricBag = Record<NumericMetricKey, number | null>;

interface ProcessTarget {
  cpu: number;
  memPct: number;
  memMb: number;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function processKey(proc: Pick<ProcessInfo, 'pid' | 'name'>): string {
  return `${proc.pid}:${proc.name}`;
}

export function portKey(port: Pick<PortInfo, 'proto' | 'port'>): string {
  return `${port.proto}:${port.port}`;
}

/** Deep-enough copy for a stable UI snapshot; never shares mutable arrays. */
export function cloneTelemetrySnapshot(snapshot: TelemetrySnapshot): TelemetrySnapshot {
  return {
    ...snapshot,
    host: { ...snapshot.host },
    metrics: { ...snapshot.metrics, cpuCoreLoads: snapshot.metrics.cpuCoreLoads.slice() },
    processes: snapshot.processes.map((p) => ({ ...p })),
    network: {
      ...snapshot.network,
      ...(snapshot.network.dns ? { dns: [...snapshot.network.dns] } : {}),
      ports: snapshot.network.ports.map((p) => ({ ...p })),
    },
    activeWindow: snapshot.activeWindow ? { ...snapshot.activeWindow } : null,
  };
}

/**
 * Continuous telemetry display state.
 *
 * Raw telemetry is still used for triggers, alerts and exported UI state. This
 * layer keeps a displayed copy whose continuous numeric fields glide towards
 * the latest sample. Exponential damping is evaluated with real elapsed time,
 * so the motion is identical at 20/30/60 FPS and never overshoots.
 */
export class TelemetrySmoother {
  readonly display: TelemetrySnapshot;
  private target: TelemetrySnapshot;
  private primed = false;
  private procTargets = new Map<string, ProcessTarget>();
  private portTargets = new Map<string, number>();

  constructor(initial: TelemetrySnapshot, private readonly tauSeconds = 0.42) {
    this.display = cloneTelemetrySnapshot(initial);
    this.target = this.display;
  }

  /** Feed a freshly accepted raw snapshot. The first real sample is immediate. */
  setTarget(snapshot: TelemetrySnapshot): void {
    if (!this.primed) {
      copySnapshotContent(this.display, snapshot);
      this.target = snapshot;
      this.captureTargets(snapshot);
      this.primed = true;
      return;
    }

    const display = this.display;
    const previousMetrics = display.metrics;
    const previousMetricsView = previousMetrics as unknown as NumericMetricBag;
    const previousUptime = display.host.uptimeSec;
    const previousProcesses = new Map<string, ProcessInfo>();
    for (const proc of display.processes) previousProcesses.set(processKey(proc), proc);
    const previousPorts = new Map<string, number>();
    for (const port of display.network.ports) previousPorts.set(portKey(port), port.count);

    display.ts = snapshot.ts;
    display.source = snapshot.source;
    display.host = { ...snapshot.host, uptimeSec: previousUptime };
    display.metrics = { ...snapshot.metrics, cpuCoreLoads: snapshot.metrics.cpuCoreLoads.slice() };
    const nextMetrics = display.metrics as unknown as NumericMetricBag;
    for (const key of SMOOTH_METRIC_KEYS) {
      if (isNumber(previousMetricsView[key]) && isNumber(nextMetrics[key])) {
        nextMetrics[key] = previousMetricsView[key];
      }
    }
    display.network = {
      ...snapshot.network,
      ...(snapshot.network.dns ? { dns: [...snapshot.network.dns] } : {}),
      ports: snapshot.network.ports.map((port) => {
        const key = portKey(port);
        const previous = previousPorts.get(key);
        return previous !== undefined && isNumber(previous) ? { ...port, count: previous } : { ...port };
      }),
    };
    display.activeWindow = snapshot.activeWindow ? { ...snapshot.activeWindow } : null;
    display.processes = snapshot.processes.map((proc) => {
      const previous = previousProcesses.get(processKey(proc));
      if (previous) {
        return { ...proc, cpu: previous.cpu, memPct: previous.memPct, memMb: previous.memMb };
      }
      return { ...proc };
    });

    this.target = snapshot;
    this.captureTargets(snapshot);
    this.alignNullableMetrics(snapshot);
  }

  /**
   * Advance displayed values by dt seconds. In static motion mode the caller
   * passes animate=false, which snaps to the target instead of tweening.
   */
  advance(dtSeconds: number, animate: boolean): void {
    const display = this.display;
    const target = this.target;
    const dm = display.metrics as unknown as NumericMetricBag;
    const tm = target.metrics as unknown as NumericMetricBag;
    const k = animate && dtSeconds > 0 ? 1 - Math.exp(-dtSeconds / this.tauSeconds) : 1;

    for (const key of SMOOTH_METRIC_KEYS) {
      const targetValue = tm[key];
      if (!isNumber(targetValue)) {
        dm[key] = null;
        continue;
      }
      const current = dm[key];
      if (!isNumber(current)) {
        dm[key] = targetValue;
        continue;
      }
      dm[key] = approach(current, targetValue, k);
    }
    display.host.uptimeSec = approach(display.host.uptimeSec, target.host.uptimeSec, k);

    for (const proc of display.processes) {
      const t = this.procTargets.get(processKey(proc));
      if (!t) continue;
      proc.cpu = approach(proc.cpu, t.cpu, k);
      proc.memPct = approach(proc.memPct, t.memPct, k);
      proc.memMb = approach(proc.memMb, t.memMb, k);
    }
    for (const port of display.network.ports) {
      const targetCount = this.portTargets.get(portKey(port));
      if (targetCount !== undefined) port.count = approach(port.count, targetCount, k);
    }
  }

  private captureTargets(snapshot: TelemetrySnapshot): void {
    this.procTargets.clear();
    for (const proc of snapshot.processes) {
      this.procTargets.set(processKey(proc), { cpu: proc.cpu, memPct: proc.memPct, memMb: proc.memMb });
    }
    this.portTargets.clear();
    for (const port of snapshot.network.ports) this.portTargets.set(portKey(port), port.count);
  }

  /**
   * Nullable sensors become "--" immediately when they disappear and resume at
   * their first real reading (ramping up from a fabricated zero would lie).
   */
  private alignNullableMetrics(snapshot: TelemetrySnapshot): void {
    const dm = this.display.metrics as unknown as NumericMetricBag;
    const tm = snapshot.metrics as unknown as NumericMetricBag;
    for (const key of SMOOTH_METRIC_KEYS) {
      if (!isNumber(tm[key])) dm[key] = null;
      else if (!isNumber(dm[key])) dm[key] = tm[key];
    }
  }
}

function copySnapshotContent(display: TelemetrySnapshot, source: TelemetrySnapshot): void {
  display.ts = source.ts;
  display.source = source.source;
  display.host = { ...source.host };
  display.metrics = { ...source.metrics, cpuCoreLoads: source.metrics.cpuCoreLoads.slice() };
  display.processes = source.processes.map((p) => ({ ...p }));
  display.network = {
    ...source.network,
    ...(source.network.dns ? { dns: [...source.network.dns] } : {}),
    ports: source.network.ports.map((p) => ({ ...p })),
  };
  display.activeWindow = source.activeWindow ? { ...source.activeWindow } : null;
}

function approach(current: number, target: number, k: number): number {
  if (!isNumber(current) || !isNumber(target)) return target;
  if (k >= 1) return target;
  const next = current + (target - current) * k;
  const epsilon = Math.max(1e-9, Math.abs(target) * 1e-7);
  return Math.abs(target - next) <= epsilon ? target : next;
}

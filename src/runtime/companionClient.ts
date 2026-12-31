import type { BucketKey, HudEvent, LinkStatus, MediaControlAction, NetProbeKind, NetProbeMetrics, TelemetrySnapshot } from '../shared/types';
import { parseCompanionMessage, sanitizeEvents, sanitizeSnapshot } from './protocol';

export interface ControlResultView {
  requestId: string;
  action: string;
  ok: boolean;
  pid: number;
  name: string;
  reason: string;
  probe: string;
  target: string;
  result: NetProbeMetrics | null;
  payload: unknown;
}

export interface CompanionOptions {
  enabled: boolean;
  port: number;
  token: string;
}

export interface CompanionCallbacks {
  onStatus(status: LinkStatus, detail: string): void;
  onSnapshot(snapshot: TelemetrySnapshot): void;
  onEvents(events: HudEvent[]): void;
  onCapabilities(server: string, version: string, eventBuckets: BucketKey[], capabilities: string[]): void;
  onControlResult(result: ControlResultView): void;
}

const INITIAL_BACKOFF = 1500;
const MAX_BACKOFF = 30000;

/**
 * Optional loopback-only WebSocket adapter.
 * Reconnects are driven from the HUD's rAF loop (`tick`) — never setInterval —
 * and the socket is closed while the wallpaper is paused.
 */
export class CompanionClient {
  private ws: WebSocket | null = null;
  private enabled = false;
  private port = 17890;
  private token = '';
  private paused = false;
  private retryAt = 0;
  private backoff = INITIAL_BACKOFF;
  private url = '';
  private status: LinkStatus = 'off';
  private detail = '';
  private server = '';
  private version = '';
  private eventBuckets: BucketKey[] = [];
  private capabilities: string[] = [];
  private aiPort = 0;
  private lastLiveAt = 0;

  constructor(private callbacks: CompanionCallbacks) {}

  configure(options: CompanionOptions, nowMs: number): void {
    const url = options.enabled ? `ws://127.0.0.1:${options.port}/${options.token ? `?token=${encodeURIComponent(options.token)}` : ''}` : '';
    const changed = options.enabled !== this.enabled || options.port !== this.port || options.token !== this.token;
    this.enabled = options.enabled;
    this.port = options.port;
    this.token = options.token;
    if (!changed) return;
    this.url = url;
    this.backoff = INITIAL_BACKOFF;
    this.retryAt = 0;
    this.server = '';
    this.version = '';
    this.eventBuckets = [];
    this.capabilities = [];
    this.aiPort = 0;
    this.lastLiveAt = 0;
    if (this.ws) {
      this.detach();
    }
    if (!this.enabled) {
      this.setStatus('off', '');
      return;
    }
    if (!this.paused) this.connect(nowMs);
  }

  setPaused(paused: boolean, nowMs: number): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      // Close the socket: a paused wallpaper must not keep network callbacks alive.
      this.detach();
      this.setStatus('off', '');
    } else if (this.enabled) {
      this.backoff = INITIAL_BACKOFF;
      this.retryAt = 0;
      this.connect(nowMs);
    }
  }

  /** Called every drawn frame; handles retry backoff without timers. */
  tick(nowMs: number): void {
    if (!this.enabled || this.paused || this.ws) return;
    if (nowMs >= this.retryAt) this.connect(nowMs);
  }

  private connect(nowMs: number): void {
    if (!this.enabled || this.paused || !this.url) return;
    this.setStatus('connecting', 'ws://127.0.0.1:' + this.port);
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.scheduleRetry(nowMs, 'connect failed');
      return;
    }
    this.ws = socket;
    try {
      socket.binaryType = 'arraybuffer';
    } catch {
      /* ignore */
    }
    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.backoff = INITIAL_BACKOFF;
      this.retryAt = 0;
      this.setStatus('linked', 'ws://127.0.0.1:' + this.port);
    };
    socket.onmessage = (event: MessageEvent) => {
      if (this.ws !== socket || typeof event.data !== 'string') return;
      // Protocol timestamps and sanitizeEvents' freshness window use wall-clock ms.
      this.handleMessage(event.data, Date.now());
    };
    socket.onerror = () => {
      // onclose always follows; nothing else to do here.
    };
    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      if (!this.enabled || this.paused) {
        this.setStatus('off', '');
        return;
      }
      this.scheduleRetry(performance.now(), 'socket closed');
    };
  }

  private scheduleRetry(nowMs: number, why: string): void {
    this.retryAt = nowMs + this.backoff;
    this.detail = why;
    this.setStatus('retrying', `retry in ${(this.backoff / 1000).toFixed(1)}s`);
    this.backoff = Math.min(MAX_BACKOFF, Math.round(this.backoff * 1.7));
  }

  private handleMessage(text: string, nowMs: number): void {
    const msg = parseCompanionMessage(text);
    if (!msg) return;
    if (msg.type === 'hello') {
      this.server = String(msg.data?.server ?? 'companion').slice(0, 60);
      this.version = String(msg.data?.version ?? '').slice(0, 24);
      const caps = Array.isArray(msg.data?.capabilities) ? msg.data.capabilities.map(String).slice(0, 24) : [];
      const buckets = Array.isArray(msg.data?.eventBuckets)
        ? msg.data.eventBuckets.filter((b): b is BucketKey => typeof b === 'string').slice(0, 24)
        : [];
      this.eventBuckets = buckets;
      this.capabilities = caps;
      const rawAiPort = msg.data?.aiPort;
      this.aiPort = typeof rawAiPort === 'number' && Number.isInteger(rawAiPort) && rawAiPort >= 1024 && rawAiPort <= 65535
        ? rawAiPort
        : 0;
      this.callbacks.onCapabilities(this.server, this.version, buckets, caps);
      this.setStatus('linked', `${this.server} ${this.version}`.trim());
    } else if (msg.type === 'snapshot') {
      const snapshot = sanitizeSnapshot(msg.data, nowMs);
      if (snapshot) {
        this.lastLiveAt = nowMs;
        this.callbacks.onSnapshot(snapshot);
      }
    } else if (msg.type === 'events') {
      const events = sanitizeEvents(msg.data, nowMs);
      if (events.length) this.callbacks.onEvents(events);
    } else if (msg.type === 'control-result') {
      const data = msg.data as Partial<{
        requestId: unknown;
        action: unknown;
        ok: unknown;
        pid: unknown;
        name: unknown;
        reason: unknown;
        probe: unknown;
        target: unknown;
        result: unknown;
      }> | undefined;
      if (!data || typeof data.requestId !== 'string') return;
      this.callbacks.onControlResult({
        requestId: data.requestId.slice(0, 64),
        action: typeof data.action === 'string' ? data.action.slice(0, 32) : '',
        ok: data.ok === true,
        pid: typeof data.pid === 'number' && Number.isSafeInteger(data.pid) ? data.pid : 0,
        name: typeof data.name === 'string' ? data.name.slice(0, 80) : '',
        reason: typeof data.reason === 'string' ? data.reason.slice(0, 32) : '',
        probe: typeof data.probe === 'string' ? data.probe.slice(0, 32) : '',
        target: typeof data.target === 'string' ? data.target.slice(0, 200) : '',
        result: sanitizeProbeResult(data.result),
        payload: data.result,
      });
    }
  }

  private detach(): void {
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        /* ignore */
      }
    }
  }

  private setStatus(status: LinkStatus, detail: string): void {
    if (this.status === status && this.detail === detail) return;
    this.status = status;
    this.detail = detail;
    this.callbacks.onStatus(status, detail);
  }

  getStatus(): LinkStatus {
    return this.status;
  }

  getLastLiveAt(): number {
    return this.lastLiveAt;
  }

  getServerLabel(): string {
    return `${this.server}${this.version ? ` ${this.version}` : ''}`.trim();
  }

  getEventBuckets(): BucketKey[] {
    return this.eventBuckets;
  }

  /** Loopback port of the optional AI Bridge advertised by companion hello, or 0. */
  getAiPort(): number {
    return this.aiPort;
  }

  sendControl(action: MediaControlAction): boolean {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    if (!this.capabilities.includes('controls')) return false;
    try {
      socket.send(JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'control', action }));
      return true;
    } catch {
      return false;
    }
  }

  sendProcessKill(pid: number, name: string, requestId: string): boolean {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    if (!this.capabilities.includes('process-controls')) return false;
    if (!Number.isSafeInteger(pid) || pid < 4 || pid > 2147483647) return false;
    if (typeof name !== 'string' || !name.trim()) return false;
    try {
      socket.send(JSON.stringify({
        protocol: 'clt-hud',
        v: 1,
        type: 'control',
        action: 'kill-process',
        pid,
        name: name.trim().slice(0, 80),
        requestId: requestId.slice(0, 64),
      }));
      return true;
    } catch {
      return false;
    }
  }

  sendNetProbe(probe: NetProbeKind, requestId: string): boolean {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    if (!this.capabilities.includes('net-probes')) return false;
    const allowed: NetProbeKind[] = ['ping-gateway', 'ping-public', 'dns', 'tcp', 'http'];
    if (!allowed.includes(probe)) return false;
    try {
      socket.send(JSON.stringify({
        protocol: 'clt-hud',
        v: 1,
        type: 'control',
        action: 'net-probe',
        probe,
        requestId: requestId.slice(0, 64),
      }));
      return true;
    } catch {
      return false;
    }
  }

  private sendNetworkTool(action: string, requestId: string, extra: Record<string, unknown>, capability: string): boolean {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    if (!this.capabilities.includes(capability)) return false;
    if (!/^[a-z0-9-]{1,64}$/i.test(requestId)) return false;
    try {
      socket.send(JSON.stringify({
        protocol: 'clt-hud',
        v: 1,
        type: 'control',
        action,
        requestId: requestId.slice(0, 64),
        ...extra,
      }));
      return true;
    } catch {
      return false;
    }
  }

  sendNetAudit(requestId: string): boolean {
    return this.sendNetworkTool('net-audit', requestId, {}, 'net-audit');
  }

  sendNetQuality(target: string | undefined, requestId: string): boolean {
    const clean = typeof target === 'string' ? target.trim().slice(0, 253) : '';
    return this.sendNetworkTool('net-quality', requestId, clean ? { target: clean } : {}, 'net-audit');
  }

  sendNextTraceStatus(requestId: string): boolean {
    return this.sendNetworkTool('nexttrace-status', requestId, {}, 'nexttrace');
  }

  sendNextTraceTrace(target: string, geo: boolean, requestId: string): boolean {
    const clean = typeof target === 'string' ? target.trim().slice(0, 253) : '';
    if (!clean) return false;
    return this.sendNetworkTool('nexttrace-trace', requestId, { target: clean, geo: geo === true }, 'nexttrace');
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Permanently stops the client (engine dispose). */
  destroy(): void {
    this.enabled = false;
    this.detach();
  }
}

function sanitizeProbeResult(raw: unknown): NetProbeMetrics | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const out: NetProbeMetrics = {};
  const num = (key: 'sent' | 'received' | 'port' | 'httpStatus'): void => {
    const v = source[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.max(0, Math.min(1_000_000, Math.round(v)));
  };
  const nullable = (key: 'lossPct' | 'minMs' | 'avgMs' | 'maxMs' | 'jitterMs' | 'durationMs' | 'dnsMs' | 'connectMs' | 'tlsMs' | 'ttfbMs' | 'totalMs'): void => {
    const v = source[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.max(0, Math.min(3_600_000, v));
  };
  num('sent'); num('received'); num('port'); num('httpStatus');
  nullable('lossPct'); nullable('minMs'); nullable('avgMs'); nullable('maxMs'); nullable('jitterMs'); nullable('durationMs');
  nullable('dnsMs'); nullable('connectMs'); nullable('tlsMs'); nullable('ttfbMs'); nullable('totalMs');
  if (Array.isArray(source.addresses)) {
    out.addresses = source.addresses
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.slice(0, 64))
      .slice(0, 4);
  }
  return out;
}

import type { AiPhase } from '../shared/types';

export interface AiClientOptions {
  enabled: boolean;
  port: number;
  token: string;
}

export interface AiStateView {
  phase: AiPhase;
  assistantAvailable: boolean;
  assistantActive: boolean;
  provider: string;
  model: string;
  userText: string;
  assistantText: string;
  error: string;
}

export interface AiClientCallbacks {
  onConnection(connected: boolean, detail: string): void;
  onState(state: AiStateView): void;
}

const INITIAL_BACKOFF = 1500;
const MAX_BACKOFF = 30000;
const PHASES: readonly AiPhase[] = ['idle', 'listening', 'thinking', 'answering', 'speaking', 'done', 'error'];

function clipText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Dialogue can keep line breaks, but drops console control characters. */
function clipDialogue(value: unknown, max: number): string {
  return typeof value === 'string'
    ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, max)
    : '';
}

/**
 * Loopback-only WebSocket client for the optional local AI Bridge.
 *
 * Like CompanionClient, retries are driven by the HUD's single rAF tick and
 * the socket is closed while paused. The wallpaper only receives short visual
 * state — never provider credentials or chat history beyond the active turn.
 */
export class AiClient {
  private ws: WebSocket | null = null;
  private enabled = false;
  private paused = false;
  private port = 17891;
  private token = '';
  private url = '';
  private retryAt = 0;
  private backoff = INITIAL_BACKOFF;
  private connected = false;
  private detail = '';

  constructor(private callbacks: AiClientCallbacks) {}

  configure(options: AiClientOptions, nowMs: number): void {
    const enabled = options.enabled && typeof options.token === 'string' && options.token.length > 0
      && Number.isInteger(options.port) && options.port >= 1024 && options.port <= 65535;
    const port = enabled ? options.port : this.port;
    const url = enabled ? `ws://127.0.0.1:${options.port}/ws?token=${encodeURIComponent(options.token)}` : '';
    const changed = enabled !== this.enabled || port !== this.port || options.token !== this.token;
    this.enabled = enabled;
    this.port = port;
    this.token = options.token;
    if (!changed) return;
    this.url = url;
    this.backoff = INITIAL_BACKOFF;
    this.retryAt = 0;
    this.detach();
    if (this.enabled && !this.paused) this.connect(nowMs);
  }

  setPaused(paused: boolean, nowMs: number): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.detach();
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
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.scheduleRetry(nowMs, 'connect failed');
      return;
    }
    this.ws = socket;
    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.backoff = INITIAL_BACKOFF;
      this.retryAt = 0;
      this.setConnected(true, `ws://127.0.0.1:${this.port}`);
    };
    socket.onmessage = (event: MessageEvent) => {
      if (this.ws !== socket || typeof event.data !== 'string') return;
      this.handleMessage(event.data);
    };
    socket.onerror = () => {
      // onclose always follows; retry scheduling happens there.
    };
    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.setConnected(false, 'socket closed');
      if (!this.enabled || this.paused) return;
      this.scheduleRetry(performance.now(), 'socket closed');
    };
  }

  private scheduleRetry(nowMs: number, why: string): void {
    this.retryAt = nowMs + this.backoff;
    this.detail = why;
    this.backoff = Math.min(MAX_BACKOFF, Math.round(this.backoff * 1.7));
    this.setConnected(false, this.detail);
  }

  private handleMessage(text: string): void {
    if (text.length > 120_000) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const raw = msg as { protocol?: unknown; v?: unknown; type?: unknown; data?: unknown };
    if (raw.protocol !== 'clt-ai' || raw.v !== 1 || raw.type !== 'state') return;
    if (!raw.data || typeof raw.data !== 'object' || Array.isArray(raw.data)) return;
    const data = raw.data as Record<string, unknown>;
    const phase = typeof data.phase === 'string' && (PHASES as readonly string[]).includes(data.phase)
      ? data.phase as AiPhase
      : null;
    if (!phase) return;
    this.callbacks.onState({
      phase,
      assistantAvailable: data.assistantAvailable === true,
      assistantActive: data.assistantActive === true,
      provider: clipDialogue(data.provider, 64).trim(),
      model: clipDialogue(data.model, 200).trim(),
      userText: clipDialogue(data.userText, 1600),
      assistantText: clipDialogue(data.assistantText, 6000),
      error: clipDialogue(data.error, 360),
    });
  }

  private setConnected(connected: boolean, detail: string): void {
    const changed = connected !== this.connected;
    this.connected = connected;
    this.detail = detail;
    if (changed) this.callbacks.onConnection(connected, detail);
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
    this.setConnected(false, '');
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** Ask the authenticated assistant core to start/stop one voice capture. */
  sendAssistantToggle(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify({
        protocol: 'clt-ai',
        v: 1,
        type: 'assistant-command',
        action: 'toggle',
      }));
      return true;
    } catch {
      return false;
    }
  }

  getPort(): number {
    return this.port;
  }

  getDetail(): string {
    return this.detail;
  }

  destroy(): void {
    this.enabled = false;
    this.detach();
  }
}

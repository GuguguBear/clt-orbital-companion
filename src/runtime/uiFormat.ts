import { maskAccountName, maskHostname, maskIp, maskPatterns, maskProcessPath, resolveEventDisplay, isAppBlacklisted, type MaskedEvent } from '../shared/privacy';
import type { HudEvent, Language, MediaState, PrivacyConfig, TelemetrySnapshot } from '../shared/types';
import type { TFunc } from '../shared/i18n';
import { languageToBcp47 } from '../shared/locales';
import type { UiSlot, UiState } from './uiState';

export const TRACE_SAMPLE_INTERVAL_SEC = 0.25;
export const TRACE_WINDOW_SECONDS = 60;

/** The trace fills the width while warming up, then scrolls as a 60 s window. */
export function traceWindowSeconds(sampleCount: number): number {
  if (sampleCount <= 0) return TRACE_WINDOW_SECONDS;
  return Math.min(TRACE_WINDOW_SECONDS, Math.max(1, Math.ceil(sampleCount * TRACE_SAMPLE_INTERVAL_SEC)));
}

export function eventMatchesUiSlot(ev: HudEvent, slot: UiSlot): boolean {
  if (!slot.enabled) return false;
  if (ev.slotId === slot.id) return true;
  if (slot.sourceType === 'bucket') {
    if (ev.bucket !== slot.sourceKey) return false;
    const text = `${ev.app} ${ev.title} ${ev.body}`;
    if (slot.keywords.length && !slot.keywords.some((k) => k.trim() && text.toLowerCase().includes(k.trim().toLowerCase()))) return false;
    if (slot.regex) {
      try {
        if (!new RegExp(slot.regex, 'i').test(text)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  if (slot.sourceType === 'process' && slot.sourceKey) {
    const wanted = slot.sourceKey.toLowerCase().replace(/\.exe$/i, '');
    return ev.app.toLowerCase().replace(/\.exe$/i, '') === wanted;
  }
  return false;
}

export function findSlotForEvent(ui: UiState, ev: HudEvent): UiSlot | undefined {
  if (ev.slotId) {
    const direct = ui.slots.find((s) => s.id === ev.slotId && s.enabled);
    if (direct) return direct;
  }
  return ui.slots.find((s) => eventMatchesUiSlot(ev, s));
}

export function resolveEventView(ui: UiState, ev: HudEvent): MaskedEvent {
  return resolveEventDisplay(ev, ui.config.privacy, { stealth: ui.stealth, lang: ui.lang });
}

export function eventTimeText(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function eventOriginKey(origin: HudEvent['origin']): 'origin_sim' | 'origin_rule' | 'origin_companion' {
  return origin === 'rule' ? 'origin_rule' : origin === 'companion' ? 'origin_companion' : 'origin_sim';
}

export function severityKey(sev: HudEvent['severity']): string {
  return `severity_${sev}`;
}

export function countdownText(nowMs: number, dueAt: number): string {
  const diff = Math.max(0, Math.floor((dueAt - nowMs) / 1000));
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (h > 0) return `T-${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `T-${m}m ${String(s).padStart(2, '0')}s`;
  return `T-${s}s`;
}

export function clockParts(nowMs: number): { hh: string; mm: string; ss: string; date: string; weekday: string } {
  const d = new Date(nowMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  return { hh, mm, ss, date, weekday: '' };
}

export function weekdayText(nowMs: number, lang: Language): string {
  try {
    return new Intl.DateTimeFormat(languageToBcp47(lang), { weekday: 'short' }).format(new Date(nowMs));
  } catch {
    return '';
  }
}

export function activeWindowText(ui: UiState, t: TFunc): { text: string; masked: boolean } {
  const aw = ui.snapshot.activeWindow;
  if (!aw) return { text: t('active_window_none'), masked: false };
  const p = ui.config.privacy;
  if (isAppBlacklisted(aw.app, p.blacklistApps)) return { text: t('active_window_masked'), masked: true };
  if (ui.stealth || p.maskNotifications === 'masked') {
    return { text: `${aw.app} · ${t('window_hidden_label')}`, masked: true };
  }
  if (p.maskNotifications === 'partial') {
    const title = maskPatterns(aw.title).replace(/\s+/g, ' ').trim();
    return { text: `${aw.app} · ${title.length > 34 ? `${title.slice(0, 33)}…` : title}`, masked: false };
  }
  return { text: `${aw.app} · ${aw.title}`, masked: false };
}

export interface HostDisplay {
  hostname: string;
  account: string;
  ip: string;
  masked: boolean;
}

export function hostDisplay(ui: UiState): HostDisplay {
  const h = ui.snapshot.host;
  const masked = ui.config.privacy.maskAccount;
  return {
    hostname: masked ? maskHostname(h.hostname) : h.hostname || '--',
    account: masked ? maskAccountName(h.account) : h.account || '--',
    ip: masked ? maskIp(h.ip) : h.ip || '--',
    masked,
  };
}

export function processPathDisplay(path: string, privacy: PrivacyConfig): { text: string; masked: boolean } {
  return maskProcessPath(path, privacy);
}

export function formatProcessStarted(startedAt: number): string {
  if (!Number.isFinite(startedAt) || startedAt <= 0) return '--';
  const d = new Date(startedAt);
  if (Number.isNaN(d.getTime())) return '--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatLinkSpeed(mbps: number | null | undefined): string {
  if (typeof mbps !== 'number' || !Number.isFinite(mbps) || mbps <= 0) return '--';
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps >= 10_000 ? 0 : 1)} Gbps`;
  return `${Math.round(mbps)} Mbps`;
}

/** Mask a local network address with the host privacy switch; public targets stay explicit. */
export function displayAddress(value: string, privacy: PrivacyConfig): string {
  if (!value) return '--';
  return privacy.maskAccount ? maskIp(value) : value;
}

/**
 * Local heuristic link score (0–100), driven by latency, jitter, packet loss,
 * and the adapter's link state. This is a presentation aid, not a standard.
 */
export function networkQualityScore(snapshot: TelemetrySnapshot, offline: boolean): number {
  if (offline || snapshot.network.mode === 'offline') return 0;
  const status = (snapshot.network.linkStatus ?? '').toLowerCase();
  if (status && status !== 'up') return 10;
  const latency = snapshot.metrics.netLatencyMs;
  if (latency === null) return 0;
  const jitter = snapshot.metrics.netJitterMs ?? 0;
  const loss = snapshot.network.lossPct ?? 0;
  const score = 100 - Math.max(0, latency - 15) * 0.35 - jitter * 1.1 - loss * 3.5;
  return Math.round(Math.min(100, Math.max(5, score)));
}

export function clampPercent(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

/** Media position at a given performance.now() timestamp; playback advances between events. */
export function mediaElapsedSeconds(media: MediaState, nowMs = performance.now()): number {
  const playing = media.available && media.enabled && media.state === 1;
  const extra = playing ? Math.max(0, (nowMs - media.positionAt) / 1000) : 0;
  return Math.max(0, media.position + extra);
}

export function mediaProgress(media: MediaState, nowMs = performance.now()): number {
  const duration = Math.max(0, media.duration);
  if (duration <= 0) return 0;
  return Math.max(0, Math.min(1, mediaElapsedSeconds(media, nowMs) / duration));
}

/** A compact, honest label for the data origin shown in panel headers. */
export function sourceBadgeText(ui: UiState, t: TFunc, panel: 'telemetry' | 'network' | 'feed'): string {
  if (panel === 'feed') {
    if (ui.feedBadge === 'live') return t('badge_live');
    if (ui.feedBadge === 'mixed') return t('mixed');
    if (ui.feedBadge === 'offline') return t('core_mode_offline');
    return t('sim');
  }
  if (ui.badge === 'offline') return t('core_mode_offline');
  if (ui.snapshot.source === 'live') return t('live');
  return t('sim');
}

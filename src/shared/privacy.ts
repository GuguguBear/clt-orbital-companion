import type { HudEvent, Language, PrivacyConfig } from './types';
import { createT } from './i18n';

const MESSAGE_BUCKETS = new Set(['notification', 'im', 'mail', 'calendar', 'clipboard']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeApp(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.exe$/i, '')
    .replace(/[\s_-]+/g, '');
}

export function isAppBlacklisted(app: string, blacklist: string[]): boolean {
  if (!app) return false;
  const target = normalizeApp(app);
  return blacklist.some((raw) => {
    const entry = raw.trim();
    if (!entry) return false;
    if (entry.endsWith('*')) {
      return target.startsWith(normalizeApp(entry.slice(0, -1)));
    }
    return normalizeApp(entry) === target;
  });
}

export function redactKeywords(text: string, keywords: string[]): string {
  if (!text || !keywords.length) return text;
  let out = text;
  for (const kw of keywords) {
    const k = kw.trim();
    if (!k) continue;
    try {
      out = out.replace(new RegExp(escapeRegExp(k), 'gi'), '•••');
    } catch {
      /* ignore malformed keyword */
    }
  }
  return out;
}

/** Pattern-level desensitisation for notifications, mail, chat and clipboard text. */
export function maskPatterns(text: string, clip = false): string {
  if (!text) return text;
  let out = text;
  out = out.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (_m, a: string, domain: string) => {
    const tld = domain.slice(domain.lastIndexOf('.'));
    return `${a}•••@•••${tld}`;
  });
  out = out.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1••••$2');
  out = out.replace(/(?<!\d)(\d{2})\d{2}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, '$1•• •••• •••• ••••');
  out = out.replace(/\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, '••••••••');
  out = out.replace(/((?:token|key|secret|password|passwd|密码|口令)\s*[:=：]\s*)\S+/gi, '$1••••••');
  if (clip) {
    const compact = out.replace(/\s+/g, ' ').trim();
    if (compact.length > 22) {
      return `${compact.slice(0, 8)}…${compact.slice(-6)}`;
    }
    return compact.replace(/[A-Za-z0-9]/g, (ch, idx) => (idx > 2 && idx < compact.length - 2 ? '•' : ch));
  }
  return out;
}

function clipText(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, Math.max(0, max - 1)).trimEnd()}…` : normalized;
}

export function maskHostname(hostname: string): string {
  if (!hostname) return '--';
  const clean = hostname.trim();
  if (clean.length <= 2) return '••';
  return `${clean.slice(0, 2)}${'•'.repeat(Math.min(8, Math.max(4, clean.length - 2)))}`;
}

export function maskAccountName(account: string): string {
  if (!account) return '--';
  return `${account.slice(0, 1)}•••`;
}

export function maskIp(ip: string): string {
  if (!ip) return '--';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.');
    return `${parts[0]}.${parts[1]}.•.•`;
  }
  if (ip.includes(':')) return `${ip.slice(0, 4)}:••••`;
  return '••••';
}

/** Mask the Windows user-profile segment and configured keywords in an executable path. */
export function maskProcessPath(
  path: string,
  options: { maskAccount: boolean; redactKeywords: string[] },
): { text: string; masked: boolean } {
  if (!path) return { text: '--', masked: false };
  let text = path.replace(/\s+/g, ' ').trim();
  let masked = false;
  if (options.maskAccount) {
    const next = text.replace(/([\\/]Users[\\/])[^\\/]+/i, '$1•••');
    if (next !== text) {
      text = next;
      masked = true;
    }
  }
  if (options.redactKeywords.length) {
    const next = redactKeywords(text, options.redactKeywords);
    if (next !== text) {
      text = next;
      masked = true;
    }
  }
  return { text, masked };
}

export function clipboardKind(text: string): string {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) return 'URL';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return 'EMAIL';
  if (t.includes('\n') || /[{};=]/.test(t)) return 'CODE';
  if (/^\d+([.,]\d+)?$/.test(t)) return 'NUMBER';
  return 'TEXT';
}

export interface MaskedEvent {
  app: string;
  title: string;
  body: string;
  masked: boolean;
  hidden: boolean;
  keywordsApplied: boolean;
}

/**
 * Resolve what may be shown for an event. Blacklisted apps are dropped earlier;
 * this function applies masks, keyword redaction and the runtime stealth mode.
 */
export function resolveEventDisplay(
  ev: Pick<HudEvent, 'bucket' | 'app' | 'title' | 'body'>,
  privacy: PrivacyConfig,
  options: { stealth?: boolean; lang?: Language; clip?: boolean } = {},
): MaskedEvent {
  const lang = options.lang ?? 'zh';
  const t = createT(lang);
  let app = ev.app;
  let title = ev.title;
  let body = ev.body;
  let masked = false;
  let hidden = false;
  let keywordsApplied = false;
  const isMessage = MESSAGE_BUCKETS.has(ev.bucket);
  const isSystem = ev.bucket === 'system' || ev.bucket === 'reserve' || ev.bucket === 'media';

  if (isMessage) {
    const mode = options.stealth ? 'masked' : privacy.maskNotifications;
    if (ev.bucket === 'clipboard' && (privacy.maskClipboard || options.stealth)) {
      if (options.stealth) {
        title = t('clipboard_hidden_title');
        body = t('clipboard_hidden_body');
        hidden = true;
        masked = true;
      } else {
        const kind = ev.body.match(/^\[(URL|EMAIL|CODE|TEXT|NUMBER)\]/)?.[1] ?? clipboardKind(ev.body.replace(/^\[[A-Z]+\]\s*/, ''));
        title = t('clipboard_summary_title', { kind });
        body = maskPatterns(body.replace(/^\[[A-Z]+\]\s*/, ''), true);
        masked = true;
      }
    } else if (mode === 'masked') {
      title = t('event_from_app', { app });
      body = t('event_policy_hidden');
      masked = true;
      hidden = true;
    } else if (mode === 'partial') {
      const before = `${title}|${body}`;
      title = clipText(maskPatterns(title), 38);
      body = clipText(maskPatterns(body), 66);
      masked = title + body !== before.replace(/\|/g, '');
    }
  } else if (!isSystem) {
    if (options.stealth) {
      title = t('activity_hidden_title');
      body = t('event_policy_hidden');
      masked = true;
      hidden = true;
    } else if (privacy.maskNotifications !== 'full') {
      const before = title + body;
      title = clipText(maskPatterns(title), 44);
      body = clipText(maskPatterns(body), 84);
      masked = title + body !== before.replace(/\s+/g, ' ').trim().replace(/…$/, '');
    }
  }

  if (privacy.redactKeywords.length && !hidden) {
    const nextTitle = redactKeywords(title, privacy.redactKeywords);
    const nextBody = redactKeywords(body, privacy.redactKeywords);
    if (nextTitle !== title || nextBody !== body) {
      masked = true;
      keywordsApplied = true;
    }
    title = nextTitle;
    body = nextBody;
  }
  if (privacy.redactKeywords.length && hidden) {
    // Nothing visible to redact, but keep the flag for the UI.
  }
  return { app, title, body, masked, hidden, keywordsApplied };
}

/** The text copied to the clipboard is always the masked representation. */
export function maskedCopyText(ev: HudEvent, privacy: PrivacyConfig, stealth: boolean, lang: Language): string {
  const d = resolveEventDisplay(ev, privacy, { stealth, lang });
  if (d.hidden) return `${ev.app} · ${d.title}`;
  return `[${ev.app}] ${d.title}${d.body ? ` — ${d.body}` : ''}`;
}

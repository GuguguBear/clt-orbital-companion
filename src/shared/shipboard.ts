/**
 * SHIPBOARD — the original shipboard-terminal skin family.
 *
 * The design language is inspired by hard-SF operator consoles (industrial
 * multi-function displays, faction-coded palettes, physical annunciators and
 * a GUI + command-line hybrid). It is deliberately NOT a reproduction of any
 * existing production's artwork, logos, typefaces or screen layouts.
 *
 * This module is the single source of truth for the three ship series.
 * The HUD and Studio map these tokens onto their own CSS variables; the
 * standalone AI console mirrors the same values in ai/admin.css and a unit
 * test guards the mirrored values.
 */
import type { Palette, ThemeId } from './types';

export const SHIP_THEME_IDS = ['oxide', 'harbour', 'drift'] as const;
export type ShipThemeId = (typeof SHIP_THEME_IDS)[number];
export const SKIN_IDS = ['orbital', 'shipboard'] as const;

export interface ShipTokens {
  /** Page / starfield base. */
  bg: string;
  /** Panel body. */
  panel: string;
  /** Raised panel / card. */
  panel2: string;
  /** Primary ink. */
  ink: string;
  muted: string;
  faint: string;
  /** Deep faction-colour band (title strips, rails). */
  identity: string;
  /** Bright faction accent for active states and selection. */
  identityBright: string;
  /** Instrument / chart colour (kept distinct from faction identity). */
  instrument: string;
  ok: string;
  warn: string;
  critical: string;
  line: string;
  lineStrong: string;
}

export interface ShipThemeSpec {
  id: ShipThemeId;
  code: 'OXIDE' | 'HARBOUR' | 'DRIFT';
  zh: string;
  en: string;
  noteZh: string;
  noteEn: string;
  palette: Palette;
  tokens: ShipTokens;
}

export const SHIPBOARD_THEMES: Record<ShipThemeId, ShipThemeSpec> = {
  oxide: {
    id: 'oxide',
    code: 'OXIDE',
    zh: '绛红舰系',
    en: 'CORVETTE',
    noteZh: '近黑舰体 · 绛红识别 · 青色仪表 · 绿色/琥珀状态',
    noteEn: 'Near-black hull · oxide-red identity · cyan instruments · green/amber status',
    palette: { primary: '#e8eff4', accent: '#d65a63', alert: '#ff6259' },
    tokens: {
      bg: '#05090f',
      panel: '#08141d',
      panel2: '#0d1d28',
      ink: '#e8eff4',
      muted: '#9caeb9',
      faint: '#5f727f',
      identity: '#7a2832',
      identityBright: '#d65a63',
      instrument: '#77d3e1',
      ok: '#6adfa9',
      warn: '#f0bf57',
      critical: '#ff6259',
      line: '#1c3943',
      lineStrong: '#2c5966',
    },
  },
  harbour: {
    id: 'harbour',
    code: 'HARBOUR',
    zh: '冷蓝旗舰',
    en: 'FLAGSHIP',
    noteZh: '冷蓝仪表 · 深蓝识别 · 琥珀警示 · 清晰大字',
    noteEn: 'Cool blue instruments · deep-blue identity · amber caution · larger readouts',
    palette: { primary: '#e4f1fb', accent: '#6fbbff', alert: '#ff6b5c' },
    tokens: {
      bg: '#030b14',
      panel: '#06131f',
      panel2: '#0a1c2b',
      ink: '#e4f1fb',
      muted: '#93a9ba',
      faint: '#5b7080',
      identity: '#1d4e75',
      identityBright: '#6fbbff',
      instrument: '#8fd3ff',
      ok: '#7adbb1',
      warn: '#ffb65a',
      critical: '#ff6b5c',
      line: '#173645',
      lineStrong: '#28566c',
    },
  },
  drift: {
    id: 'drift',
    code: 'DRIFT',
    zh: '橙棕货船',
    en: 'HAULER',
    noteZh: '煤黑底色 · Atari 橙识别 · CRT 绿状态 · 磨损货船感',
    noteEn: 'Soot black · Atari orange identity · CRT green status · worn hauler feel',
    palette: { primary: '#f0e5d3', accent: '#f08a2e', alert: '#ff6650' },
    tokens: {
      bg: '#0b0907',
      panel: '#15100b',
      panel2: '#1e1710',
      ink: '#f0e5d3',
      muted: '#b7a58f',
      faint: '#7a6a58',
      identity: '#8a4f1e',
      identityBright: '#f08a2e',
      instrument: '#d8b36c',
      ok: '#8fe3b0',
      warn: '#f2c14e',
      critical: '#ff6650',
      line: '#3b2d20',
      lineStrong: '#59452f',
    },
  },
};

export function isShipThemeId(value: unknown): value is ShipThemeId {
  return typeof value === 'string' && (SHIP_THEME_IDS as readonly string[]).includes(value);
}

export function isSkinId(value: unknown): value is 'orbital' | 'shipboard' {
  return value === 'orbital' || value === 'shipboard';
}

export const SHIPBOARD_PALETTES: Record<ShipThemeId, Palette> = {
  oxide: { ...SHIPBOARD_THEMES.oxide.palette },
  harbour: { ...SHIPBOARD_THEMES.harbour.palette },
  drift: { ...SHIPBOARD_THEMES.drift.palette },
};

/** App-level theme choices for the Studio chrome and the AI console header. */
export const APP_THEME_CHOICES: ReadonlyArray<{
  id: 'orbital' | ShipThemeId;
  code: string;
  zh: string;
  en: string;
}> = [
  { id: 'orbital', code: 'ORBITAL', zh: '经典银白', en: 'CLASSIC SILVER' },
  { id: 'oxide', code: 'OXIDE', zh: '绛红舰系', en: 'CORVETTE' },
  { id: 'harbour', code: 'HARBOUR', zh: '冷蓝旗舰', en: 'FLAGSHIP' },
  { id: 'drift', code: 'DRIFT', zh: '橙棕货船', en: 'HAULER' },
];

export type AppThemeChoice = 'orbital' | ShipThemeId;

export function isAppThemeChoice(value: unknown): value is AppThemeChoice {
  return value === 'orbital' || isShipThemeId(value);
}

/**
 * Resolve the concrete navy/ink/identity/instrument set. A SHIPBOARD skin paired
 * with a classic palette keeps the classic accent as its instrument colour while
 * using the shipboard semantic tokens for status and chrome.
 */
export function resolveShipboardTokens(theme: ThemeId, colors: Palette): ShipTokens {
  if (isShipThemeId(theme)) return SHIPBOARD_THEMES[theme].tokens;
  const base = SHIPBOARD_THEMES.oxide.tokens;
  return {
    ...base,
    ink: colors.primary,
    identity: '#1d2c36',
    identityBright: colors.accent,
    instrument: colors.accent,
    critical: colors.alert,
  };
}

const triplet = (hex: string): string => {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `${r}, ${g}, ${b}`;
};

/** CSS variables for the HUD runtime root. */
export function shipboardCssVars(theme: ThemeId, colors: Palette): Record<string, string> {
  const t = resolveShipboardTokens(theme, colors);
  return {
    '--clt-primary': t.ink,
    '--clt-primary-rgb': triplet(t.ink),
    '--clt-accent': t.instrument,
    '--clt-accent-rgb': triplet(t.instrument),
    '--clt-alert': t.critical,
    '--clt-alert-rgb': triplet(t.critical),
    '--clt-sb-bg': t.bg,
    '--clt-sb-bg-rgb': triplet(t.bg),
    '--clt-sb-panel': t.panel,
    '--clt-sb-panel-rgb': triplet(t.panel),
    '--clt-sb-panel-2': t.panel2,
    '--clt-sb-panel-2-rgb': triplet(t.panel2),
    '--clt-sb-ink': t.ink,
    '--clt-sb-ink-rgb': triplet(t.ink),
    '--clt-sb-muted': t.muted,
    '--clt-sb-muted-rgb': triplet(t.muted),
    '--clt-sb-faint': t.faint,
    '--clt-sb-identity': t.identity,
    '--clt-sb-identity-rgb': triplet(t.identity),
    '--clt-sb-identity-bright': t.identityBright,
    '--clt-sb-identity-bright-rgb': triplet(t.identityBright),
    '--clt-sb-instrument': t.instrument,
    '--clt-sb-instrument-rgb': triplet(t.instrument),
    '--clt-sb-ok': t.ok,
    '--clt-sb-ok-rgb': triplet(t.ok),
    '--clt-sb-warn': t.warn,
    '--clt-sb-warn-rgb': triplet(t.warn),
    '--clt-sb-critical': t.critical,
    '--clt-sb-critical-rgb': triplet(t.critical),
    '--clt-sb-line': t.line,
    '--clt-sb-line-rgb': triplet(t.line),
    '--clt-sb-line-strong': t.lineStrong,
  };
}

/** CSS variables for the Studio application chrome (independent from HUD config). */
export function studioShipboardStyle(choice: 'orbital' | ShipThemeId): Record<string, string> {
  if (choice === 'orbital') return {};
  const t = SHIPBOARD_THEMES[choice].tokens;
  const ink = triplet(t.ink);
  const accent = triplet(t.instrument);
  const alert = triplet(t.critical);
  const ok = triplet(t.ok);
  return {
    '--st-bg': t.bg,
    '--st-surface': t.panel,
    '--st-surface-2': t.panel2,
    '--st-text': t.ink,
    '--st-text-rgb': ink,
    '--st-dim': `rgba(${ink}, 0.68)`,
    '--st-faint': `rgba(${ink}, 0.42)`,
    '--st-line': `rgba(${ink}, 0.11)`,
    '--st-line-strong': `rgba(${ink}, 0.2)`,
    '--st-accent': t.instrument,
    '--st-accent-rgb': accent,
    '--st-alert': t.critical,
    '--st-alert-rgb': alert,
    '--st-amber': t.warn,
    '--st-ok': t.ok,
    '--st-ok-rgb': ok,
    '--st-sb-bg': t.bg,
    '--st-sb-bg-rgb': triplet(t.bg),
    '--st-sb-panel': t.panel,
    '--st-sb-panel-rgb': triplet(t.panel),
    '--st-sb-panel-2': t.panel2,
    '--st-sb-panel-2-rgb': triplet(t.panel2),
    '--st-sb-ink': t.ink,
    '--st-sb-ink-rgb': ink,
    '--st-sb-identity': t.identity,
    '--st-sb-identity-rgb': triplet(t.identity),
    '--st-sb-identity-bright': t.identityBright,
    '--st-sb-identity-bright-rgb': triplet(t.identityBright),
    '--st-sb-instrument': t.instrument,
    '--st-sb-instrument-rgb': accent,
    '--st-sb-ok': t.ok,
    '--st-sb-ok-rgb': ok,
    '--st-sb-warn': t.warn,
    '--st-sb-warn-rgb': triplet(t.warn),
    '--st-sb-critical': t.critical,
    '--st-sb-critical-rgb': alert,
    '--st-sb-line': t.line,
    '--st-sb-line-strong': t.lineStrong,
  };
}

export const STUDIO_SKIN_KEY = 'cltOrbitalStudio.v1.skin';
export const AI_CONSOLE_SKIN_KEY = 'clt.ai.skin';

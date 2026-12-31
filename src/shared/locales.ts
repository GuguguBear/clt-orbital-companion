import type { Language } from './types';
import localeEnSource from '../locales/source.en.json';
import localeDe from '../locales/de.json';
import localeEs from '../locales/es.json';
import localeFr from '../locales/fr.json';
import localeJa from '../locales/ja.json';
import localeKo from '../locales/ko.json';
import localePl from '../locales/pl.json';
import localePt from '../locales/pt.json';
import localeRu from '../locales/ru.json';
import localeTr from '../locales/tr.json';
import localeZhTw from '../locales/zh-tw.json';

/** Shape shared by every translated locale package. */
export interface LocalePack {
  ui: Record<string, string>;
  metrics: Record<string, { label: string; hint: string }>;
  buckets: Record<string, string>;
  slots: Record<string, [string, string]>;
  architectures: Record<string, string>;
  we: Record<string, string>;
  sim: Record<string, [string, string, string]>;
}

export const LOCALE_SOURCE = localeEnSource as unknown as LocalePack;

/**
 * Order follows Wallpaper Engine's official translation guide (Steam's twelve
 * most-used languages), with English first and Simplified Chinese next.
 */
export const SUPPORTED_LANGUAGES: readonly Language[] = [
  'en',
  'zh',
  'ru',
  'es',
  'pt',
  'de',
  'ja',
  'fr',
  'pl',
  'ko',
  'tr',
  'zh-tw',
];

export interface LanguageMeta {
  id: Language;
  nativeName: string;
  englishName: string;
  bcp47: string;
  /** Language code reported by WE for this language. */
  weCode: string;
}

export const LANGUAGE_META: readonly LanguageMeta[] = [
  { id: 'en', nativeName: 'English', englishName: 'English', bcp47: 'en-US', weCode: 'en-us' },
  { id: 'zh', nativeName: '简体中文', englishName: 'Simplified Chinese', bcp47: 'zh-CN', weCode: 'zh-chs' },
  { id: 'ru', nativeName: 'Русский', englishName: 'Russian', bcp47: 'ru-RU', weCode: 'ru-ru' },
  { id: 'es', nativeName: 'Español', englishName: 'Spanish', bcp47: 'es-ES', weCode: 'es-es' },
  { id: 'pt', nativeName: 'Português', englishName: 'Portuguese', bcp47: 'pt-BR', weCode: 'pt-br' },
  { id: 'de', nativeName: 'Deutsch', englishName: 'German', bcp47: 'de-DE', weCode: 'de-de' },
  { id: 'ja', nativeName: '日本語', englishName: 'Japanese', bcp47: 'ja-JP', weCode: 'ja-jp' },
  { id: 'fr', nativeName: 'Français', englishName: 'French', bcp47: 'fr-FR', weCode: 'fr-fr' },
  { id: 'pl', nativeName: 'Polski', englishName: 'Polish', bcp47: 'pl-PL', weCode: 'pl-pl' },
  { id: 'ko', nativeName: '한국어', englishName: 'Korean', bcp47: 'ko-KR', weCode: 'ko-kr' },
  { id: 'tr', nativeName: 'Türkçe', englishName: 'Turkish', bcp47: 'tr-TR', weCode: 'tr-tr' },
  { id: 'zh-tw', nativeName: '繁體中文', englishName: 'Traditional Chinese', bcp47: 'zh-TW', weCode: 'zh-cht' },
];

/**
 * Every WE localization block emitted into project.json. Regional variants that
 * share a translation (Spanish, Portuguese) are emitted under both codes.
 */
export const WE_LOCALE_VARIANTS: readonly { code: string; lang: Language }[] = [
  { code: 'en-us', lang: 'en' },
  { code: 'zh-chs', lang: 'zh' },
  { code: 'ru-ru', lang: 'ru' },
  { code: 'es-es', lang: 'es' },
  { code: 'es-419', lang: 'es' },
  { code: 'pt-br', lang: 'pt' },
  { code: 'pt-pt', lang: 'pt' },
  { code: 'de-de', lang: 'de' },
  { code: 'ja-jp', lang: 'ja' },
  { code: 'fr-fr', lang: 'fr' },
  { code: 'pl-pl', lang: 'pl' },
  { code: 'ko-kr', lang: 'ko' },
  { code: 'tr-tr', lang: 'tr' },
  { code: 'zh-cht', lang: 'zh-tw' },
];

export const WE_LOCALE_CODES: readonly string[] = WE_LOCALE_VARIANTS.map((v) => v.code);

/** Packages for languages whose source-of-truth strings are not in i18n.ts. */
export const TRANSLATED_LOCALES: Record<Exclude<Language, 'en' | 'zh'>, LocalePack> = {
  ru: localeRu as unknown as LocalePack,
  es: localeEs as unknown as LocalePack,
  pt: localePt as unknown as LocalePack,
  de: localeDe as unknown as LocalePack,
  ja: localeJa as unknown as LocalePack,
  fr: localeFr as unknown as LocalePack,
  pl: localePl as unknown as LocalePack,
  ko: localeKo as unknown as LocalePack,
  tr: localeTr as unknown as LocalePack,
  'zh-tw': localeZhTw as unknown as LocalePack,
};

export function getTranslatedPack(lang: Language): LocalePack | undefined {
  return lang === 'en' || lang === 'zh' ? undefined : TRANSLATED_LOCALES[lang];
}

export function languageMeta(lang: Language): LanguageMeta {
  return LANGUAGE_META.find((meta) => meta.id === lang) ?? LANGUAGE_META[0];
}

export function languageToBcp47(lang: Language): string {
  return languageMeta(lang).bcp47;
}

export function weLocaleForLanguage(lang: Language): string {
  return languageMeta(lang).weCode;
}

/**
 * Map WE/navigator locale codes to one of the supported languages. Unknown
 * languages intentionally fall back to English, as WE recommends.
 */
export function languageFromWe(code: unknown): Language {
  if (typeof code !== 'string') return 'en';
  const normalized = code.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return 'en';
  const exact = WE_LOCALE_VARIANTS.find((variant) => variant.code === normalized);
  if (exact) return exact.lang;
  if (normalized === 'zh' || normalized === 'zh-cn' || normalized === 'zh-sg' || normalized === 'zh-hans') return 'zh';
  if (normalized === 'zh-tw' || normalized === 'zh-hk' || normalized === 'zh-mo' || normalized === 'zh-hant') return 'zh-tw';
  if (normalized === 'zh-cht') return 'zh-tw';
  const base = normalized.split('-')[0];
  switch (base) {
    case 'zh':
      return /(?:hant|tw|hk|mo)/.test(normalized) ? 'zh-tw' : 'zh';
    case 'ru': return 'ru';
    case 'es': return 'es';
    case 'pt': return 'pt';
    case 'de': return 'de';
    case 'ja': return 'ja';
    case 'fr': return 'fr';
    case 'pl': return 'pl';
    case 'ko': return 'ko';
    case 'tr': return 'tr';
    case 'en': return 'en';
    default: return 'en';
  }
}

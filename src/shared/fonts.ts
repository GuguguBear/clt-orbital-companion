import type { Language } from './types';

/**
 * System-font fallbacks appended to the bundled Latin display/mono faces.
 * Script-specific fallbacks are chosen by the active HUD language so Han
 * characters use the right regional glyph forms while Cyrillic, Polish,
 * Turkish and other Latin-Extended text stays on Segoe UI.
 * No font here is downloaded; every family is locally installed or a generic.
 */
function scriptFallbacks(lang: Language): string[] {
  switch (lang) {
    case 'zh':
      return ['Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', 'Noto Sans CJK SC'];
    case 'zh-tw':
      return ['Microsoft JhengHei UI', 'Microsoft YaHei UI', 'PingFang TC', 'Noto Sans TC', 'Noto Sans CJK TC'];
    case 'ja':
      return ['Yu Gothic UI', 'Hiragino Sans', 'Noto Sans JP', 'Noto Sans CJK JP'];
    case 'ko':
      return ['Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR'];
    default:
      return ['Segoe UI', 'Noto Sans', 'Tahoma', 'Microsoft YaHei UI', 'Yu Gothic UI', 'Malgun Gothic'];
  }
}

function quoted(families: string[]): string {
  return families.map((family) => `"${family}"`).join(', ');
}

/** CSS font-family value for HUD display text. */
export function hudDisplayFontStack(lang: Language, chosen: string): string {
  const script = lang === 'en' || !['zh', 'zh-tw', 'ja', 'ko'].includes(lang)
    ? ['Segoe UI', 'Noto Sans', 'Tahoma', 'Microsoft YaHei UI', 'Yu Gothic UI', 'Malgun Gothic']
    : scriptFallbacks(lang);
  return `"${chosen}", "Rajdhani", ${quoted(script)}, sans-serif`;
}

/** CSS/Canvas font-family value for HUD numeric and label monospace text. */
export function hudMonoFontStack(lang: Language, chosen: string): string {
  const script = lang === 'en' || !['zh', 'zh-tw', 'ja', 'ko'].includes(lang)
    ? ['Cascadia Mono', 'Consolas', 'Segoe UI', 'Noto Sans Mono', 'Microsoft YaHei UI', 'Yu Gothic UI', 'Malgun Gothic']
    : ['Cascadia Mono', 'Consolas', ...scriptFallbacks(lang)];
  return `"${chosen}", "JetBrains Mono", ${quoted(script)}, monospace`;
}

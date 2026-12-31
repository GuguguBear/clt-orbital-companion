export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  return {
    r: parseInt(full.slice(0, 2), 16) || 0,
    g: parseInt(full.slice(2, 4), 16) || 0,
    b: parseInt(full.slice(4, 6), 16) || 0,
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export function mixHex(a: string, b: string, amount: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const t = Math.max(0, Math.min(1, amount));
  return rgbToHex({
    r: ca.r + (cb.r - ca.r) * t,
    g: ca.g + (cb.g - ca.g) * t,
    b: ca.b + (cb.b - ca.b) * t,
  });
}

/** Wallpaper Engine color properties: "0.92 0.94 0.96" (0..1 floats). */
export function weColorToHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return fallback;
  // Round to the nearest 8-bit channel: our generated values are channel/255 with 4 decimals.
  // (The WE docs suggest Math.ceil, which would turn 0.9608*255 = 245.004 into 246.)
  const to255 = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 255);
  return rgbToHex({ r: to255(parts[0]), g: to255(parts[1]), b: to255(parts[2]) });
}

export function hexToWeColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  const f = (v: number) => (v / 255).toFixed(4).replace(/0+$/, '').replace(/\.$/, '') || '0';
  return `${f(r)} ${f(g)} ${f(b)}`;
}

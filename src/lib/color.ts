/** Colour strings: "#RRGGBB", "#RRGGBBAA" and "rgb()/rgba()" in, the same out. */

type Rgba = [number, number, number, number];

export function parseColor(color: string | undefined | null): Rgba | null {
  if (!color) return null;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim());
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = parseInt(h.slice(0, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
  }
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/.exec(color);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

export function toHex(color: string): string {
  const c = parseColor(color);
  if (!c) return '#2962FF';
  return `#${[c[0], c[1], c[2]].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/** 0..1 */
export function alphaOf(color: string): number {
  return parseColor(color)?.[3] ?? 1;
}

/** The colour with a new opacity: hex when opaque, rgba() otherwise. */
export function withOpacity(color: string, alpha: number): string {
  const c = parseColor(color);
  if (!c) return color;
  const a = Math.max(0, Math.min(1, Math.round(alpha * 100) / 100));
  if (a >= 1) return toHex(color);
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${a})`;
}

/** The colour without its transparency (legend text, axis label background). */
export function opaque(color: string): string {
  const c = parseColor(color);
  return c ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : color;
}

/** The colour with this opacity as rgba(), whatever its own was (series fills; `withOpacity` rounds and may return hex). */
export function withAlpha(color: string, alpha: number): string {
  const c = parseColor(color);
  return c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})` : color;
}

/** Black or white, whichever reads on the colour (the text of an axis label). */
export function contrast(color: string): string {
  const c = parseColor(color);
  if (!c) return '#FFFFFF';
  return (c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000 > 160 ? '#000000' : '#FFFFFF';
}

export function sameRgb(a: string, b: string): boolean {
  return toHex(a) === toHex(b);
}

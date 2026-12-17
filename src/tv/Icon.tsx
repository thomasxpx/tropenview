import React from 'react';
import { TV_ICONS, TvIconName } from './icons';

/**
 * TradingView's own SVG icons (harvested into ref/tv/icons.json, generated into
 * ./icons.ts), drawn inline so they take the button's text colour.
 */

/** Icons the kit lacks or captured wrongly, drawn to the same grid. */
const EXTRA = {
  starFilled:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M9 1l2.35 4.76 5.26.77-3.8 3.7.9 5.24L9 13l-4.7 2.47.9-5.24-3.8-3.7 5.25-.77L9 1z"></path></svg>',
  chevronDown:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M3.92 7.83 9 12.29l5.08-4.46-1-1.13L9 10.29l-4.09-3.6-.99 1.14Z"></path></svg>',
  chevronRight:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M7.83 3.92 12.28 9l-4.45 5.08-1.13-1L10.29 9l-3.6-4.09 1.14-.99Z"></path></svg>',
  chevronLeft:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M10.17 3.92 5.72 9l4.45 5.08 1.13-1L7.71 9l3.6-4.09-1.14-.99Z"></path></svg>',
  closeDialog:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path stroke="currentColor" stroke-width="1.2" d="m1.5 1.5 15 15m0-15-15 15"></path></svg>',
  clear:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M9 2a7 7 0 1 0 0 14A7 7 0 0 0 9 2Zm3.24 9.3-.94.94L9 9.94l-2.3 2.3-.94-.94L8.06 9l-2.3-2.3.94-.94L9 8.06l2.3-2.3.94.94L9.94 9l2.3 2.3Z"></path></svg>',
  searchSmall:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><path stroke="currentColor" d="M17.4 17.5a7 7 0 1 0-4.9 2c1.9 0 3.64-.76 4.9-2zm0 0l5.1 5"></path></svg>',
  scrollLeft:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M10.17 3.92 5.72 9l4.45 5.08 1.13-1L7.71 9l3.6-4.09-1.14-.99Z"></path></svg>',
  lockClosed:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><path fill="currentColor" d="M14 4a4 4 0 0 1 4 4v3h1.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 6 20.500v-7A2.5 2.5 0 0 1 8.5 11H10V8a4 4 0 0 1 4-4Zm-5.5 8A1.5 1.5 0 0 0 7 13.5v7A1.5 1.5 0 0 0 8.500 22h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5h-11ZM14 15a1 1 0 0 1 1 1v2a1 1 0 0 1-2 0v-2a1 1 0 0 1 1-1Zm0-10a3 3 0 0 0-3 3v3h6V8a3 3 0 0 0-3-3Z"></path></svg>',
  eyeBig:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M5 14c1.9-4.2 5.4-6.5 9-6.5s7.1 2.3 9 6.5c-1.9 4.200-5.4 6.5-9 6.500S6.900 18.200 5 14Zm9-7.5C9.900 6.500 6 9.200 3.900 13.800l-.1.2.1.2c2.100 4.600 6 7.300 10.100 7.300s8-2.700 10.100-7.300l.1-.2-.1-.2C22 9.200 18.100 6.500 14 6.500Zm0 10a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Zm0 1a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7Z"></path></svg>',
  autoA:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M8.3 4h1.4l3.6 10h-1.4l-.9-2.600H6.900L6 14H4.700L8.300 4Zm-1 6.200h3.300L9 5.600l-1.700 4.600Z"></path></svg>',
  logL:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M6.500 4h1.300v8.800H12V14H6.500V4Z"></path></svg>',
  // TradingView's "Chart snapshot" menu icons (23454 module 795229: 569125, 761576, 118868, 147221, 628428).
  snapshotDownload:
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" fill="none"><path stroke="currentColor" d="M6.5 16v4.5a1 1 0 001 1h14a1 1 0 001-1V16M14.5 5V17m-4-3.5l4 4l4-4"/></svg>',
  snapshotCopy:
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><g fill="none" fill-rule="evenodd" stroke="currentColor"><path d="M13.111 18.5H10.5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-8.389z"/><path d="M18.5 20v1.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1H8"/></g></svg>',
  snapshotLink:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><path stroke="currentColor" d="M19 15l2.5-2.5c1-1 1.5-3.5-.5-5.5s-4.5-1.5-5.5-.5L13 9M10 12l-2.5 2.5c-1 1-1.5 3.5.5 5.5s4.5 1.5 5.5.5L16 18M17 11l-5 5"/></svg>',
  snapshotNewTab:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" d="M8.5 6A2.5 2.5 0 0 0 6 8.5v11A2.5 2.5 0 0 0 8.5 22h11a2.5 2.5 0 0 0 2.5-2.5v-3h-1v3c0 .83-.67 1.5-1.5 1.5h-11A1.5 1.5 0 0 1 7 19.5v-11C7 7.670 7.670 7 8.5 7h3V6h-3zm7 1h4.8l-7.49 7.48.71.7L21 7.72v4.79h1V6h-6.5v1z"/></svg>',
  snapshotPost:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" d="M19.75 5h3.07l-6.7 7.62L24 23h-6.17l-4.84-6.3L7.46 23H4.4l7.17-8.16L4 5h6.33l4.37 5.75L19.75 5Zm-1.240 16h1.7L9.54 7H7.7l10.8 14Z"/></svg>',
} as const;

export type IconName = TvIconName | keyof typeof EXTRA;

const SIZE_CACHE = new Map<string, number>();
const HTML_CACHE = new Map<string, string>();

function source(name: IconName): string {
  if (name in EXTRA) return EXTRA[name as keyof typeof EXTRA];
  return TV_ICONS[name as TvIconName] ?? '';
}

function html(name: IconName): string {
  const hit = HTML_CACHE.get(name);
  if (hit !== undefined) return hit;
  // Clip paths and masks lost their ids when the icons were harvested: drop the dangling references.
  const out = source(name).replace(/\s(clip-path|mask)="url\([^"]*\)"/g, '');
  HTML_CACHE.set(name, out);
  return out;
}

function intrinsic(name: IconName): number {
  const hit = SIZE_CACHE.get(name);
  if (hit !== undefined) return hit;
  const svg = source(name);
  const m = /<svg[^>]*\swidth="(\d+(?:\.\d+)?)"/.exec(svg) ?? /viewbox="[\d.-]+ [\d.-]+ ([\d.]+)/i.exec(svg);
  const size = m ? Number(m[1]) : 18;
  SIZE_CACHE.set(name, size);
  return size;
}

interface TvIconProps {
  name: IconName;
  /** Width in px (the icon keeps its aspect ratio); default is the icon's own size. */
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const TvIcon: React.FC<TvIconProps> = ({ name, size, className, style }) => {
  const svg = source(name);
  const w = size ?? intrinsic(name);
  const ratio = /<svg[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/.exec(svg);
  const h = ratio ? (w * Number(ratio[2])) / Number(ratio[1]) : w;
  return (
    <span
      className={className ? `tv-icon ${className}` : 'tv-icon'}
      style={{ width: w, height: h, ...style }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: html(name) }}
    />
  );
};

import React from 'react';
import { IconName, TvIcon } from './Icon';
import { AUTH_ICONS } from './authIcons';
import { TOOL_NAMES } from '../chart/drawings/types';

/**
 * Icons of the drawing tools in the left toolbar's flyouts, the floating
 * drawing toolbar and the object tree.
 *
 * The group icons come from the anonymous kit (ref/tv/icons.json), every
 * other tool and the drawing chrome from the logged-in capture
 * (ref/tv/auth/icons-auth.json, generated into ./authIcons.ts). The paths in
 * BODY are OpenView's own and only fill the few gaps (the cursor arrow, whose
 * capture shares its key with the Arrow tool, and states TradingView has no
 * separate icon for).
 */

const KIT: Record<string, IconName> = {
  cross: 'toolCross',
  trendLine: 'toolTrend',
  fibRetracement: 'toolFib',
  xabcd: 'toolPattern',
  longPosition: 'toolPosition',
  brush: 'toolBrush',
  text: 'toolText',
  measure: 'toolMeasure',
};

const L = (d: string, extra = ''): string => `<path d="${d}"${extra}/>`;
const D = (d: string): string => L(d, ' stroke-dasharray="2 2"');
const F = (d: string): string => `<path d="${d}" fill="currentColor" stroke="none"/>`;
const C = (x: number, y: number): string => `<circle cx="${x}" cy="${y}" r="2"/>`;
const T = (x: number, y: number, text: string, size = 8): string =>
  `<text x="${x}" y="${y}" font-size="${size}" font-family="Arial, sans-serif" font-weight="700" fill="currentColor" stroke="none" text-anchor="middle">${text}</text>`;

const ZIGZAG = 'M4.5 21.5 9 9.5 13.5 17 18.5 6.5 23.5 14';

const BODY: Record<string, string> = {
  // Cursors
  dot: F('M14.5 12a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z'),
  arrowCursor: L('M9.5 5.5v15.6l4.2-3.7 2.7 6.1 2.3-1-2.7-6.1 5.5-.4L9.5 5.5Z', ' stroke-linejoin="round"'),
  demonstration: L('M14.5 4.500v3M14.5 20.5v3M4.500 14h3M21.5 14h3M7.500 7l2 2M19.5 19l2 2M21.5 7l-2 2M9.500 19l-2 2') + C(14.5, 14),
  eraser: L('M16.2 5.500 22.5 11.8 12.3 22H8.700l-3.200-3.200a1 1 0 0 1 0-1.400L16.200 5.500ZM10.500 11.2l6.300 6.300M8 22.500h15.500', ' stroke-linejoin="round"'),
  // Lines
  ray: C(6.5, 21.5) + C(15.5, 12.5) + L('M8 20 14 14M17 11 24.500 3.500'),
  infoLine: C(5.5, 22.5) + C(22.5, 5.5) + L('M7 21 21 7') + L('M20.5 17.500v6') + F('M20 14h1v1.500h-1z'),
  extendedLine: C(9.5, 18.5) + C(18.5, 9.5) + L('M3.500 24.500 8 20M11 17l6-6M20 8l4.500-4.500'),
  trendAngle: C(5.5, 21.5) + L('M7 20 21.500 5.500') + L('M8 21.500h16', ' stroke-dasharray="1 2"') + L('M15 21.500a9.500 9.500 0 0 0-2.800-6.700'),
  hLine: C(14.5, 14.5) + L('M3 14.500h9.500M16.500 14.500H26'),
  hRay: C(6.5, 14.5) + L('M8.500 14.500H26'),
  vLine: C(14.5, 14.5) + L('M14.500 3v9.500M14.500 16.500V26'),
  crossLine: C(14.5, 14.5) + L('M3 14.500h9.500M16.500 14.500H26M14.500 3v9.500M14.500 16.500V26'),
  parallelChannel: C(7.5, 22.5) + C(22.5, 12.5) + C(11.5, 10.5) + L('M9.200 21.400 20.800 13.600M4 15.500 9.800 11.600M13.200 9.400 19 5.500'),
  regressionTrend: C(6.5, 19.5) + C(21.5, 9.5) + L('M8.200 18.400 19.800 10.600') + D('M5 13.500 20 3.500M8 25.500 23 15.500'),
  flatTopBottom: C(5.5, 8.5) + C(22.5, 8.5) + C(22.5, 20.5) + L('M7.500 8.500h13M5 16.500 20.600 20.100'),
  disjointChannel: C(5.5, 6.5) + C(22.5, 10.5) + C(5.5, 22.5) + L('M7.400 7 20.600 10M7.400 22 23 18.300'),
  pitchfork: C(4.5, 23.5) + C(9.5, 11.5) + C(16.5, 18.5) + L('M6 22 24 4M10.900 13 15.100 17M10.900 10.100 18 3M17.900 17.100 25 10'),
  schiffPitchfork: C(5.5, 17.5) + C(9.5, 11.5) + C(16.5, 18.5) + L('M7.300 16.600 24 8M10.900 13 15.100 17M11.300 10.600 23 4.500M18.300 17.600 25 14'),
  modifiedSchiff: C(7.5, 20.5) + C(9.5, 11.5) + C(16.5, 18.5) + L('M9 19 24 6M10.900 13 15.100 17M11 10.200 19 3.500M18 17.200 25 11'),
  insidePitchfork: C(4.5, 23.5) + C(9.5, 11.5) + C(16.5, 18.5) + L('M6 22 12.500 15.500M10.900 13 15.100 17M13 15 24 4M10.900 10.100 18 3M17.900 17.100 25 10'),
  // Fibonacci and Gann
  fibExtension: C(4.5, 22.5) + C(11.5, 8.5) + C(17.5, 16.5) + L('M5.500 20.700 10.600 10.300M12.700 10.100 16.300 14.900') + L('M19.500 16.500H26M14 11.500h12M14 6.500h12'),
  fibChannel: C(5.5, 22.5) + C(20.5, 12.5) + L('M7.200 21.400 18.800 13.600M4 17.500 22 5.500M4 12.500 17.500 3.500M10 24.500 25 14.500'),
  fibTimeZone: L('M4.500 4v20M7.500 4v20M11.500 4v20M17.500 4v20M24.500 4v20') + L('M4.500 23.500h20', ' stroke-dasharray="1 2"'),
  fibFan: C(5.5, 21.5) + L('M7.500 21.500H25M7.300 20.600 25 12M7 20 22 5M6.200 19.600 13 4'),
  fibTime: C(4.5, 21.5) + C(11.5, 8.5) + L('M5.400 19.700 10.600 10.300') + L('M15.500 4v20M19.500 4v20M24.500 4v20'),
  fibCircles: `<circle cx="14" cy="14" r="10"/><circle cx="14" cy="14" r="6"/>` + C(14, 14),
  fibSpiral: L('M14 14a2 2 0 0 1 2 2 4 4 0 0 1-4 4 6 6 0 0 1-6-6 9 9 0 0 1 9-9 10 10 0 0 1 10 10'),
  fibArcs: C(14, 6.5) + L('M4 12a10 10 0 0 0 20 0M7.500 11.500a6.500 6.500 0 0 0 13 0') + L('M14 8.500V24', ' stroke-dasharray="1 2"'),
  fibWedge: C(5.5, 21.5) + L('M7.300 20.600 24 9M7.500 21.500H25M17 21.500a11 11 0 0 0-2-6.300M22 21.500a16 16 0 0 0-2.900-9.200'),
  pitchfan: C(4.5, 21.5) + C(12.5, 6.500) + C(15.5, 18.5) + L('M6.300 20.700 25 12M13.300 8.300 14.700 16.700M14.400 6 25 4M17.400 18 25 19.500'),
  gannBox: L('M5.500 5.500h17v17h-17zM5.500 11.500h17M5.500 16.500h17M11.500 5.500v17M16.500 5.500v17'),
  gannSquareFixed: L('M5.500 5.500h17v17h-17zM5.500 22.500l17-17M5.500 22.500l17-8.500M5.500 22.500l8.500-17'),
  gannSquare: L('M5.500 5.500h17v17h-17zM5.500 5.500l17 17M22.500 5.500l-17 17') + `<circle cx="14" cy="14" r="4.500"/>`,
  gannFan: C(5.5, 22.5) + L('M7 21 24 4M7.300 21.600 25 13M6.400 20.700 15 4M7.500 22.500H25M5.500 20.500V4'),
  // Patterns
  cypher: L(ZIGZAG) + C(4.5, 21.5) + C(23.5, 14),
  headShoulders: L('M3.500 20.500 7.500 13l3 5 3.500-12 3.500 12 3-5 4 7.500') + L('M5 18.500h18', ' stroke-dasharray="1 2"'),
  abcd: L('M5.500 21.500 11 8.500l6 9 5.500-11') + T(5.5, 9, 'A', 7) + T(22.5, 23, 'D', 7),
  trianglePattern: L('M4.500 6.500 23.500 13M4.500 22.500l19-6') + L('M6 8 10 20l4-10 4 7 3-4.500'),
  threeDrives: L('M4.500 21.500 8 13l3 4 3.500-8 3 4L21 6l2.500 3.500') + C(8, 13) + C(14.5, 9) + C(21, 6),
  elliottImpulse: L(ZIGZAG) + T(9, 7, '1', 7) + T(18.5, 5, '3', 7),
  elliottCorrection: L('M4.500 8.500 11 20.500l6-9 6.500 11') + T(11, 26, 'A', 7) + T(17, 9, 'B', 7),
  elliottTriangle: L('M4.500 5.500 9 21l4.500-12 4 8.500 3-5 3 2.500') + L('M4 4.500 24.500 12M8 23l16.500-7', ' stroke-dasharray="1 2"'),
  elliottDouble: L('M4.500 8.500 11 20.500l6-9 6.500 11') + T(11, 26, 'W', 7) + T(17, 9, 'X', 7),
  elliottTriple: L('M3.500 7.500 8 19.500l4-8 4 10 4-8 4 9') + T(8, 25, 'W', 6) + T(20, 11, 'X', 6),
  cyclicLines: L('M5.500 4v20M11.500 4v20M17.500 4v20M23.500 4v20') + C(5.5, 14) + C(11.5, 14),
  timeCycles: L('M3 20.500a5.500 5.500 0 0 1 11 0a5.500 5.500 0 0 1 11 0') + L('M3 20.500h22', ' stroke-dasharray="1 2"'),
  sineLine: L('M3 14c2.500-9 5-9 7.500 0s5 9 7.500 0 5-9 7.500 0') + C(10.5, 14),
  // Forecasting and measurement
  shortPosition: L('M8 22.500h17M5 10.500h20M5 17.500h20M14 13v4') + C(5.5, 22.5) + C(5.5, 5.5) + L('M8 5.500h17'),
  forecast: C(5.5, 20.5) + C(13.5, 12.5) + L('M7 19 12 14') + D('M15.500 11 23 4.500') + L('M19 4.500h4v4'),
  barsPattern: L('M6.500 9v12M4.500 12h2M6.500 18h2M12.500 6v11M10.500 9h2M12.500 14h2M18.500 10v12M16.500 13h2M18.500 19h2M23.500 5v9'),
  ghostFeed: L('M6.500 10v10M5 12.500h3v5H5zM12.500 7v10M11 9.500h3v5h-3z') + D('M18.500 9v10M17 11.500h3v5h-3zM24.500 6v10'),
  projection: C(5.5, 21.5) + L('M7.500 21.500H25M6.500 19.700 13 5') + L('M22 21.500a16 16 0 0 0-10.400-15'),
  anchoredVwap: L('M5.500 4v20') + L('M5.500 18c4 0 5-9 9-9s5 5 10 1') + C(5.5, 18),
  frvp: L('M5.500 4v20M22.500 4v20') + F('M7 7h9v2H7zM7 11h13v2H7zM7 15h6v2H7zM7 19h10v2H7z'),
  anchoredVolumeProfile: L('M5.500 4v20') + F('M7 7h9v2H7zM7 11h14v2H7zM7 15h7v2H7zM7 19h11v2H7z') + C(5.5, 24),
  priceRange: L('M4 5.500h20M4 22.500h20M14.500 8v12M11.500 11 14.500 8l3 3M11.500 17l3 3 3-3'),
  dateRange: L('M5.500 4v20M22.500 4v20M8 14.500h12M11 11.500 8 14.500l3 3M17 11.500l3 3-3 3'),
  datePriceRange: L('M4.500 4.500h19v19h-19zM14.500 7.500v13M12 10 14.500 7.500 17 10M12 18l2.500 2.500L17 18M7.500 14.500h13M10 12 7.500 14.500 10 17M18 12l2.500 2.500L18 17'),
  // Shapes
  highlighter: L('M17.500 4.500 23.500 10.500 12 22H6v-6L17.500 4.500ZM14.500 7.500l6 6M4 25.500h20', ' stroke-linejoin="round"'),
  arrowMarker: L('M5 23 16 12l-3-3L24 4l-5 11-3-3L5 23Z', ' stroke-linejoin="round"'),
  arrow: L('M5 23 23 5M14 5h9v9'),
  arrowUp: L('M14 4.500 22 13.500h-5v10h-6v-10H6L14 4.500Z', ' stroke-linejoin="round"'),
  arrowDown: L('M14 23.500 22 14.500h-5v-10h-6v10H6L14 23.500Z', ' stroke-linejoin="round"'),
  rectangle: L('M7.500 6.500h15v13M20.500 21.500h-15v-13') + C(5.5, 6.5) + C(22.5, 21.5),
  rotatedRectangle: L('M8 15.700 15.700 8M17.800 10 22 14.200 14.200 22 6 13.800') + C(6.5, 16.5) + C(16.5, 6.5),
  path: C(5.5, 21.5) + C(11.5, 9.5) + C(17.5, 17.5) + L('M6.400 19.700 10.600 11.300M12.700 11.100 16.300 15.900M18.600 15.800 23.500 7.500M19.500 7l4.200.300L24 11.500'),
  circle: `<circle cx="14" cy="14" r="9.500"/>` + C(14, 14) + L('M16 14h5.500'),
  ellipse: `<ellipse cx="14" cy="14" rx="10.500" ry="6.500"/>` + C(3.5, 14) + C(24.5, 14),
  polyline: C(5.5, 20.5) + C(10.5, 7.5) + C(21.5, 9.5) + C(19.5, 21.5) + L('M6.200 18.600 9.800 9.400M12.500 7.900 19.500 9.100M21.200 11.500 19.800 19.500M17.500 21.400 7.500 20.600'),
  triangle: C(14, 5.5) + C(5.5, 21.5) + C(22.5, 21.5) + L('M13 7.300 6.500 19.700M15 7.300l6.500 12.400M7.500 21.500h13'),
  arc: C(4.5, 20.5) + C(23.5, 20.5) + L('M5 18.500a9.500 9.500 0 0 1 18 0'),
  curve: C(4.5, 21.5) + C(23.5, 6.5) + L('M6.500 21.500c9 0 15-4 15.800-13'),
  doubleCurve: C(4.5, 20.5) + C(23.5, 7.5) + L('M5.300 18.600C8 8 12 8 14 14s6 6 8.700-4.600'),
  // Text and notes
  anchoredText: L('M10.500 6.500v13M6 6.500h9M8.500 19.500h4') + L('M19.500 13v10M16 20a3.500 3.500 0 0 0 7 0M17.500 15.500h4') + `<circle cx="19.500" cy="11" r="1.500"/>`,
  note: L('M6.500 5.500h15v12l-5 5h-10zM16.500 22v-4.500h5M9.500 10.500h9M9.500 14.500h6', ' stroke-linejoin="round"'),
  priceNote: C(5.5, 21.5) + L('M7 20 12.500 14.500') + L('M11.500 6.500h13v8h-13z') + L('M14.500 10.500h7'),
  pin: L('M14 24.500s-7.500-7.300-7.500-12.500a7.500 7.500 0 0 1 15 0c0 5.200-7.500 12.500-7.500 12.500Z', ' stroke-linejoin="round"') + `<circle cx="14" cy="12" r="2.500"/>`,
  table: L('M4.500 6.500h19v15h-19zM4.500 11.500h19M4.500 16.500h19M11.500 6.500v15M17.500 6.500v15'),
  callout: L('M5.500 5.500h17v11h-9l-5 5v-5h-3z', ' stroke-linejoin="round"') + L('M9 9.500h10M9 12.500h6'),
  comment: L('M14 5.500c5.200 0 9.500 3.400 9.500 7.500s-4.300 7.500-9.500 7.500c-1 0-2-.100-2.900-.400L6 22.500l1.200-4.200C5.500 17 4.500 15.100 4.500 13c0-4.100 4.300-7.500 9.500-7.500Z', ' stroke-linejoin="round"'),
  priceLabel: L('M9.500 5.500h14v10h-10l-5 5v-5z', ' stroke-linejoin="round"') + L('M13 10.500h7'),
  signpost: L('M14.500 12.500v12M6.500 4.500h13l3 4-3 4h-13z', ' stroke-linejoin="round"'),
  flagMark: L('M7.500 4v21M7.500 5.500h13l-3 4.500 3 4.500h-13', ' stroke-linejoin="round"'),
  image: L('M4.500 6.500h19v15h-19zM4.500 18.500l5.500-5.500 4 4 3-3 6.500 6') + `<circle cx="17.500" cy="10.500" r="1.500"/>`,
  post: L('M6.500 4.500h15v19h-15zM9.500 9.500h9M9.500 13.500h9M9.500 17.500h5'),
  idea: L('M10.500 20.500h7M11.500 23.500h5M10 17.500c-2-1.500-3.500-3.700-3.500-6.500a7.500 7.500 0 0 1 15 0c0 2.800-1.500 5-3.500 6.500Z', ' stroke-linejoin="round"'),
  emoji: '',
  // Floating toolbar and menus
  layers: L('M14 5.500 23.500 10.500 14 15.500 4.500 10.500 14 5.500ZM4.500 15l9.500 5 9.500-5', ' stroke-linejoin="round"'),
  dragHandle: F('M10 7h2v2h-2zM10 13h2v2h-2zM10 19h2v2h-2zM16 7h2v2h-2zM16 13h2v2h-2zM16 19h2v2h-2z'),
  pencil: L('M7.500 17.500 17.500 7.500l3 3-10 10h-3zM15.500 9.500l3 3', ' stroke-linejoin="round"'),
  bucket: L('M12.500 6.500 20 14l-6 6a2 2 0 0 1-2.800 0L6.500 15.300a2 2 0 0 1 0-2.800ZM10.500 4.500l3.500 3.500M6.500 14.500h13', ' stroke-linejoin="round"') + F('M22.500 16.500s1.500 2.200 1.500 3.300a1.500 1.500 0 0 1-3 0c0-1.100 1.500-3.300 1.500-3.300Z'),
  textColor: L('M9 19.500 14 6.500l5 13M10.700 15.500h6.600'),
  lineWidth: F('M6 8h16v1H6zM6 12.500h16v2H6zM6 18h16v3H6z'),
  lineStyle: L('M5 9.500h18') + L('M5 14.500h18', ' stroke-dasharray="4 3"') + L('M5 19.500h18', ' stroke-dasharray="1 2"'),
  lock: L('M9.500 12.500h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1ZM11 12.500V10a3 3 0 0 1 6 0v2.500M14 16v2'),
  unlock: L('M9.500 12.500h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1ZM11 12.500V9.500a3 3 0 0 1 5.800-1M14 16v2'),
  trash: L('M6 8.500h16M11.500 8.500v-2h5v2M8 8.500l1 13h10l1-13M12 12v6M16 12v6', ' stroke-linejoin="round"'),
  gear: L('M9 5.500h10l5 8.500-5 8.500H9L4 14l5-8.500Z', ' stroke-linejoin="round"') + `<circle cx="14" cy="14" r="3.500"/>`,
  clone: L('M10.500 10.500h11v11h-11zM7.500 17.500h-1v-11h11v1'),
  eye: L('M4 14c2.200-4.300 5.800-6.500 10-6.500S21.800 9.700 24 14c-2.200 4.300-5.800 6.500-10 6.500S6.200 18.300 4 14Z') + `<circle cx="14" cy="14" r="3"/>`,
  eyeOff: L('M4 14c2.200-4.300 5.800-6.500 10-6.500S21.800 9.700 24 14c-2.200 4.300-5.800 6.500-10 6.500S6.200 18.300 4 14ZM6 22 22 6') + `<circle cx="14" cy="14" r="3"/>`,
  dotsMore: F('M7 12.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3ZM14 12.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3ZM21 12.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3Z'),
  weakMagnet: L('M14 10a2 2 0 0 0-2 2v10.500H6.500V12a7.500 7.500 0 0 1 15 0v10.500H16V12a2 2 0 0 0-2-2ZM6.500 18.500H12M16 18.500h5.500'),
  strongMagnet: L('M14 10a2 2 0 0 0-2 2v10.500H6.500V12a7.500 7.500 0 0 1 15 0v10.500H16V12a2 2 0 0 0-2-2Z') + F('M6.500 18h5.500v4.500H6.500zM16 18h5.500v4.500H16z') + L('M4 5.500 6.500 8M24 5.500 21.500 8M14 2v3'),
};

/** Captured icons by OpenView name: cursors, magnets and the drawing chrome. */
const AUTH_KEY: Record<string, string> = {
  dot: 'Dot',
  arrowCursor: 'Arrow',
  demonstration: 'Demonstration',
  magic: 'Magic',
  eraser: 'Eraser',
  weakMagnet: 'Weak magnet',
  strongMagnet: 'Strong magnet',
  templates: 'drawing-toolbar/templates',
  pencil: 'drawing-toolbar/line-tool-color',
  textColor: 'drawing-toolbar/text-color',
  lineWidth: 'drawing-toolbar/line-tool-width',
  lineStyle: 'drawing-toolbar/style',
  gear: 'drawing-toolbar/settings',
  addAlert: 'drawing-toolbar/add-alert',
  unlock: 'drawing-toolbar/lock',
  trash: 'drawing-toolbar/remove',
  dotsMore: 'drawing-toolbar/more',
  treeGroup: 'object-tree/group-button',
  treeClone: 'object-tree/copy-clone-button',
  treeMove: 'object-tree/move-to-button',
  treeManage: 'object-tree/manage-drawings-button',
  treeLock: 'object-tree/lock',
  treeHide: 'object-tree/hide',
  treeRemove: 'object-tree/remove',
};

function authSvg(name: string): string | undefined {
  // The capture holds one "Arrow": the cursor's. The Arrow tool keeps OpenView's drawing.
  const key = AUTH_KEY[name] ?? (name === 'arrow' ? undefined : TOOL_NAMES[name]);
  return key ? AUTH_ICONS[key] : undefined;
}

const HTML = new Map<string, string>();

function html(name: string): string {
  let out = HTML.get(name);
  if (out === undefined) {
    out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor">${BODY[name] ?? ''}</svg>`;
    HTML.set(name, out);
  }
  return out;
}

/** Icon of a drawing tool (by tool id) or of a drawing toolbar action. */
export const ToolIcon: React.FC<{ name: string; size?: number; className?: string }> = ({ name, size = 28, className }) => {
  const kit = KIT[name];
  if (kit) return <TvIcon name={kit} size={size} className={className} />;
  const id = name.startsWith('emoji') ? 'emoji' : name;
  if (id === 'emoji') return <TvIcon name="toolIcon" size={size} className={className} />;
  const captured = authSvg(id);
  if (captured) {
    return <span className={className ? `tv-icon ${className}` : 'tv-icon'} style={{ width: size, height: size }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: captured }} />;
  }
  return (
    <span
      className={className ? `tv-icon ${className}` : 'tv-icon'}
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: html(BODY[id] !== undefined ? id : 'trendLine') }}
    />
  );
};

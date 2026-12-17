import React from 'react';

/**
 * Line icons in the style of a charting toolbar. "big" icons are drawn on a
 * 28px grid (toolbars), "small" ones on an 18px grid (lists, legends).
 */

export interface IconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
}

function make(viewBox: number, defaultStroke: number, body: React.ReactNode): React.FC<IconProps> {
  const Icon: React.FC<IconProps> = ({ size = viewBox, className, strokeWidth = defaultStroke }) => (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewBox} ${viewBox}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {body}
    </svg>
  );
  return Icon;
}

const big = (body: React.ReactNode) => make(28, 1.2, body);
const small = (body: React.ReactNode) => make(18, 1.3, body);
const solid = { fill: 'currentColor', stroke: 'none' } as const;
const STAR = 'M9 2.3l2.05 4.2 4.65.65-3.37 3.25.8 4.6L9 12.85 4.87 15l.8-4.6L2.3 7.15l4.65-.65z';

// --- small (18px grid) ---------------------------------------------------

export const IconSearch = small(
  <>
    <circle cx="8" cy="8" r="5.2" />
    <path d="M12 12l3.8 3.8" />
  </>
);
export const IconPlus = small(<path d="M9 3.5v11M3.5 9h11" />);
export const IconClose = small(<path d="M4.5 4.5l9 9M13.5 4.5l-9 9" />);
export const IconStar = small(<path d={STAR} />);
export const IconStarFilled = small(<path d={STAR} fill="currentColor" />);
export const IconMore = small(
  <>
    <circle cx="4" cy="9" r="1.2" {...solid} />
    <circle cx="9" cy="9" r="1.2" {...solid} />
    <circle cx="14" cy="9" r="1.2" {...solid} />
  </>
);
export const IconTrashSmall = small(<path d="M3.5 5h11M7 5V3.4h4V5M5 5l.6 9.6h6.8L13 5M7.6 7.6v4.4M10.4 7.6v4.4" />);
export const IconPencil = small(<path d="M3.5 14.5l.7-3.2 7.6-7.6a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2l-7.6 7.6zM10.6 4.9l2.5 2.5" />);
export const IconRestart = small(<path d="M14.5 9A5.5 5.5 0 1 1 12.6 4.8M14.6 2.6v3.1h-3.1" />);
export const IconPlay = small(<path d="M5.5 3.5v11L14 9z" {...solid} />);
export const IconPause = small(<path d="M5 3.5h2.6v11H5zM10.4 3.5H13v11h-2.6z" {...solid} />);
export const IconStepForward = small(
  <>
    <path d="M4 4v10l7-5z" {...solid} />
    <path d="M13.5 4v10" />
  </>
);
export const IconStepBack = small(
  <>
    <path d="M14 4v10L7 9z" {...solid} />
    <path d="M4.5 4v10" />
  </>
);
/** A key: the code a person's setup follows. */
export const IconKey = small(
  <>
    <circle cx="6.3" cy="11.7" r="3.1" />
    <path d="M8.6 9.4L15 3M12.4 5.6l2 2M10.3 7.7l1.6 1.6" />
  </>
);
export const IconSwitch = small(<path d="M3.5 6.5h11l-2.6-2.6M14.5 11.5h-11l2.6 2.6" />);
export const IconWarning = small(
  <>
    <path d="M9 2.5l7 12.2H2z" />
    <path d="M9 7.4v3.4" />
    <circle cx="9" cy="12.6" r=".7" {...solid} />
  </>
);

// --- big (28px grid) -----------------------------------------------------

export const IconAlert = big(
  <>
    <circle cx="14" cy="15" r="7" />
    <path d="M14 11.2V15l2.6 1.6M7.2 8.6l3-2.6M20.8 8.6l-3-2.6" />
  </>
);
export const IconWatchlist = big(
  <>
    <path d="M10.5 9h11M10.5 14h11M10.5 19h11" />
    <circle cx="6.8" cy="9" r=".9" {...solid} />
    <circle cx="6.8" cy="14" r=".9" {...solid} />
    <circle cx="6.8" cy="19" r=".9" {...solid} />
  </>
);
export const IconDetails = big(
  <>
    <rect x="6.5" y="5" width="15" height="18" rx="1.5" />
    <path d="M10 10.5h8M10 14h8M10 17.5h4.5" />
  </>
);
export const IconTrash = big(<path d="M7 9h14M11.5 9V6.8h5V9M9 9l.9 12.5h8.2L19 9M12.3 12.5v5.8M15.7 12.5v5.8" />);
export const IconLock = big(
  <>
    <rect x="8" y="13" width="12" height="9" rx="1.5" />
    <path d="M10.5 13v-2.6a3.5 3.5 0 017 0V13" />
  </>
);
export const IconUnlock = big(
  <>
    <rect x="8" y="13" width="12" height="9" rx="1.5" />
    <path d="M10.5 13v-2.6a3.5 3.5 0 016.9-.9" />
  </>
);
export const IconMagnet = big(
  <>
    <path d="M7.5 6.5v7.8a6.5 6.5 0 0013 0V6.5h-4.4v7.8a2.1 2.1 0 01-4.2 0V6.5z" />
    <path d="M7.5 10.2h4.4M16.1 10.2h4.4" />
  </>
);
export const IconEyeBig = big(
  <>
    <path d="M3.5 14S7.5 7.5 14 7.5 24.5 14 24.5 14 20.5 20.5 14 20.5 3.5 14 3.5 14z" />
    <circle cx="14" cy="14" r="3" />
  </>
);
export const IconEyeOffBig = big(
  <>
    <path d="M3.5 14S7.5 7.5 14 7.5 24.5 14 24.5 14 20.5 20.5 14 20.5 3.5 14 3.5 14z" />
    <circle cx="14" cy="14" r="3" />
    <path d="M6 22L22 6" />
  </>
);
export const IconCross = big(<path d="M14 4.5v7M14 16.5v7M4.5 14h7M16.5 14h7" />);
export const IconTrendLine = big(
  <>
    <path d="M8.4 19.6L19.6 8.4" />
    <circle cx="7" cy="21" r="2" />
    <circle cx="21" cy="7" r="2" />
  </>
);
export const IconRay = big(
  <>
    <path d="M8.5 19.6L24 6.5" />
    <circle cx="7" cy="21" r="2" />
  </>
);
export const IconExtended = big(
  <>
    <path d="M4 23.5l4.6-4M11.4 17l5.2-4.6M19.4 10L24 6" />
    <circle cx="10" cy="18.3" r="1.9" />
    <circle cx="18" cy="11.2" r="1.9" />
  </>
);
export const IconHLine = big(
  <>
    <path d="M4 14h8M16 14h8" />
    <circle cx="14" cy="14" r="2" />
  </>
);
export const IconHRay = big(
  <>
    <path d="M9 14h15" />
    <circle cx="7" cy="14" r="2" />
  </>
);
export const IconVLine = big(
  <>
    <path d="M14 4v8M14 16v8" />
    <circle cx="14" cy="14" r="2" />
  </>
);
export const IconPriceLine = big(
  <>
    <path d="M4 14h13" />
    <rect x="17" y="10.5" width="7" height="7" rx="1" />
  </>
);
export const IconChannel = big(
  <>
    <path d="M5.5 17.5L18 6.5M10 22.5L22.5 11.5" />
    <circle cx="4.2" cy="18.7" r="1.7" />
    <circle cx="19.3" cy="5.3" r="1.7" />
    <circle cx="23.8" cy="10.3" r="1.7" />
  </>
);
export const IconParallel = big(<path d="M4.5 16.5L18 5M7 21.5L21.5 9M10 25l13.5-11.5" />);
export const IconFib = big(
  <>
    <path d="M4.5 7h19M4.5 12h19M4.5 17h19M4.5 22h19" />
    <path d="M8 22L20 7" strokeDasharray="1.5 2.5" />
  </>
);
export const IconRect = big(
  <>
    <rect x="6.5" y="8.5" width="15" height="11" />
    <circle cx="6.5" cy="8.5" r="1.8" fill="var(--color-tv-bg)" />
    <circle cx="21.5" cy="19.5" r="1.8" fill="var(--color-tv-bg)" />
  </>
);
export const IconBrush = big(
  <>
    <path d="M19.2 5.8l3 3L11.4 19.6l-3.9.9.9-3.9z" />
    <path d="M6 23c2 .4 3.6-.2 4.6-1.6" />
  </>
);
export const IconText = big(<path d="M8 8.5V7h12v1.5M14 7v14M11.2 21h5.6" />);
export const IconLong = big(
  <>
    <rect x="6.5" y="6" width="15" height="16" rx="1" />
    <path d="M6.5 15.5h15" />
    <path d="M14 13V8.6M11.8 10.6L14 8.4l2.2 2.2" />
  </>
);
export const IconShort = big(
  <>
    <rect x="6.5" y="6" width="15" height="16" rx="1" />
    <path d="M6.5 12.5h15" />
    <path d="M14 15v4.4M11.8 17.4l2.2 2.2 2.2-2.2" />
  </>
);
export const IconRangeProfile = big(
  <>
    <path d="M6 5v18M22 5v18" strokeDasharray="2 2.5" />
    <path d="M6 9h6M6 13h10M6 17h7.5M6 21h4" />
  </>
);


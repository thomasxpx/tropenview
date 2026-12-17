import React from 'react';

/**
 * TradingView's market status glyphs, 18px: the legend's status item (bundle 47339, the `Small` icons of module
 * 548765) and the details panel's (bundle 16121). Open is a dot, closed a bar, a holiday an asterisk, the
 * pre-market a rising sun, the post-market and the overnight session a moon.
 */
const LEGEND: Record<string, string> = {
  market: 'M9 5a4 4 0 1 1 0 8 4 4 0 0 1 0-8',
  out_of_session: 'M12 7a2 2 0 1 1 0 4H6a2 2 0 1 1 0-4z',
  holiday:
    'M9 3c.78 0 1.36.71 1.2 1.47l-.74 3.74 2.86-2.52a1.23 1.23 0 1 1 1.2 2.09L9.93 9l3.6 1.22a1.23 1.23 0 1 1-1.2 2.09L9.46 9.79l.75 3.74a1.23 1.23 0 1 1-2.41 0l.74-3.74-2.86 2.52a1.23 1.23 0 1 1-1.2-2.09L8.08 9l-3.6-1.22a1.23 1.23 0 1 1 1.2-2.09l2.86 2.52-.74-3.74A1.23 1.23 0 0 1 9 3',
  pre_market:
    'M9 7.2a3.48 3.48 0 0 1 3.22 4.8 7 7 0 0 0-6.44 0A3.47 3.47 0 0 1 9 7.2M4.4 8.59l-.33 1.24L2 9.27l.33-1.24zm11.6.68-2.06.56-.34-1.24 2.07-.56zM7.55 5.94l-1.17.55-.9-1.94L6.64 4zm4.97-1.4-.9 1.94-1.17-.54.9-1.94z',
  post_market: 'M12.57 5.5h-.07a3.5 3.5 0 1 0 .07 7A4.98 4.98 0 0 1 4 9a5 5 0 0 1 8.57-3.5',
};
LEGEND.night = LEGEND.post_market;

const DETAILS: Record<string, React.ReactNode> = {
  market: <circle fill="currentColor" cx="9" cy="9" r="4" />,
  out_of_session: <rect width="10" height="4" fill="currentColor" rx="2" x="4" y="7" />,
  holiday: (
    <>
      <path fill="currentColor" d="M9.3 9l.9-4.53a1.23 1.23 0 1 0-2.4 0L8.7 9l-.9 4.53a1.23 1.23 0 1 0 2.4 0L9.3 9z" />
      <path fill="currentColor" d="M9.15 9.26l4.38-1.48a1.23 1.23 0 1 0-1.21-2.09L8.85 8.74l-4.38 1.48a1.23 1.23 0 1 0 1.21 2.09l3.47-3.05z" />
      <path fill="currentColor" d="M9.15 8.74L5.68 5.69a1.23 1.23 0 1 0-1.2 2.09l4.37 1.48 3.47 3.05a1.23 1.23 0 1 0 1.2-2.09L9.16 8.74z" />
    </>
  ),
  pre_market: (
    <path
      fill="currentColor"
      d="M12.22 11.78A3.47 3.47 0 0 0 9 6.98a3.48 3.48 0 0 0-3.22 4.8 6.97 6.97 0 0 1 6.44 0zM4.18 9.83L2.1 9.28l.33-1.24 2.07.55-.33 1.24zM6.38 6.36l-.9-1.94 1.16-.54.9 1.94-1.16.54zM10.46 5.82l.9-1.94 1.16.54-.9 1.94-1.16-.54zM13.49 8.6l2.07-.56.33 1.24-2.07.55-.33-1.24z"
    />
  ),
  post_market: <path fill="currentColor" d="M12.57 5.5h-.07a3.5 3.5 0 1 0 .07 7A4.98 4.98 0 0 1 4 9a5 5 0 0 1 8.57-3.5z" />,
};
DETAILS.night = DETAILS.post_market;

export const MarketStatusIcon: React.FC<{ session: string | null | undefined; set?: 'legend' | 'details' }> = ({ session, set = 'details' }) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" className="flex-none" aria-hidden="true" data-icon={session ?? undefined}>
    {set === 'legend' ? <path fill="currentColor" d={LEGEND[session ?? ''] ?? LEGEND.market} /> : (DETAILS[session ?? ''] ?? DETAILS.market)}
  </svg>
);

/**
 * The legend's status item per market state (module 548765 with the CSS of 57540, dark theme): its tooltip, the
 * glyph's colour and the tint of the round ground under it.
 */
export const LEGEND_MARKET_STATUS: Record<string, { tip: string; color: string; ground: string }> = {
  market: { tip: 'Market open', color: '#42bda8', ground: 'rgba(34, 171, 148, 0.2)' },
  pre_market: { tip: 'Pre-market', color: '#ff9100', ground: 'rgba(255, 152, 0, 0.2)' },
  post_market: { tip: 'Post-market', color: '#82b1ff', ground: 'rgba(68, 138, 255, 0.2)' },
  night: { tip: 'Overnight via BOATS', color: '#ba68c8', ground: 'rgba(234, 128, 252, 0.2)' },
  out_of_session: { tip: 'Market closed', color: '#b8b8b8', ground: 'rgba(184, 184, 184, 0.2)' },
  holiday: { tip: 'Holiday', color: '#00bcd4', ground: 'rgba(0, 188, 212, 0.2)' },
};

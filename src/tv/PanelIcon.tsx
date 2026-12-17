import React from 'react';
import { PANEL_ICONS, PanelIconName } from './panelIcons';

/** TradingView's watchlist, details, symbol search and layout-menu icons (see scripts/gen-panel-icons.mjs). */
export const PanelIcon: React.FC<{ name: PanelIconName; size?: number; className?: string; style?: React.CSSProperties }> = ({
  name,
  size,
  className,
  style,
}) => {
  const svg = PANEL_ICONS[name];
  const m = /<svg[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/.exec(svg);
  const iw = m ? Number(m[1]) : 28;
  const ih = m ? Number(m[2]) : 28;
  const w = size ?? iw;
  return (
    <span
      className={className ? `tv-icon ${className}` : 'tv-icon'}
      style={{ width: w, height: (w * ih) / iw, ...style }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

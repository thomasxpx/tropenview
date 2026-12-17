/** The watchlist's flags: TradingView's marker, its colour row and the popup of a row's flag. */
import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FLAG_COLORS } from '../services/watchlists';
import { cx } from './ui';

export function flagDef(id: string | undefined | null) {
  return id ? FLAG_COLORS.find((f) => f.id === id) ?? null : null;
}

export function flagVars(id: string | undefined | null): React.CSSProperties | undefined {
  const def = flagDef(id);
  return def ? ({ '--flag': def.color, '--flag-hover': def.hover } as React.CSSProperties) : undefined;
}

/** TradingView's flag marker (the 14x12 path of its `uiMarker`, drawn 12x13). */
export const FlagIcon: React.FC<{ className?: string; style?: React.CSSProperties }> = ({ className, style }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 14 12"
    width="12"
    height="13"
    fill="currentColor"
    preserveAspectRatio="none"
    focusable="false"
    aria-hidden="true"
    className={className}
    style={style}
  >
    <path d="M14 12l-4-6 4-6H0v12z" />
  </svg>
);

/**
 * TradingView's colour selector (bundle 57873, `ColorSelector`): seven 16px dots in its order.
 * The chosen colour is a ring around a dot, the others are full dots that show a dark centre
 * under the pointer. Used in the row menu ("Symbol group") and in the popup beside a flag.
 */
export const FlagColorSelector: React.FC<{
  value: string | null;
  onPick: (color: string) => void;
  className?: string;
  testId?: string;
}> = ({ value, onPick, className, testId }) => (
  <div className={cx('tv-flagsel', className)} role="menu" aria-label="Symbol group">
    {FLAG_COLORS.map((f) => {
      const checked = value === f.id;
      return (
        <button
          key={f.id}
          type="button"
          role="menuitemradio"
          aria-label={`Set ${f.label} flag`}
          aria-checked={checked}
          data-testid={testId}
          data-color={f.id}
          className="tv-flagsel-btn"
          style={flagVars(f.id)}
          onClick={() => onPick(f.id)}
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            {checked ? (
              <path fill="currentColor" fillRule="evenodd" d="M0 8a8 8 0 1 0 16 0A8 8 0 1 0 0 8zm2 0a6 6 0 1 0 12 0A6 6 0 1 0 2 8zm2 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0" />
            ) : (
              <>
                <circle cx="8" cy="8" r="8" fill="currentColor" />
                <path className="tv-flagsel-hover" d="M4 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0" />
              </>
            )}
          </svg>
        </button>
      );
    })}
  </div>
);

/**
 * The popup TradingView opens beside a flag that was just set (`PopupColorSelector`): the seven
 * colours with a small arrow towards the flag. It goes when the pointer leaves the flag and the
 * popup, when the list scrolls, or once a colour is picked.
 */
export const FlagPopup: React.FC<{ anchor: HTMLElement; color: string; onPick: (color: string) => void; onClose: () => void; testId?: string }> = ({ anchor, color, onPick, onClose, testId = 'wl-flag-popup' }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const leaveAnchor = (e: MouseEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && ref.current && ref.current.contains(to)) return;
      close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    const onScroll = () => close.current();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && (ref.current?.contains(t) || anchor.contains(t))) return;
      close.current();
    };
    anchor.addEventListener('mouseleave', leaveAnchor);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('mousedown', onDown, true);
    return () => {
      anchor.removeEventListener('mouseleave', leaveAnchor);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('mousedown', onDown, true);
    };
  }, [anchor]);
  const r = anchor.getBoundingClientRect();
  return createPortal(
    <div
      ref={ref}
      className="tv-flagpop"
      style={{ top: r.top + r.height / 2, left: r.left + r.width }}
      data-testid={testId}
      onMouseLeave={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && anchor.contains(to)) return;
        onClose();
      }}
    >
      <div className="tv-flagpop-wrap">
        <div className="tv-flagpop-sel">
          <div className="tv-flagpop-arrow" />
          <FlagColorSelector value={color} onPick={onPick} testId={`${testId}-color`} />
        </div>
      </div>
    </div>,
    document.body
  );
};

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Store, useStore } from '../lib/store';
import { alphaOf, sameRgb, toHex, withOpacity } from '../lib/color';
import { describeSymbol } from '../services/symbolMeta';
import { LogoCache, logoCoin, logoUrl } from '../services/logos';
import { TvIcon } from '../tv/Icon';
import { IconWarning } from './icons';

/**
 * Shared UI pieces in TradingView's look: popover menus, dialogs, checkboxes,
 * switches, dropdowns, colour and line pickers, symbol logos, toasts.
 */

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function useLatest<T>(value: T): React.MutableRefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return matches;
}

// ---------------------------------------------------------------------------
// Popover
// ---------------------------------------------------------------------------

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** Element the popover hangs from. */
  anchor?: HTMLElement | null;
  /** Or a fixed viewport point (context menus). */
  point?: { x: number; y: number } | null;
  side?: 'bottom' | 'right' | 'top';
  align?: 'start' | 'end';
  offset?: number;
  minWidth?: number;
  width?: number;
  className?: string;
  testId?: string;
  /** Rows 40px high (chart type and main menus) instead of 32px. */
  tall?: boolean;
  /** May end exactly at the window bottom (TradingView's tool flyouts do; other menus keep 4px). */
  flush?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  children: React.ReactNode;
}

/** Menu surface in a portal with fixed positioning, so toolbars cannot clip it. */
export const Popover: React.FC<PopoverProps> = ({
  open,
  onClose,
  anchor,
  point,
  side = 'bottom',
  align = 'start',
  offset = 2,
  minWidth,
  width,
  className,
  testId,
  tall,
  flush,
  onMouseEnter,
  onMouseLeave,
  children,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const closeRef = useLatest(onClose);
  const px = point?.x;
  const py = point?.y;

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const el = ref.current;
    if (!el) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // A menu that opens upwards gets the room above its anchor (TradingView's time zone list ends at the
    // bottom toolbar); every other menu may take the whole window height and scrolls inside.
    const upward = side === 'top' && !!anchor && px === undefined;
    el.style.maxHeight = upward && anchor ? `${Math.max(160, anchor.getBoundingClientRect().top - offset)}px` : '';
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = 0;
    let top = 0;
    if (px !== undefined && py !== undefined) {
      left = px;
      top = py;
    } else if (anchor) {
      const r = anchor.getBoundingClientRect();
      if (side === 'right') {
        // A submenu: next to its row, level with the first item; on the other side when there is no room.
        const inMenu = !!anchor.closest('.tv-menu');
        left = inMenu && r.right + offset + w > vw - 4 ? r.left - offset - w : r.right + offset;
        top = inMenu ? r.top - 6 : r.top;
      } else if (side === 'top') {
        left = align === 'end' ? r.right - w : r.left;
        top = r.top - h - offset;
      } else {
        left = align === 'end' ? r.right - w : r.left;
        top = r.bottom + offset;
      }
    }
    left = Math.max(4, Math.min(left, vw - w - 4));
    top = Math.max(0, Math.min(top, vh - h - (upward || flush ? 0 : 4)));
    setPos({ left, top });
  }, [open, anchor, px, py, side, align, offset, flush]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      // The anchor's own click handler toggles the popover.
      if (anchor?.contains(target)) return;
      // A menu opened from inside this one (a submenu or a colour picker) keeps it open.
      if (target instanceof Element && target.closest('[data-popover-child="true"]')) return;
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
    };
    const onResize = () => closeRef.current();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('touchstart', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('touchstart', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, anchor, closeRef]);

  if (!open) return null;
  // A popover opened from a dialog or another popover must not close its parent on click.
  const nested = !!anchor?.closest('.tv-menu, [role="dialog"]');
  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-testid={testId}
      data-popover-child={nested ? 'true' : undefined}
      className={cx('tv-menu', tall && 'tv-menu-tall', className)}
      style={{
        position: 'fixed',
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        minWidth,
        width,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </div>,
    document.body
  );
};

/** A menu row that opens another menu beside it ("Labels ›"). */
export const SubMenu: React.FC<{
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** Leave the check-mark column empty so the label lines up with checkable rows. */
  indent?: boolean;
  minWidth?: number;
  testId?: string;
  children: React.ReactNode;
}> = ({ label, icon, indent, minWidth, testId, children }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const timer = useRef(0);
  const enter = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), 220);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <>
      <button
        ref={ref}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={cx('tv-menu-item', open && '!bg-tv-hover')}
        data-testid={testId}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onClick={enter}
      >
        {indent && <span className="flex w-7 flex-none justify-center" />}
        {icon !== undefined && <span className="flex w-7 flex-none justify-center">{icon}</span>}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <TvIcon name="chevronRight" size={18} className="-mr-1 flex-none" />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={ref.current}
        side="right"
        offset={4}
        minWidth={minWidth}
        testId={testId ? `${testId}-menu` : undefined}
        onMouseEnter={enter}
        onMouseLeave={leave}
      >
        {children}
      </Popover>
    </>
  );
};

interface MenuItemProps {
  label: React.ReactNode;
  icon?: React.ReactNode;
  hint?: React.ReactNode;
  active?: boolean;
  /** Leaves room for a check mark on the left and draws it when true. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  testId?: string;
  onClick?: () => void;
  children?: React.ReactNode;
}

export const MenuItem: React.FC<MenuItemProps> = ({
  label,
  icon,
  hint,
  active,
  checked,
  danger,
  disabled,
  title,
  testId,
  onClick,
  children,
}) => (
  <button
    type="button"
    role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
    aria-checked={checked}
    className="tv-menu-item"
    data-active={active || undefined}
    data-danger={danger || undefined}
    data-checked={checked === undefined ? undefined : String(checked)}
    data-testid={testId}
    disabled={disabled}
    title={title}
    onClick={onClick}
  >
    {checked !== undefined && (
      <span className="flex w-7 flex-none justify-center">{checked && <TvIcon name="menuCheck" size={28} />}</span>
    )}
    {icon !== undefined && <span className="flex w-7 flex-none justify-center">{icon}</span>}
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {hint !== undefined && <span className="tv-menu-hint">{hint}</span>}
    {children}
  </button>
);

export const MenuSeparator: React.FC = () => <div className="tv-menu-sep" />;

export const MenuLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="tv-menu-label">{children}</div>
);

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

interface ModalProps {
  title: React.ReactNode;
  onClose: () => void;
  /** Width in px on desktop; phones get a full-screen sheet. */
  width?: number;
  /** Fixed height in px on desktop (lists) instead of content height. */
  height?: number;
  /** Older callers: a fixed tall body. */
  tall?: boolean;
  /**
   * TradingView's settings dialogs open centred and then keep their top edge while the
   * content changes height (tab switches), moving up only as far as needed to stay on screen.
   */
  keepTop?: boolean;
  /** With keepTop: the left edge stays too when the dialog changes width (TradingView's drawing settings grow to the right). */
  keepLeft?: boolean;
  footer?: React.ReactNode;
  testId?: string;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({ title, onClose, width = 560, height, tall, keepTop, keepLeft, footer, testId, children }) => {
  const closeRef = useLatest(onClose);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [top, setTop] = useState<number | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [closeRef]);
  const desktop = window.innerWidth >= 768;
  const fixedHeight = height ?? (tall ? 638 : undefined);
  const pinned = !!keepTop && desktop;

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!pinned || !el) return;
    const margin = 21;
    const place = () => {
      const h = el.offsetHeight;
      setTop((prev) => {
        const wanted = prev === null ? Math.round((window.innerHeight - h) / 2) : prev;
        return Math.max(margin, Math.min(wanted, window.innerHeight - h - 3));
      });
      const w = el.offsetWidth;
      setLeft((prev) => Math.max(3, Math.min(prev === null ? Math.round((window.innerWidth - w) / 2) : prev, window.innerWidth - w - 3)));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [pinned]);

  return createPortal(
    <div
      className={cx('fixed inset-0 z-[90] flex max-md:items-stretch', pinned ? 'items-start' : 'items-center', pinned && keepLeft && left !== null ? 'justify-start' : 'justify-center')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        data-testid={testId}
        className={cx(
          'tv-dialog flex w-full flex-col max-md:h-full max-md:max-h-none max-md:rounded-none max-md:border-0',
          pinned ? 'md:max-h-[calc(100vh-42px)]' : 'md:max-h-[calc(100vh-40px)]'
        )}
        style={{
          maxWidth: desktop ? width : undefined,
          height: desktop ? fixedHeight : undefined,
          marginTop: pinned ? top ?? 0 : undefined,
          marginLeft: pinned && keepLeft && left !== null ? left : undefined,
          visibility: pinned && top === null ? 'hidden' : undefined,
        }}
      >
        <div className="flex h-[68px] flex-none items-center justify-between pl-5 pr-[14px]">
          <h2 className="truncate text-[20px] font-semibold leading-7 text-tv-dim">{title}</h2>
          <button
            type="button"
            className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg text-tv-dim hover:bg-tv-hover"
            onClick={onClose}
            aria-label="Close menu"
            data-testid="modal-close"
          >
            <TvIcon name="closeDialog" size={18} />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        {footer && <div className="flex flex-none items-center gap-3 px-5 py-4">{footer}</div>}
      </div>
    </div>,
    document.body
  );
};

// ---------------------------------------------------------------------------
// Symbol logo and source badge
// ---------------------------------------------------------------------------

const BRAND: Record<string, string> = {
  BTC: '#f7931a', ETH: '#627eea', SOL: '#9945ff', BNB: '#e3a90b', XRP: '#3d8fd1', DOGE: '#ba9f33', ADA: '#2a6bd8',
  AVAX: '#e84142', NEAR: '#00a67c', SUI: '#4da2ff', PEPE: '#3d9c41', LINK: '#2a5ada', HYPE: '#2bb3a3',
  ZEC: '#d9a92c', XMR: '#f26822', LTC: '#5a79b8', TRX: '#e0352b', DOT: '#e6007a', UNI: '#e8328a', AAVE: '#8a6fc4',
  TON: '#2f9fdc', ARB: '#2d74c4', OP: '#e0303a', ENA: '#5d6b82', PUMP: '#3fa66b', LIT: '#5b6ee1',
};
const PALETTE = ['#5d606b', '#3179f5', '#8e24aa', '#00897b', '#ef6c00', '#c2185b', '#5e35b1', '#43a047', '#00838f', '#6d4c41'];

function logoColor(base: string): string {
  if (BRAND[base]) return BRAND[base];
  let h = 0;
  for (let i = 0; i < base.length; i++) h = (h * 31 + base.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/**
 * A picture from TradingView's logo CDN, for a circle that shows a letter until it is there: `state` is 'loading',
 * 'ok' once it is shown, or 'missing' when there is none (the caller prints its letter); `picture` is the image.
 */
export function useLogoPicture(url: string | null | undefined): { state: 'loading' | 'ok' | 'missing'; picture: React.ReactNode } {
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>(() => (!url || LogoCache.isMissing(url) ? 'missing' : LogoCache.isLoaded(url) ? 'ok' : 'loading'));
  useEffect(() => {
    setState(!url || LogoCache.isMissing(url) ? 'missing' : LogoCache.isLoaded(url) ? 'ok' : 'loading');
  }, [url]);
  const picture =
    url && state !== 'missing' ? (
      <img
        src={url}
        alt=""
        draggable={false}
        decoding="async"
        style={{ opacity: state === 'ok' ? 1 : 0 }}
        onLoad={() => {
          LogoCache.markLoaded(url);
          setState('ok');
        }}
        onError={() => {
          LogoCache.markMissing(url);
          setState('missing');
        }}
      />
    ) : null;
  return { state, picture };
}

/**
 * The symbol's logo from TradingView's logo CDN, in a circle. Until the picture is there, and
 * for symbols the CDN has no picture of, TradingView's letter circle: a grey initial on #222
 * (bundle 69839: `.logo-VCNKubWq`, `.letter-VCNKubWq`). `colored` keeps OpenView's older
 * letter circle in the asset's colour instead (alerts, where no remote picture is wanted).
 */
export const SymbolLogo: React.FC<{ symbol: string; size?: number; className?: string; colored?: boolean }> = ({
  symbol,
  size = 20,
  className,
  colored,
}) => {
  const meta = describeSymbol(symbol);
  const base = logoCoin(meta.base) || meta.ticker;
  const url = colored ? null : logoUrl(symbol);
  const { state, picture } = useLogoPicture(url);
  const letter = base.charAt(0).toUpperCase();
  if (colored) {
    return (
      <span
        className={cx('inline-flex flex-none items-center justify-center rounded-full font-semibold text-white', className)}
        style={{ width: size, height: size, fontSize: Math.round(size * 0.5), background: logoColor(base), lineHeight: 1 }}
        aria-hidden="true"
      >
        {letter}
      </span>
    );
  }
  return (
    <span
      className={cx('tv-logo', className)}
      style={{ width: size, height: size, minWidth: size, fontSize: size >= 28 ? 14 : 11 }}
      data-testid="symbol-logo"
      data-logo={state}
      aria-hidden="true"
    >
      {state === 'missing' && letter}
      {picture}
    </span>
  );
};

export const SourceBadge: React.FC<{ symbol: string; className?: string }> = ({ symbol, className }) => {
  const meta = describeSymbol(symbol);
  return (
    <span className={cx('tv-badge', className)} title={meta.exchange}>
      {meta.badge}
    </span>
  );
};

// ---------------------------------------------------------------------------
// Form bits
// ---------------------------------------------------------------------------

export const Checkbox: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  testId?: string;
}> = ({ checked, onChange, label, disabled, testId }) => (
  <label className={cx('inline-flex select-none items-center gap-2', disabled ? 'opacity-50' : 'cursor-pointer')}>
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      data-testid={testId}
      onClick={() => onChange(!checked)}
      className={cx(
        'flex h-[18px] w-[18px] flex-none items-center justify-center rounded-[4px] border',
        checked ? 'border-tv-white bg-tv-white text-[#222]' : 'border-tv-white hover:bg-tv-hover'
      )}
    >
      {checked && <TvIcon name="check" size={11} />}
    </button>
    {label !== undefined && <span className="leading-[18px]">{label}</span>}
  </label>
);

export const Switch: React.FC<{ checked: boolean; onChange: (next: boolean) => void; label?: string; testId?: string }> = ({
  checked,
  onChange,
  label,
  testId,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    data-testid={testId}
    onClick={(e) => {
      e.stopPropagation();
      onChange(!checked);
    }}
    className={cx('relative h-[20px] w-[38px] flex-none rounded-full transition-colors', checked ? 'bg-tv-white' : 'bg-[#636363]')}
  >
    <span
      className={cx(
        'absolute top-[3px] h-[14px] w-[14px] rounded-full bg-[#222] transition-[left]',
        checked ? 'left-[21px]' : 'left-[3px]'
      )}
    />
  </button>
);

/** TradingView's opacity slider: a checkered track that fades into the colour, with a ring handle. */
export const OpacitySlider: React.FC<{
  /** 0..100 */
  value: number;
  onChange: (next: number) => void;
  color?: string;
  width?: number;
  disabled?: boolean;
  label: string;
  testId?: string;
}> = ({ value, onChange, color = '#2962FF', width = 150, disabled, label, testId }) => (
  <div className={cx('tv-checker relative h-[10px] flex-none rounded-[5px]', disabled && 'opacity-40')} style={{ width }}>
    <div className="absolute inset-0 rounded-[5px]" style={{ background: `linear-gradient(to right, transparent, ${color})` }} />
    <input
      type="range"
      min={0}
      max={100}
      value={value}
      disabled={disabled}
      aria-label={label}
      data-testid={testId}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cx('absolute -inset-y-2 inset-x-0 h-[26px] w-full opacity-0', !disabled && 'cursor-pointer')}
    />
    <span
      className="pointer-events-none absolute top-1/2 h-[14px] w-[14px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#131313]"
      style={{ left: `calc(7px + (100% - 14px) * ${Math.max(0, Math.min(100, value)) / 100})` }}
    />
  </div>
);

interface SelectOption<T> {
  value: T;
  label: string;
  disabled?: boolean;
}

/** TradingView's dropdown button: the current choice, a caret, and a menu of rows. */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  width = 150,
  disabled,
  testId,
  menuMaxHeight = 320,
  menuWidth,
}: {
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (next: T) => void;
  width?: number;
  disabled?: boolean;
  testId?: string;
  menuMaxHeight?: number;
  /** Menu wider than the button (the button truncates its text, as TradingView's does). */
  menuWidth?: number;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="tv-select"
        style={{ width }}
        disabled={disabled}
        data-open={open || undefined}
        data-testid={testId}
        data-value={String(value)}
        aria-haspopup="listbox"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? String(value)}</span>
        <TvIcon name="chevronDown" size={18} className="flex-none" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref.current} minWidth={Math.max(width, menuWidth ?? 0)} testId={testId ? `${testId}-menu` : undefined}>
        <div style={{ maxHeight: menuMaxHeight }} className="overflow-y-auto">
          {options.map((o) => (
            <MenuItem
              key={String(o.value)}
              label={o.label}
              active={o.value === value}
              disabled={o.disabled}
              testId="select-option"
              onClick={() => {
                setOpen(false);
                if (o.value !== value) onChange(o.value);
              }}
            />
          ))}
        </div>
      </Popover>
    </>
  );
}

export const NumberField: React.FC<{
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
  disabled?: boolean;
  testId?: string;
}> = ({ value, onChange, min, max, step = 1, width = 96, disabled, testId }) => {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);
  const commit = (raw: string, final: boolean) => {
    const n = Number(raw.replace(',', '.'));
    if (raw.trim() === '' || !Number.isFinite(n)) {
      if (final) setText(String(value));
      return;
    }
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    // While typing, only values inside the range apply; the field settles on blur.
    if (final || clamped === n) onChange(clamped);
    if (final) setText(String(clamped));
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      className="tv-input tabular-nums"
      style={{ width }}
      value={text}
      disabled={disabled}
      data-testid={testId}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        setText(e.target.value);
        commit(e.target.value, false);
      }}
      onBlur={(e) => {
        setFocused(false);
        commit(e.target.value, true);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const digits = (String(step).split('.')[1] ?? '').length;
          const next = Number((value + (e.key === 'ArrowUp' ? step : -step)).toFixed(digits));
          const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));
          onChange(clamped);
          setText(String(clamped));
        }
      }}
    />
  );
};

// ---------------------------------------------------------------------------
// Colour and line pickers
// ---------------------------------------------------------------------------

/** TradingView's colour palette: greys, the base hues, then six rows from light to dark. */
const PALETTE_ROWS: string[][] = [
  ['#FFFFFF', '#DBDBDB', '#B8B8B8', '#9C9C9C', '#808080', '#636363', '#4A4A4A', '#2E2E2E', '#0F0F0F', '#000000'],
  ['#F23645', '#FF9800', '#FFEB3B', '#4CAF50', '#089981', '#00BCD4', '#2962FF', '#673AB7', '#9C27B0', '#E91E63'],
  ['#FCCBCD', '#FFE0B2', '#FFF9C4', '#C8E6C9', '#ACE5DC', '#B2EBF2', '#BBD9FB', '#D1C4E9', '#E1BEE7', '#F8BBD0'],
  ['#FAA1A4', '#FFCC80', '#FFF59D', '#A5D6A7', '#70CCBD', '#80DEEA', '#90BFF9', '#B39DDB', '#CE93D8', '#F48FB1'],
  ['#F77C80', '#FFB74D', '#FFF176', '#81C784', '#42BDA8', '#4DD0E1', '#5B9CF6', '#9575CD', '#BA68C8', '#F06292'],
  ['#F7525F', '#FFA726', '#FFEE58', '#66BB6A', '#22AB94', '#26C6DA', '#3179F5', '#7E57C2', '#AB47BC', '#EC407A'],
  ['#B22833', '#F57C00', '#FBC02D', '#388E3C', '#056656', '#0097A7', '#1848CC', '#512DA8', '#7B1FA2', '#C2185B'],
  ['#801922', '#E65100', '#F57F17', '#1B5E20', '#00332A', '#006064', '#0C3299', '#311B92', '#4A148C', '#880E4F'],
];

const CUSTOM_KEY = 'openview_custom_colors_v1';

function readCustom(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((c): c is string => typeof c === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}

const LINE_STYLES: Array<{ id: number; label: string; dash?: string }> = [
  { id: 0, label: 'Line' },
  { id: 2, label: 'Dashed line', dash: '5 4' },
  { id: 1, label: 'Dotted line', dash: '1 3' },
];

const LineSample: React.FC<{ color: string; width?: number; lineStyle?: number; length?: number }> = ({
  color,
  width = 1,
  lineStyle = 0,
  length = 28,
}) => (
  <svg width={length} height="12" viewBox={`0 0 ${length} 12`} aria-hidden="true" className="flex-none">
    <line
      x1="0"
      y1="6"
      x2={length}
      y2="6"
      stroke={color}
      strokeWidth={width}
      strokeDasharray={LINE_STYLES.find((s) => s.id === lineStyle)?.dash}
    />
  </svg>
);

interface ColorPopupProps {
  value: string;
  onChange: (color: string) => void;
  /** Line thickness row (1 to 4 px). */
  width?: number;
  onWidth?: (width: number) => void;
  /** Line style row (0 solid, 1 dotted, 2 dashed). */
  lineStyle?: number;
  onLineStyle?: (style: number) => void;
  noOpacity?: boolean;
  /** Back to the automatic colour (the price line that follows the bar colours). */
  onReset?: () => void;
  resetLabel?: string;
}

/**
 * TradingView's opacity box next to the slider: it is a text field. A click selects the number, typing a value and
 * Enter (or leaving the field) applies it clamped to 0-100, Escape puts the old value back, the arrow keys step by 1.
 */
const OpacityInput: React.FC<{ value: number; onChange: (pct: number) => void }> = ({ value, onChange }) => {
  const [text, setText] = useState<string | null>(null);
  const commit = (raw: string) => {
    const n = Math.round(Number(raw.replace('%', '').replace(',', '.').trim()));
    if (raw.trim() !== '' && Number.isFinite(n)) onChange(Math.max(0, Math.min(100, n)));
    setText(null);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label="Opacity value"
      data-testid="color-opacity-input"
      className="h-[26px] w-[47px] flex-none rounded-[4px] border border-[#555] bg-transparent text-center text-[14px] tabular-nums text-[#dbdbdb] outline-none focus:border-[#2962ff]"
      value={text ?? `${value}%`}
      onFocus={(e) => {
        setText(String(value));
        const el = e.currentTarget;
        requestAnimationFrame(() => el.select());
      }}
      onChange={(e) => setText(e.target.value.replace(/[^\d.,%]/g, ''))}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(e.currentTarget.value);
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          setText(null);
          e.currentTarget.blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const next = Math.max(0, Math.min(100, (Number(text ?? value) || 0) + (e.key === 'ArrowUp' ? 1 : -1)));
          setText(String(next));
          onChange(next);
        }
      }}
    />
  );
};

export const ColorPopup: React.FC<ColorPopupProps> = ({ value, onChange, width, onWidth, lineStyle, onLineStyle, noOpacity, onReset, resetLabel }) => {
  const [custom, setCustom] = useState<string[]>(readCustom);
  const alpha = alphaOf(value);
  const pick = (hex: string) => onChange(withOpacity(hex, alpha));
  const swatch = (hex: string) => (
    <button
      key={hex}
      type="button"
      aria-label={hex}
      data-testid="color-cell"
      data-color={hex}
      onClick={() => pick(hex)}
      className={cx(
        'h-[17px] w-[17px] flex-none rounded-[2px] max-md:h-7 max-md:w-7',
        sameRgb(value, hex) ? 'outline outline-2 outline-offset-1 outline-tv-white' : 'hover:outline hover:outline-1 hover:outline-offset-1 hover:outline-tv-muted'
      )}
      style={{ background: hex, boxShadow: hex === '#000000' || hex === '#0F0F0F' ? 'inset 0 0 0 1px #464646' : undefined }}
    />
  );
  return (
    <div className="w-[248px] select-none px-[12px] pb-[12px] pt-[15px] max-md:w-[330px]" data-testid="color-popup">
      <div className="flex flex-col gap-[6px]">
        {PALETTE_ROWS.map((row, i) => (
          <div key={i} className={cx('flex justify-between', i === 1 && 'mb-[6px] mt-[2px]')}>
            {row.map(swatch)}
          </div>
        ))}
      </div>
      <div className="tv-menu-sep !my-[14px]" />
      <div className="flex flex-wrap items-center gap-[6px]">
        {custom.map(swatch)}
        <label
          className="relative flex h-[17px] w-[17px] cursor-pointer items-center justify-center rounded-[2px] text-tv-dim hover:bg-tv-hover max-md:h-7 max-md:w-7"
          data-tip="Add custom color"
          data-tip-side="top"
        >
          <TvIcon name="plus" size={18} />
          <input
            type="color"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            value={toHex(value)}
            onChange={(e) => {
              const hex = e.target.value.toUpperCase();
              pick(hex);
              const next = [hex, ...custom.filter((c) => c !== hex)].slice(0, 20);
              setCustom(next);
              try {
                localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
              } catch {
                /* storage unavailable */
              }
            }}
          />
        </label>
      </div>
      {onReset && (
        <button type="button" className="tv-quiet mt-3 w-full" data-testid="color-reset" onClick={onReset}>
          {resetLabel ?? 'Default'}
        </button>
      )}
      {!noOpacity && (
        <>
          <div className="mt-[15px] text-[12px] leading-[14px] text-[#8c8c8c]">Opacity</div>
          <div className="mt-1 flex h-[26px] items-center gap-[9px]">
            <div className="relative h-[10px] flex-1">
              <div className="tv-checker absolute inset-0 overflow-hidden rounded-full" style={{ boxShadow: `inset 0 0 0 1px ${toHex(value)}` }}>
                <div className="absolute inset-0" style={{ background: `linear-gradient(to right, transparent, ${toHex(value)})` }} />
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(alpha * 100)}
                aria-label="Opacity"
                data-testid="color-opacity"
                onChange={(e) => onChange(withOpacity(value, Number(e.target.value) / 100))}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
              <span
                className="pointer-events-none absolute top-1/2 h-[12px] w-[12px] -translate-y-1/2 rounded-full border-2 border-white bg-black"
                style={{ left: `calc(${Math.round(alpha * 100)}% - ${Math.round(alpha * 12)}px)` }}
              />
            </div>
            <OpacityInput value={Math.round(alpha * 100)} onChange={(pct) => onChange(withOpacity(value, pct / 100))} />
          </div>
        </>
      )}
      {onWidth && (
        <>
          <div className="mt-[15px] text-[12px] leading-[14px] text-[#8c8c8c]">Thickness</div>
          <div className="mt-2 flex gap-1">
            {[1, 2, 3, 4].map((w) => (
              <button
                key={w}
                type="button"
                aria-label={`${w}px`}
                data-testid="line-width"
                data-width={w}
                onClick={() => onWidth(w)}
                className={cx(
                  'flex h-[30px] flex-1 items-center justify-center rounded-md',
                  w === width ? 'bg-tv-white' : 'bg-tv-line hover:bg-tv-active'
                )}
              >
                <span className="block w-7 rounded-full" style={{ height: w, background: w === width ? '#000' : '#b8b8b8' }} />
              </button>
            ))}
          </div>
        </>
      )}
      {onLineStyle && (
        <>
          <div className="tv-section mt-4">Line style</div>
          <div className="mt-2 flex gap-1">
            {LINE_STYLES.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-label={s.label}
                data-testid="line-style"
                data-style={s.id}
                onClick={() => onLineStyle(s.id)}
                className={cx(
                  'flex h-[30px] flex-1 items-center justify-center rounded-md',
                  s.id === lineStyle ? 'bg-tv-white' : 'bg-tv-line hover:bg-tv-active'
                )}
              >
                <LineSample color={s.id === lineStyle ? '#000' : '#b8b8b8'} lineStyle={s.id} width={1} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};

interface ColorButtonProps extends ColorPopupProps {
  label?: string;
  disabled?: boolean;
  testId?: string;
  /** Second colour of a diagonally split swatch (up / down bar colours). */
  split?: string;
  /** Show the line sample although the popup has no thickness or style rows. */
  sample?: boolean;
  /** Draw the line sample in this colour (TradingView's drawing dialogs show the line as it is). */
  sampleColor?: string;
}

/**
 * The 34px swatch button. With `onWidth` / `onLineStyle` it is TradingView's
 * combined control: the colour square next to a sample of the line.
 */
export const ColorButton: React.FC<ColorButtonProps> = ({ label, disabled, testId, split, sample, sampleColor, ...popup }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const withLine = !!sample || !!popup.onWidth || !!popup.onLineStyle;
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={label ?? 'Colour'}
        disabled={disabled}
        data-testid={testId}
        data-color={popup.value}
        onClick={() => setOpen((o) => !o)}
        className="tv-swatch"
      >
        <span className="tv-checker block h-6 w-6 flex-none overflow-hidden rounded-[4px]">
          <span className="block h-full w-full" style={{ background: split ? `linear-gradient(135deg, ${popup.value} 50%, ${split} 50%)` : popup.value }} />
        </span>
        {withLine && (
          <span className="pr-[3px]">
            <LineSample color={sampleColor ?? '#b8b8b8'} width={popup.width ?? 1} lineStyle={popup.lineStyle ?? 0} length={sampleColor ? 32 : 28} />
          </span>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref.current} className="!p-0">
        <ColorPopup {...popup} />
      </Popover>
    </>
  );
};

export const Spinner: React.FC<{ className?: string }> = ({ className }) => <div className={cx('tv-spinner', className)} />;

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

interface ToastItem {
  id: number;
  message: string;
  kind: 'info' | 'error' | 'alert';
}

const toastStore = new Store<ToastItem[]>([]);
let toastSeq = 1;

export function toast(message: string, kind: ToastItem['kind'] = 'info', ms = 4500): void {
  const id = toastSeq++;
  toastStore.set((prev) => [...prev.slice(-3), { id, message, kind }]);
  window.setTimeout(() => {
    toastStore.set((prev) => prev.filter((t) => t.id !== id));
  }, ms);
}

export const ToastHost: React.FC = () => {
  const items = useStore(toastStore);
  if (items.length === 0) return null;
  return createPortal(
    <div className="pointer-events-none fixed bottom-14 left-[68px] z-[120] flex flex-col gap-2 max-md:left-2 max-md:right-2">
      {items.map((t) => (
        <div key={t.id} className="tv-toast pointer-events-auto" role="status" data-testid="toast">
          {t.kind === 'error' && <IconWarning className="flex-none text-tv-down" />}
          {t.kind === 'alert' && <span className="h-2 w-2 flex-none rounded-full bg-[#ff9800]" />}
          <span className="min-w-0 flex-1">{t.message}</span>
          <button
            type="button"
            className="tv-icon-btn !h-6 !w-6"
            aria-label="Dismiss"
            onClick={() => toastStore.set((prev) => prev.filter((x) => x.id !== t.id))}
          >
            <TvIcon name="closeDialog" size={12} />
          </button>
        </div>
      ))}
    </div>,
    document.body
  );
};

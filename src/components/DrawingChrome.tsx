import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DrawingController } from '../chart/drawings/controller';
import { useDrawings } from '../chart/drawings/hub';
import { drawingPrefs, useDrawingPrefs } from '../chart/drawings/prefs';
import { clearDefaultStyle, saveDefaultStyle, styleFor } from '../chart/drawings/store';
import { Drawing, DrawingStyle, FibLevel, LEVEL_KEYS, oneColour, oneWidth, toolDef } from '../chart/drawings/types';
import { CHART_FONT } from '../chart/primitives';
import { wrapText } from '../chart/drawings/render';
import { tableCellText, withTableCell } from '../chart/drawings/tools/annotations';
import { insertColumn, insertRow, nextCell, removeColumn, removeRow, tableOf } from '../chart/drawings/tools/tableMath';
import { intervalDef } from '../lib/intervals';
import type { IndicatorVisibility } from '../types';
import { ColorPopup, cx, MenuItem, MenuSeparator, Popover, SubMenu, toast } from './ui';
import { ToolIcon } from '../tv/toolIcons';
import { DrawingSettingsModal } from './DrawingSettingsModal';

/**
 * Everything a selected drawing puts on top of its chart: TradingView's
 * floating drawing toolbar (ref/tv/auth 37-41), the drawing's context menu
 * (58), its settings dialog (42-51) and the inline editor of the text tools.
 */

/** Which drawing has its settings dialog, its inline text editor or its context menu open. */
export interface DrawingUiState {
  settings: string | null;
  edit: string | null;
  menu: { id: string; x: number; y: number } | null;
}
export const NO_DRAWING_UI: DrawingUiState = { settings: null, edit: null, menu: null };

interface DrawingChromeProps {
  chartId: string;
  interval: string;
  ui: DrawingUiState;
  setUi: React.Dispatch<React.SetStateAction<DrawingUiState>>;
  /** The chart element the toolbar floats in. */
  hostRef: React.RefObject<HTMLDivElement | null>;
  compact: boolean;
  onCreateAlert?: (price: number | null) => void;
  onOpenObjectTree?: () => void;
}

const VISIBILITY_UNITS: Array<{ key: keyof IndicatorVisibility; unit: string; min: number; max: number }> = [
  { key: 'seconds', unit: 's', min: 1, max: 59 },
  { key: 'minutes', unit: 'm', min: 1, max: 59 },
  { key: 'hours', unit: 'h', min: 1, max: 24 },
  { key: 'days', unit: 'd', min: 1, max: 366 },
  { key: 'weeks', unit: 'w', min: 1, max: 52 },
  { key: 'months', unit: 'M', min: 1, max: 12 },
];

/** "Visibility on intervals" of the drawing menus, relative to the chart's interval. */
function visibilityPreset(interval: string, mode: 'above' | 'below' | 'only' | 'all'): IndicatorVisibility | undefined {
  if (mode === 'all') return undefined;
  const iv = intervalDef(interval);
  const found = VISIBILITY_UNITS.findIndex((u) => u.unit === iv.unit);
  const at = found < 0 ? VISIBILITY_UNITS.length - 1 : found;
  const out: IndicatorVisibility = {};
  VISIBILITY_UNITS.forEach((u, i) => {
    if (i === at) out[u.key] = [true, mode === 'below' ? u.min : iv.span, mode === 'above' ? u.max : iv.span];
    else if (mode === 'only' || (mode === 'above' && i < at) || (mode === 'below' && i > at)) out[u.key] = [false, u.min, u.max];
    else out[u.key] = [true, u.min, u.max];
  });
  return out;
}

const FONT_SIZES = [10, 11, 12, 14, 16, 20, 24, 28, 32, 40];
const LINE_STYLE_ROWS: Array<{ id: number; label: string; dash?: string }> = [
  { id: 0, label: 'Line' },
  { id: 2, label: 'Dashed line', dash: '4 4' },
  { id: 1, label: 'Dotted line', dash: '1 4' },
];

const StyleSample: React.FC<{ dash?: string; width?: number }> = ({ dash, width = 1 }) => (
  <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" className="flex-none">
    <line x1="4" y1="14.5" x2="24" y2="14.5" stroke="currentColor" strokeWidth={width} strokeDasharray={dash} />
  </svg>
);

/** What the drawing's colours are called in its style, for the toolbar's pencil, bucket and T buttons. */
function colourKeys(d: Drawing): { line: boolean; fill: boolean; text: boolean; width: boolean; lineStyle: boolean; size: boolean } {
  const def = toolDef(d.tool);
  const base = def?.style ?? {};
  const textOnly = d.tool === 'text';
  return {
    line: ('color' in base || !!def?.colorKeys) && !textOnly && d.tool !== 'emoji',
    fill: ('fill' in base || !!def?.fillKeys) && d.tool !== 'highlighter',
    text: 'textColor' in base,
    width: ('width' in base || !!def?.widthKeys) && d.tool !== 'highlighter',
    lineStyle: 'lineStyle' in base && !isFib(d),
    size: !('width' in base) && 'fontSize' in base,
  };
}

const isFib = (d: Drawing): boolean => d.tool === 'fibRetracement' || d.tool === 'fibExtension';

/** The colours of a Fib's shown levels when they differ: TradingView's pencil then carries all of them. */
function levelColours(d: Drawing): string[] | null {
  const def = toolDef(d.tool);
  if (!isFib(d) && !(def?.colorKeys && d.style.levels)) return null;
  const own = (def?.colorKeys ?? []).map((k) => d.style[k]).filter((c): c is string => typeof c === 'string');
  const levels = LEVEL_KEYS.flatMap((k) => (Array.isArray(d.style[k]) ? (d.style[k] as FibLevel[]) : []));
  const colours = [...new Set([...own, ...levels.filter((l) => l.on).map((l) => l.color)].map((c) => c.toLowerCase()))];
  return colours.length > 1 ? colours : null;
}

function lineColourPatch(d: Drawing, color: string): DrawingStyle {
  const def = toolDef(d.tool);
  // TradingView's collected line colour: every line of the tool, its levels included.
  if (def?.colorKeys) return oneColour(d.style, def.colorKeys, color);
  if (isFib(d)) {
    // One colour for the whole tool, as TradingView's pencil does on a Fib.
    return { color, trendColor: color, levels: (d.style.levels ?? []).map((l) => ({ ...l, color })) };
  }
  return { color };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

// ---------------------------------------------------------------------------
// Menus shared by the toolbar's "more" button and the context menu
// ---------------------------------------------------------------------------

const OrderMenu: React.FC<{ controller: DrawingController; id: string; done: () => void }> = ({ controller, id, done }) => (
  <SubMenu label="Visual order" icon={<ToolIcon name="layers" size={28} />} minWidth={180} testId="drawing-order">
    {(
      [
        ['front', 'Bring to front'],
        ['back', 'Send to back'],
        ['forward', 'Bring forward'],
        ['backward', 'Send backward'],
      ] as const
    ).map(([where, label]) => (
      <MenuItem
        key={where}
        label={label}
        testId={`drawing-order-${where}`}
        onClick={() => {
          controller.reorder(id, where);
          done();
        }}
      />
    ))}
  </SubMenu>
);

const VisibilityMenu: React.FC<{ controller: DrawingController; id: string; interval: string; done: () => void }> = ({ controller, id, interval, done }) => (
  <SubMenu label="Visibility on intervals" icon={null} minWidth={230} testId="drawing-visibility">
    {(
      [
        ['above', 'Current interval and above'],
        ['below', 'Current interval and below'],
        ['only', 'Current interval only'],
        ['all', 'All intervals'],
      ] as const
    ).map(([mode, label]) => (
      <MenuItem
        key={mode}
        label={label}
        testId={`drawing-visibility-${mode}`}
        onClick={() => {
          controller.update(id, { visibility: visibilityPreset(interval, mode) });
          done();
        }}
      />
    ))}
  </SubMenu>
);

const templateItems = (controller: DrawingController, d: Drawing, done: () => void): React.ReactNode => (
  <>
    <MenuItem
      label="Apply default"
      testId="drawing-template-apply"
      onClick={() => {
        controller.update(d.id, { style: styleFor(d.tool) });
        done();
      }}
    />
    <MenuItem
      label="Save as default"
      testId="drawing-template-save"
      onClick={() => {
        saveDefaultStyle(d.tool, d.style);
        toast(`New ${toolDef(d.tool)?.label.toLowerCase() ?? 'drawing'}s start with this style.`);
        done();
      }}
    />
    <MenuItem
      label="Reset default"
      testId="drawing-template-reset"
      onClick={() => {
        clearDefaultStyle(d.tool);
        controller.update(d.id, { style: styleFor(d.tool) });
        done();
      }}
    />
  </>
);

// ---------------------------------------------------------------------------
// Floating toolbar
// ---------------------------------------------------------------------------

const ColourBar: React.FC<{ color: string | undefined; many?: string[] | null }> = ({ color, many }) => (
  <span className="tv-checker pointer-events-none absolute bottom-[7px] left-1/2 h-[4px] w-[20px] -translate-x-1/2 overflow-hidden rounded-[1px]">
    <span className="block h-full w-full" style={{ background: many ? `linear-gradient(to right, ${many.join(', ')})` : color ?? 'transparent' }} />
  </span>
);

const FloatingToolbar: React.FC<{
  controller: DrawingController;
  drawing: Drawing;
  interval: string;
  hostRef: React.RefObject<HTMLDivElement | null>;
  compact: boolean;
  onSettings: () => void;
  onCreateAlert?: (price: number | null) => void;
}> = ({ controller, drawing, interval, hostRef, compact, onSettings, onCreateAlert }) => {
  const prefs = useDrawingPrefs();
  const barRef = useRef<HTMLDivElement | null>(null);
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const [pop, setPop] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [, force] = useState(0);

  useLayoutEffect(() => {
    // The first render does not know the bar's own width yet.
    force((n) => n + 1);
  }, [drawing.tool]);
  useEffect(() => {
    const onResize = () => force((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const keys = colourKeys(drawing);
  const s = drawing.style;
  const id = drawing.id;
  // A tool with several lines sets them together from the toolbar (TradingView's collected line width, colours, backgrounds).
  const toolKeys = toolDef(drawing.tool);
  const first = (list: string[] | undefined, fallback: string): unknown => s[list?.[0] ?? fallback];
  const all = (list: string[] | undefined, fallback: string, value: unknown): DrawingStyle => Object.fromEntries((list ?? [fallback]).map((k) => [k, value]));
  const firstLevel = LEVEL_KEYS.flatMap((k) => (Array.isArray(s[k]) ? (s[k] as FibLevel[]) : [])).find((l) => l.on);
  const widthNow = typeof first(toolKeys?.widthKeys, 'width') === 'number' ? (first(toolKeys?.widthKeys, 'width') as number) : firstLevel?.width ?? 1;
  const colorNow = (first(toolKeys?.colorKeys, 'color') as string | undefined) ?? firstLevel?.color;
  const fillNow = first(toolKeys?.fillKeys, 'fill') as string | undefined;
  const locked = !!drawing.locked;

  const host = hostRef.current?.getBoundingClientRect();
  const barWidth = barRef.current?.offsetWidth ?? (compact ? 300 : 435);
  const limit = (p: { x: number; y: number }) => ({
    x: clamp(p.x, 4, Math.max(4, (host?.width ?? 0) - barWidth - 4)),
    y: clamp(p.y, 4, Math.max(4, (host?.height ?? 0) - 42)),
  });
  // On a phone the legend's lines run across the top of the chart: the toolbar opens under them, not on them.
  const underLegend = (() => {
    if (window.innerWidth >= 768 || !host) return 11;
    const lines = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="legend-symbol"], [data-testid="legend-ohlc"]')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.left >= host.left && r.right <= host.right + 1 && r.top >= host.top;
    });
    return lines.length > 0 ? Math.round(Math.max(...lines.map((el) => el.getBoundingClientRect().bottom)) - host.top) + 4 : 44;
  })();
  // TradingView opens it with its left edge on the middle of the window, 11px under the top toolbar.
  const pos = limit(dragPos ?? prefs.toolbarPos ?? { x: window.innerWidth / 2 - (host?.left ?? 0), y: underLegend });

  const open = (name: string) => {
    if (pop === name) {
      close();
      return;
    }
    controller.endEdit();
    controller.beginEdit();
    setPop(name);
  };
  const close = () => {
    controller.endEdit();
    setPop(null);
  };
  const setStyle = (patch: DrawingStyle) => controller.update(id, { style: patch }, false);
  const ref = (name: string) => (el: HTMLButtonElement | null) => {
    buttons.current[name] = el;
  };
  const button = (name: string, label: string, children: React.ReactNode, onClick: () => void, extra: { wide?: boolean; pressed?: boolean; disabled?: boolean } = {}) => (
    <button
      ref={ref(name)}
      type="button"
      className={cx('tv-float-btn', extra.wide ? 'w-[69px] justify-start' : 'w-[38px]')}
      data-open={pop === name || undefined}
      data-testid={`drawing-bar-${name}`}
      data-tip={label}
      data-tip-side="bottom"
      aria-label={label}
      aria-pressed={extra.pressed}
      disabled={extra.disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
  const popProps = (name: string) => ({ open: pop === name, onClose: close, anchor: buttons.current[name] ?? null, offset: 2 });

  return (
    <div
      ref={barRef}
      className="tv-float-bar"
      style={{ left: pos.x, top: pos.y }}
      data-testid="drawing-toolbar-floating" data-snapshot-skip=""
      data-drawing={id}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {!compact && (
        <div
          className="flex h-[38px] w-[24px] flex-none cursor-grab items-center justify-center text-tv-faint active:cursor-grabbing"
          data-testid="drawing-bar-handle"
          aria-hidden="true"
          onPointerDown={(e) => {
            e.preventDefault();
            drag.current = { px: e.clientX, py: e.clientY, x: pos.x, y: pos.y };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d) setDragPos({ x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py });
          }}
          onPointerUp={(e) => {
            if (!drag.current) return;
            drag.current = null;
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              /* the pointer is gone */
            }
            if (dragPos) drawingPrefs.set({ toolbarPos: limit(dragPos) });
            setDragPos(null);
          }}
        >
          <ToolIcon name="dragHandle" size={28} />
        </div>
      )}
      {!compact && button('templates', 'Templates', <ToolIcon name="templates" size={28} />, () => open('templates'))}
      {keys.line &&
        button(
          'color',
          'Line tool colors',
          <>
            <ToolIcon name="pencil" size={16} className="absolute left-[11px] top-[8px]" />
            <ColourBar color={colorNow} many={levelColours(drawing)} />
          </>,
          () => open('color')
        )}
      {keys.fill &&
        button(
          'fill',
          'Background color',
          <>
            <ToolIcon name="bucket" size={22} className="absolute left-[8px] top-[5px]" />
            <ColourBar color={s.fillOn === false ? undefined : fillNow} />
          </>,
          () => open('fill')
        )}
      {keys.text &&
        button(
          'text',
          'Text color',
          <>
            <ToolIcon name="textColor" size={15} className="absolute left-[11.5px] top-[9px]" />
            <ColourBar color={s.textColor} />
          </>,
          () => open('text')
        )}
      {keys.width &&
        button(
          'width',
          'Line tool width',
          <>
            <span className="flex h-[28px] w-[28px] flex-none items-center justify-center pl-[5px]">
              <span className="block w-[18px] rounded-[1px] bg-current" style={{ height: Math.max(1, Math.min(4, widthNow)) }} />
            </span>
            <span className="ml-[7px] tabular-nums">{widthNow}px</span>
          </>,
          () => open('width'),
          { wide: true }
        )}
      {keys.size &&
        button(
          'size',
          'Font size',
          <span className="w-full pl-[12px] text-left tabular-nums">{s.fontSize ?? 14}</span>,
          () => open('size'),
          { wide: true }
        )}
      {keys.lineStyle && !compact && button('style', 'Style', <StyleSample dash={LINE_STYLE_ROWS.find((r) => r.id === (s.lineStyle ?? 0))?.dash} />, () => open('style'))}
      {button('settings', 'Settings', <ToolIcon name="gear" size={28} />, onSettings)}
      {!compact &&
        onCreateAlert &&
        button('alert', 'Add alert', <ToolIcon name="addAlert" size={28} />, () => onCreateAlert(drawing.points[0] ? Number(controller.formatPrice(drawing.points[0].price).replace(/,/g, '')) : null))}
      {button('lock', locked ? 'Unlock' : 'Lock', <ToolIcon name={locked ? 'lock' : 'unlock'} size={28} />, () => controller.update(id, { locked: !locked }), { pressed: locked })}
      {button('remove', 'Remove', <ToolIcon name="trash" size={28} />, () => controller.remove(id))}
      {button('more', 'More', <ToolIcon name="dotsMore" size={28} />, () => open('more'))}

      <Popover {...popProps('templates')} minWidth={200} testId="drawing-templates-menu">
        {templateItems(controller, drawing, close)}
      </Popover>
      <Popover {...popProps('color')} className="!p-0">
        <ColorPopup value={colorNow ?? '#2962FF'} onChange={(color) => setStyle(lineColourPatch(drawing, color))} />
      </Popover>
      <Popover {...popProps('fill')} className="!p-0">
        <ColorPopup value={fillNow ?? 'rgba(41, 98, 255, 0.2)'} onChange={(fill) => setStyle({ ...all(toolKeys?.fillKeys, 'fill', fill), fillOn: true })} />
      </Popover>
      <Popover {...popProps('text')} className="!p-0">
        <ColorPopup value={s.textColor ?? '#2962FF'} onChange={(textColor) => setStyle({ textColor })} />
      </Popover>
      <Popover {...popProps('width')} width={79} className="!px-0" testId="drawing-width-menu">
        {[1, 2, 3, 4].map((w) => (
          <button
            key={w}
            type="button"
            role="menuitem"
            className="tv-menu-item !gap-[10px] !rounded-none !px-[12px]"
            data-active={widthNow === w || undefined}
            data-testid="drawing-width"
            data-width={w}
            onClick={() => {
              // The levels that carry their own width follow (TradingView's collected line width).
              setStyle(oneWidth(s, toolKeys?.widthKeys ?? ['width'], w));
              close();
            }}
          >
            <span className="block w-[20px] flex-none rounded-[1px] bg-current" style={{ height: w }} />
            <span className="tabular-nums">{w}px</span>
          </button>
        ))}
      </Popover>
      <Popover {...popProps('size')} width={79} className="!px-0" testId="drawing-size-menu">
        {FONT_SIZES.map((size) => (
          <button
            key={size}
            type="button"
            role="menuitem"
            className="tv-menu-item !rounded-none !px-[12px]"
            data-active={(s.fontSize ?? 14) === size || undefined}
            data-testid="drawing-size"
            onClick={() => {
              setStyle({ fontSize: size });
              close();
            }}
          >
            <span className="tabular-nums">{size}</span>
          </button>
        ))}
      </Popover>
      <Popover {...popProps('style')} width={135} className="!px-0" testId="drawing-style-menu">
        {LINE_STYLE_ROWS.map((row) => (
          <button
            key={row.id}
            type="button"
            role="menuitem"
            className="tv-menu-item !gap-[10px] !rounded-none !px-[12px]"
            data-active={(s.lineStyle ?? 0) === row.id || undefined}
            data-testid={`drawing-style-${row.id}`}
            onClick={() => {
              setStyle({ lineStyle: row.id });
              close();
            }}
          >
            <svg width="20" height="28" viewBox="0 0 20 28" aria-hidden="true" className="flex-none">
              <line x1="0" y1="14.5" x2="20" y2="14.5" stroke="currentColor" strokeWidth="1" strokeDasharray={row.dash} />
            </svg>
            <span>{row.label}</span>
          </button>
        ))}
      </Popover>
      <Popover {...popProps('more')} width={212} className="tv-menu-ctx" testId="drawing-more-menu">
        <OrderMenu controller={controller} id={id} done={close} />
        <VisibilityMenu controller={controller} id={id} interval={interval} done={close} />
        <MenuSeparator />
        {!toolDef(drawing.tool)?.noClone && (
          <>
            <MenuItem
              icon={<ToolIcon name="treeClone" size={28} />}
              label="Clone"
              hint="Ctrl + Drag"
              testId="drawing-clone"
              onClick={() => {
                close();
                controller.clone(id);
              }}
            />
            <MenuItem
              icon={null}
              label="Copy"
              hint="Ctrl + C"
              testId="drawing-copy"
              onClick={() => {
                controller.copy(id);
                close();
              }}
            />
          </>
        )}
        <MenuSeparator />
        <MenuItem
          icon={<ToolIcon name="eyeOff" size={28} />}
          label="Hide"
          testId="drawing-hide"
          onClick={() => {
            close();
            controller.update(id, { hidden: true });
            controller.select(null);
          }}
        />
      </Popover>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Inline text editor
// ---------------------------------------------------------------------------

/** Where the text box of each text tool sits relative to its anchor, and its padding (as shapes.ts draws it). */
interface TextBoxSpec {
  /** Which edge of the box sits on its point: -1 left / top, 0 centre, 1 right / bottom. */
  ax: number;
  ay: number;
  pad: [number, number];
  dx: number;
  dy: number;
  /** Line pitch; 1.3 times the size when left out. */
  lineHeight?: number;
  /** The text wraps at this width (the box is that wide when `fixed`). */
  wrap?: number;
  fixed?: boolean;
  center?: boolean;
  /** The box is placed from the drawing's own text box instead of its first point. */
  fromLabel?: boolean;
}

/** Where a tool's text is written: the box its text is drawn in. */
function textBoxSpec(drawing: Drawing): TextBoxSpec {
  const size = drawing.style.fontSize ?? 14;
  switch (drawing.tool) {
    case 'note':
      return { ax: -1, ay: 1, pad: [8, 5], dx: 14, dy: -12 };
    case 'callout':
      return { ax: 0, ay: 0, pad: [10, 6], dx: 0, dy: 0 };
    case 'comment':
      // Its balloon stands on the point: 12px beside the text, the size / 1.3 over and under it, lines of the size.
      return { ax: -1, ay: 1, pad: [12, Math.round(size / 1.3)], dx: 0, dy: 0, lineHeight: size, fromLabel: true };
    case 'pin':
      // The balloon over the pin: 236 wide, 12px inside, lines 5px apart.
      return { ax: -1, ay: -1, pad: [12, 9.5], dx: 0, dy: 0, lineHeight: size + 5, wrap: 212, fixed: true, fromLabel: true };
    case 'signpost':
      return { ax: 0, ay: (typeof drawing.style.position === 'number' ? drawing.style.position : 50) >= 0 ? -1 : 1, pad: [8, 4.5], dx: 0, dy: 0, lineHeight: size + 3, wrap: 134, center: true, fromLabel: true };
    default:
      return { ax: -1, ay: -1, pad: [6, 4], dx: 0, dy: 0 };
  }
}

/** The icons of the table's menu rows (pretty/tablecontext-menu). */
const TRASH =
  'M18 7h5v1h-2.01l-1.33 14.64a1.5 1.5 0 0 1-1.5 1.36H9.84a1.5 1.5 0 0 1-1.49-1.36L7.01 8H5V7h5V6c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v1Zm-6-2a1 1 0 0 0-1 1v1h6V6a1 1 0 0 0-1-1h-4ZM8.02 8l1.32 14.54a.5.5 0 0 0 .5.46h8.33a.5.5 0 0 0 .5-.46L19.99 8H8.02Z';
const TableIcon: React.FC<{ d: string }> = ({ d }) => (
  <span className="tv-icon" style={{ width: 28, height: 28 }} aria-hidden="true">
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28">
      <path fill="currentColor" d={d} />
    </svg>
  </span>
);

/** The tools whose drawing goes when its text is left empty (TradingView's shouldBeRemovedOnDeselect). */
const goesWhenEmpty = (d: Drawing): boolean => d.tool === 'text' || d.tool === 'comment' || (d.tool === 'signpost' && !d.style.showImage);

const TextEditor: React.FC<{
  controller: DrawingController;
  drawing: Drawing;
  hostRef: React.RefObject<HTMLDivElement | null>;
  onDone: () => void;
}> = ({ controller, drawing, hostRef, onDone }) => {
  const id = drawing.id;
  // A table is written in cell by cell.
  const part = drawing.tool === 'table' ? controller.activePart(id) : null;
  const [text, setText] = useState(part ? tableCellText(drawing, part) : drawing.text ?? '');
  const area = useRef<HTMLTextAreaElement | null>(null);
  const done = useRef(false);

  useEffect(() => {
    controller.setEditing(id);
    const el = area.current;
    if (el) {
      el.focus();
      el.select();
    }
    return () => controller.setEditing(null);
  }, [controller, id]);

  const finish = (keep: boolean, next?: number[]) => {
    if (done.current) return;
    done.current = true;
    const value = text.replace(/\s+$/, '');
    if (keep) {
      if (part) {
        if (value !== tableCellText(drawing, part)) controller.update(id, { data: withTableCell(drawing, part, value) });
      } else if (!value && goesWhenEmpty(drawing)) controller.remove(id);
      else if (value !== (drawing.text ?? '')) controller.update(id, { text: value });
    } else if (!part && !(drawing.text ?? '') && goesWhenEmpty(drawing)) controller.remove(id);
    // Tab goes on to the next cell: the editor opens again there.
    if (next) controller.setPart(id, next);
    else onDone();
  };

  const host = hostRef.current?.getBoundingClientRect();
  if (!host) return null;
  const size = drawing.style.fontSize ?? 14;
  const font = `${drawing.style.italic ? 'italic ' : ''}${drawing.style.bold ? 'bold ' : ''}${size}px ${CHART_FONT}`;
  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Tab' && part) {
      e.preventDefault();
      const table = tableOf(drawing.data?.table);
      finish(true, nextCell(table.cells.length, table.widths.length, [part[0], part[1]], e.shiftKey));
    }
  };

  if (drawing.tool === 'table') {
    const cell = controller.partRect(id);
    if (!part || !cell) return null;
    const align = drawing.style.horzAlign === 2 ? 'right' : drawing.style.horzAlign === 1 ? 'center' : 'left';
    return (
      <textarea
        ref={area}
        value={text}
        spellCheck={false}
        data-testid="drawing-text-editor"
        data-cell={`${part[0]},${part[1]}`}
        className="absolute z-[22] resize-none overflow-hidden border-0 bg-transparent outline-none"
        style={{
          left: Math.round(cell.left - host.left) + 1,
          top: Math.round(cell.top - host.top) + 1,
          width: cell.width - 1,
          height: cell.height - 1,
          padding: `${8 - (size * 0.3) / 2}px 8px`,
          font,
          lineHeight: `${size * 1.3}px`,
          color: (drawing.style.textColor as string | undefined) ?? '#DBDBDB',
          textAlign: align,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
        onChange={(e) => setText(e.target.value.slice(0, 2000))}
        onBlur={() => finish(true)}
        onKeyDown={keys}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      />
    );
  }

  const spec = textBoxSpec(drawing);
  const anchors = controller.anchorsOf(id);
  const label = spec.fromLabel ? controller.clientBox(id) : null;
  const at = label ? { x: label.left, y: label.top } : drawing.tool === 'callout' ? anchors[1] ?? anchors[0] : anchors[0];
  if (!at) return null;
  const lineHeight = spec.lineHeight ?? Math.round(size * 1.3);
  const lines = spec.wrap ? wrapText(text, font, spec.wrap) : text.split('\n');
  let textWidth = 0;
  const ctx = document.createElement('canvas').getContext('2d');
  if (ctx) {
    ctx.font = font;
    for (const line of lines) textWidth = Math.max(textWidth, ctx.measureText(line).width);
  }
  const width = spec.fixed && spec.wrap ? spec.wrap + spec.pad[0] * 2 : Math.max(24, Math.ceil(textWidth) + spec.pad[0] * 2 + 6);
  const height = lineHeight * Math.max(1, lines.length) + spec.pad[1] * 2;
  const left = at.x - host.left + spec.dx - ((spec.ax + 1) / 2) * width;
  const top = at.y - host.top + spec.dy - ((spec.ay + 1) / 2) * height;

  return (
    <textarea
      ref={area}
      value={text}
      spellCheck={false}
      data-testid="drawing-text-editor"
      className="absolute z-[22] resize-none overflow-hidden rounded-[2px] border border-tv-accent bg-tv-bg/80 outline-none"
      style={{
        left: Math.round(left) - 1,
        top: Math.round(top) - 1,
        width: width + 2,
        height: height + 2,
        padding: `${spec.pad[1]}px ${spec.pad[0]}px`,
        font,
        lineHeight: `${lineHeight}px`,
        color: drawing.style.textColor ?? (drawing.tool === 'signpost' ? '#DBDBDB' : '#2962FF'),
        whiteSpace: spec.wrap ? 'pre-wrap' : 'pre',
        overflowWrap: spec.wrap ? 'anywhere' : undefined,
        textAlign: spec.center ? 'center' : undefined,
      }}
      onChange={(e) => setText(e.target.value.slice(0, 2000))}
      onBlur={() => finish(true)}
      onKeyDown={keys}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    />
  );
};

// ---------------------------------------------------------------------------
// The chart's drawing chrome
// ---------------------------------------------------------------------------

export const DrawingChrome: React.FC<DrawingChromeProps> = ({ chartId, interval, ui, setUi, hostRef, compact, onCreateAlert, onOpenObjectTree }) => {
  const controller = useDrawings(chartId);
  const selected = controller?.selected() ?? null;
  const menuDrawing = controller && ui.menu ? controller.get(ui.menu.id) : null;
  const settingsDrawing = controller && ui.settings ? controller.get(ui.settings) : null;
  const editDrawing = controller && ui.edit ? controller.get(ui.edit) : null;

  // The menu of a table is about the cell it was opened on.
  const menuKey = ui.menu ? `${ui.menu.id}:${ui.menu.x}:${ui.menu.y}` : '';
  useEffect(() => {
    if (controller && ui.menu) controller.pickPart(ui.menu.id, ui.menu.x, ui.menu.y);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, menuKey]);

  // A drawing that was removed takes its dialog, editor and menu with it.
  const stale = (!!ui.menu && !menuDrawing) || (!!ui.settings && !settingsDrawing) || (!!ui.edit && !editDrawing);
  useEffect(() => {
    if (stale && controller) {
      setUi((u) => ({
        settings: u.settings && controller.get(u.settings) ? u.settings : null,
        edit: u.edit && controller.get(u.edit) ? u.edit : null,
        menu: u.menu && controller.get(u.menu.id) ? u.menu : null,
      }));
    }
  }, [stale, controller, setUi]);

  if (!controller) return null;
  const closeMenu = () => setUi((u) => ({ ...u, menu: null }));
  const showBar = !!selected && !controller.activeTool() && !controller.options().hideAll && !selected.hidden && !editDrawing && !settingsDrawing;
  const name = menuDrawing ? menuDrawing.name ?? toolDef(menuDrawing.tool)?.label ?? 'drawing' : '';

  return (
    <>
      {showBar && selected && (
        <FloatingToolbar
          controller={controller}
          drawing={selected}
          interval={interval}
          hostRef={hostRef}
          compact={compact}
          onSettings={() => setUi((u) => ({ ...u, settings: selected.id, menu: null }))}
          onCreateAlert={onCreateAlert}
        />
      )}

      <Popover open={!!menuDrawing} onClose={closeMenu} point={ui.menu} width={292} className="tv-menu-ctx" testId="drawing-menu">
        {menuDrawing && (
          <>
            {menuDrawing.tool === 'table' &&
              (() => {
                // TradingView's tableActions, before all the others: the column and the row go beside the active cell.
                const table = tableOf(menuDrawing.data?.table);
                const cell = controller.activePart(menuDrawing.id);
                const set = (next: ReturnType<typeof tableOf>, at?: number[]): void => {
                  controller.update(menuDrawing.id, { data: { ...menuDrawing.data, table: next } });
                  if (at) controller.setPart(menuDrawing.id, at);
                  closeMenu();
                };
                return (
                  <>
                    <MenuItem icon={<TableIcon d="M6 5h1v18H6V5ZM16 14V9h1v5h5v1h-5v5h-1v-5h-5v-1h5Z" />} label="Add column to right" testId="drawing-menu-add-column" onClick={() => set(insertColumn(table, cell ? cell[1] : -1))} />
                    <MenuItem icon={<TableIcon d="M23 6v1H5V6h18ZM14 16v-5h1v5h5v1h-5v5h-1v-5H9v-1h5Z" />} label="Add row below" testId="drawing-menu-add-row" onClick={() => set(insertRow(table, cell ? cell[0] : -1))} />
                    {cell && (
                      <>
                        <MenuSeparator />
                        <MenuItem
                          icon={<TableIcon d={TRASH} />}
                          label="Remove row"
                          disabled={table.cells.length <= 1}
                          testId="drawing-menu-remove-row"
                          onClick={() => set(removeRow(table, cell[0]), [Math.min(cell[0], table.cells.length - 2), cell[1]])}
                        />
                        <MenuItem
                          icon={<TableIcon d={TRASH} />}
                          label="Remove column"
                          disabled={table.widths.length <= 1}
                          testId="drawing-menu-remove-column"
                          onClick={() => set(removeColumn(table, cell[1]), [cell[0], Math.min(cell[1], table.widths.length - 2)])}
                        />
                      </>
                    )}
                    <MenuSeparator />
                  </>
                );
              })()}
            {onCreateAlert && (
              <>
                <MenuItem
                  icon={<ToolIcon name="addAlert" size={28} />}
                  label={`Add alert on ${name.toLowerCase()}…`}
                  hint="Alt + A"
                  testId="drawing-menu-alert"
                  onClick={() => {
                    closeMenu();
                    const p = menuDrawing.points[0];
                    onCreateAlert(p ? Number(controller.formatPrice(p.price).replace(/,/g, '')) : null);
                  }}
                />
                <MenuSeparator />
              </>
            )}
            <SubMenu label="Template" icon={null} minWidth={200} testId="drawing-menu-template">
              {templateItems(controller, menuDrawing, closeMenu)}
            </SubMenu>
            <OrderMenu controller={controller} id={menuDrawing.id} done={closeMenu} />
            <VisibilityMenu controller={controller} id={menuDrawing.id} interval={interval} done={closeMenu} />
            {onOpenObjectTree && (
              <MenuItem
                icon={null}
                label="Object tree"
                testId="drawing-menu-tree"
                onClick={() => {
                  closeMenu();
                  onOpenObjectTree();
                }}
              />
            )}
            <MenuSeparator />
            {!toolDef(menuDrawing.tool)?.noClone && (
              <>
                <MenuItem
                  icon={<ToolIcon name="treeClone" size={28} />}
                  label="Clone"
                  hint="Ctrl + Drag"
                  testId="drawing-menu-clone"
                  onClick={() => {
                    closeMenu();
                    controller.clone(menuDrawing.id);
                  }}
                />
                <MenuItem
                  icon={null}
                  label="Copy"
                  hint="Ctrl + C"
                  testId="drawing-menu-copy"
                  onClick={() => {
                    controller.copy(menuDrawing.id);
                    closeMenu();
                  }}
                />
                <MenuSeparator />
              </>
            )}
            <MenuItem
              icon={<ToolIcon name={menuDrawing.locked ? 'lock' : 'unlock'} size={28} />}
              label={menuDrawing.locked ? 'Unlock' : 'Lock'}
              testId="drawing-menu-lock"
              onClick={() => {
                controller.update(menuDrawing.id, { locked: !menuDrawing.locked });
                closeMenu();
              }}
            />
            <MenuItem
              icon={<ToolIcon name="eyeOff" size={28} />}
              label="Hide"
              testId="drawing-menu-hide"
              onClick={() => {
                closeMenu();
                controller.update(menuDrawing.id, { hidden: true });
                controller.select(null);
              }}
            />
            <MenuItem
              icon={<ToolIcon name="trash" size={28} />}
              label="Remove"
              hint="Del"
              testId="drawing-menu-remove"
              onClick={() => {
                closeMenu();
                controller.remove(menuDrawing.id);
              }}
            />
            <MenuSeparator />
            <MenuItem
              icon={<ToolIcon name="gear" size={28} />}
              label="Settings…"
              testId="drawing-menu-settings"
              onClick={() => setUi((u) => ({ ...u, settings: menuDrawing.id, menu: null }))}
            />
            {menuDrawing.tool === 'barsPattern' && (
              <>
                {/* TradingView's additionalActions of the Bars pattern, placed after all the others. */}
                <MenuSeparator />
                {(['mirrored', 'flipped'] as const).map((key) => (
                  <MenuItem
                    key={key}
                    label={key === 'mirrored' ? 'Mirrored' : 'Flipped'}
                    checked={!!menuDrawing.style[key]}
                    testId={`drawing-menu-${key}`}
                    onClick={() => {
                      controller.update(menuDrawing.id, { style: { [key]: !menuDrawing.style[key] } });
                      closeMenu();
                    }}
                  />
                ))}
              </>
            )}
          </>
        )}
      </Popover>

      {settingsDrawing && (
        <DrawingSettingsModal
          key={settingsDrawing.id}
          controller={controller}
          drawing={settingsDrawing}
          onClose={() => setUi((u) => ({ ...u, settings: null }))}
        />
      )}

      {editDrawing && (
        <TextEditor
          key={`${editDrawing.id}:${(controller.activePart(editDrawing.id) ?? []).join(',')}`}
          controller={controller}
          drawing={editDrawing}
          hostRef={hostRef}
          onDone={() => setUi((u) => ({ ...u, edit: null }))}
        />
      )}
    </>
  );
};

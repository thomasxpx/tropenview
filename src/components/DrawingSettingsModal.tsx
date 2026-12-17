import React, { useEffect, useRef, useState } from 'react';
import type { DrawingController } from '../chart/drawings/controller';
import { clearDefaultStyle, saveDefaultStyle, styleFor } from '../chart/drawings/store';
import { Drawing, DrawingStyle, EMOJI_SECTIONS, FibLevel, StyleRow, oneColour, toolDef } from '../chart/drawings/types';
import type { IndicatorVisibility } from '../types';
import { alphaOf, toHex, withOpacity } from '../lib/color';
import { IMAGE_INVALID, imageSrc, storeImage } from '../services/content';
import { PASTE_IMAGE_TYPES } from '../shared/content';
import { Checkbox, ColorButton, cx, MenuItem, Modal, NumberField, OpacitySlider, Popover, Select, toast } from './ui';
import { TvIcon } from '../tv/Icon';
import { ToolIcon } from '../tv/toolIcons';

/**
 * Settings of one drawing, as TradingView's dialog (ref/tv/auth 42-45, 49-51):
 * Style / Text / Coordinates / Visibility tabs on a 378px dialog, 34px
 * controls on a 50px pitch, Template + Cancel + Ok in the footer. Changes show
 * on the chart at once; Cancel puts the drawing back as it was.
 */

type Tab = 'inputs' | 'style' | 'text' | 'coords' | 'visibility';

interface DrawingSettingsModalProps {
  controller: DrawingController;
  drawing: Drawing;
  onClose: () => void;
}

const VISIBILITY_ROWS: Array<{ key: keyof IndicatorVisibility; label: string; min: number; max: number }> = [
  { key: 'seconds', label: 'Seconds', min: 1, max: 59 },
  { key: 'minutes', label: 'Minutes', min: 1, max: 59 },
  { key: 'hours', label: 'Hours', min: 1, max: 24 },
  { key: 'days', label: 'Days', min: 1, max: 366 },
  { key: 'weeks', label: 'Weeks', min: 1, max: 52 },
  { key: 'months', label: 'Months', min: 1, max: 12 },
];

const EXTEND_OPTIONS = [
  { value: 0, label: "Don't extend" },
  { value: 1, label: 'Extend left line' },
  { value: 2, label: 'Extend right line' },
  { value: 3, label: 'Extend both lines' },
];
const STATS_OPTIONS = [
  { value: 0, label: 'Hidden' },
  { value: 1, label: 'Values' },
];
const FONT_SIZES = [10, 11, 12, 14, 16, 20, 24, 28, 32, 40].map((n) => ({ value: n, label: String(n) }));
const WIDTHS = [1, 2, 3, 4].map((n) => ({ value: n, label: `${n}px` }));
const POSITION_INPUTS = new Set<string>(['accountSize', 'risk']);
const TEXT_TOOLS = new Set(['text', 'note', 'callout']);
const NO_COORDS = new Set(['brush', 'highlighter', 'path', 'polyline']);
/** Tools whose text sits on a line and can be aligned along and across it. */
const ALIGN_TOOLS = new Set(['trendLine', 'ray', 'infoLine', 'extendedLine', 'arrow', 'hLine', 'hRay']);
const ALIGN_V = [
  { value: 0, label: 'Top' },
  { value: 1, label: 'Middle' },
  { value: 2, label: 'Bottom' },
];
/** A channel's label: over its upper line, between the lines, under its lower line (TradingView's titles). */
const ALIGN_V_CHANNEL = [
  { value: 0, label: 'Top' },
  { value: 1, label: 'Inside' },
  { value: 2, label: 'Bottom' },
];
const ALIGN_H = [
  { value: 0, label: 'Left' },
  { value: 1, label: 'Center' },
  { value: 2, label: 'Right' },
];
/** Space under the last row of each tab, as measured on ref/tv/auth 42-45. */
const TAB_BOTTOM: Record<Tab, number> = { inputs: 30, style: 30, text: 14, coords: 27, visibility: 14 };

const Row: React.FC<{ label?: React.ReactNode; labelWidth?: number; children?: React.ReactNode; testId?: string }> = ({ label, labelWidth = 106, children, testId }) => (
  <div className="flex min-h-[50px] items-center" data-testid={testId}>
    {label !== undefined && (
      <div className="min-w-0 flex-none pr-2 text-[14px] leading-[18px] text-tv-dim" style={children !== undefined ? { width: labelWidth } : undefined}>
        {label}
      </div>
    )}
    {children !== undefined && <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>}
  </div>
);

/** A label column wide enough for a study's long input names ("Bands Calculation Mode"); the short ones keep theirs. */
const fitLabel = (label: string, width: number): number => (label.length > 18 ? Math.max(width, Math.ceil(label.length * 7.4) + 14) : width);

const Section: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="tv-section flex h-[32px] items-center">{children}</div>;

/** TradingView's line-end picker of the trend tools: a plain end or an arrow. */
const EndButton: React.FC<{ side: 'left' | 'right'; value: number; onChange: (next: number) => void }> = ({ side, value, onChange }) => (
  <button
    type="button"
    className="tv-toggle-btn"
    aria-label={`${side === 'left' ? 'Left' : 'Right'} end: ${value === 1 ? 'arrow' : 'normal'}`}
    data-testid={`drawing-end-${side}`}
    data-value={value}
    onClick={() => onChange(value === 1 ? 0 : 1)}
  >
    <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" aria-hidden="true" style={side === 'right' ? { transform: 'scaleX(-1)' } : undefined}>
      {value === 1 ? <path d="M6.5 14.5h15M10.5 10.5l-4 4 4 4" /> : <path d="M10.5 14.5h11M8.5 16.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" />}
    </svg>
  </button>
);

const RangeTrack: React.FC<{ from: number; to: number; min: number; max: number; off: boolean }> = ({ from, to, min, max, off }) => {
  const pct = (v: number): number => (max > min ? ((v - min) / (max - min)) * 100 : 0);
  return (
    <span className={cx('relative mx-[16px] h-[6px] min-w-[60px] flex-1 rounded-full bg-tv-active', off && 'opacity-40')} aria-hidden="true">
      <span className="absolute top-0 h-full bg-[#dbdbdb]" style={{ left: `${pct(from)}%`, right: `${100 - pct(to)}%` }} />
      <span className="absolute top-1/2 h-[12px] w-[12px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black" style={{ left: `${pct(from)}%` }} />
      <span className="absolute top-1/2 h-[12px] w-[12px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black" style={{ left: `${pct(to)}%` }} />
    </span>
  );
};

export const DrawingSettingsModal: React.FC<DrawingSettingsModalProps> = ({ controller, drawing, onClose }) => {
  const def = toolDef(drawing.tool);
  const position = drawing.tool === 'longPosition' || drawing.tool === 'shortPosition';
  const textTool = TEXT_TOOLS.has(drawing.tool);
  const hasText = !!def && def.text !== undefined;
  const hasCoords = !NO_COORDS.has(drawing.tool) && drawing.tool !== 'emoji' && !position && !def?.noCoords;
  const hasInputs = position || (def?.inputs?.length ?? 0) > 0;
  const schema: StyleRow[] = def?.schema ?? [];
  const tabs: Array<{ id: Tab; label: string }> = [
    ...(hasInputs ? [{ id: 'inputs' as const, label: 'Inputs' }] : []),
    ...(schema.length > 0 && !textTool ? [{ id: 'style' as const, label: 'Style' }] : []),
    ...(hasText ? [{ id: 'text' as const, label: 'Text' }] : []),
    ...(hasCoords ? [{ id: 'coords' as const, label: 'Coordinates' }] : []),
    { id: 'visibility', label: 'Visibility' },
  ];
  const [tab, setTab] = useState<Tab>(tabs[0].id);
  const [renaming, setRenaming] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const templateRef = useRef<HTMLButtonElement | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiRef = useRef<HTMLButtonElement | null>(null);
  const imageInput = useRef<HTMLInputElement | null>(null);
  const settled = useRef(false);
  const id = drawing.id;

  useEffect(() => {
    controller.beginEdit();
    return () => {
      // Closed some other way (the chart went away): keep what was changed.
      if (!settled.current) controller.endEdit();
    };
  }, [controller]);

  if (!def) return null;
  const s = drawing.style;
  const setStyle = (patch: DrawingStyle) => controller.update(id, { style: patch }, false);
  const ok = () => {
    settled.current = true;
    controller.endEdit();
    onClose();
  };
  const cancel = () => {
    settled.current = true;
    controller.cancelEdit();
    onClose();
  };

  const colour = (key: string, fallback = '#2962FF'): string => (typeof s[key] === 'string' ? (s[key] as string) : fallback);
  const num = (key: string, fallback: number): number => (typeof s[key] === 'number' ? (s[key] as number) : fallback);
  const flag = (key: string): boolean => s[key] !== false && s[key] !== undefined;

  const hasExtend = schema.some((r) => r.t === 'check' && r.key === 'extendLeft') && schema.some((r) => r.t === 'check' && r.key === 'extendRight');
  const hasEnds = schema.some((r) => r.t === 'select' && r.key === 'leftEnd');
  let extendDone = false;
  let lineSeen = false;

  const renderRow = (row: StyleRow, i: number): React.ReactNode => {
    switch (row.t) {
      case 'section':
        return <Section key={i}>{row.label}</Section>;
      case 'image': {
        // TradingView's image row: the picture; a click on it picks another file, which takes the old one's width.
        const picture = drawing.data?.image as { id?: unknown } | undefined;
        const change = async (file: File): Promise<void> => {
          try {
            if (!PASTE_IMAGE_TYPES.includes(file.type)) throw new Error(IMAGE_INVALID);
            const image = await storeImage(file);
            const width = typeof drawing.style.cssWidth === 'number' && drawing.style.cssWidth > 0 ? drawing.style.cssWidth : image.width;
            controller.update(id, {
              data: { ...drawing.data, image: { id: image.id, width: image.width, height: image.height } },
              style: { cssWidth: Math.round(width), cssHeight: Math.max(1, Math.round((width * image.height) / image.width)) },
            });
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), 'error');
          }
        };
        return (
          <Row key={i} label={row.label} labelWidth={121} testId="drawing-settings-image">
            <button
              type="button"
              className="flex h-[64px] w-[96px] flex-none items-center justify-center overflow-hidden rounded-[6px] border border-tv-border p-[3px] hover:border-tv-muted"
              aria-label="Change image"
              data-testid="drawing-image-change"
              onClick={() => imageInput.current?.click()}
            >
              {/* Asked for as the chart asks for it, so that the browser keeps one copy of it. */}
              {typeof picture?.id === 'string' && <img src={imageSrc(picture.id)} crossOrigin="anonymous" alt="" className="max-h-full max-w-full object-contain" />}
            </button>
            <input
              ref={imageInput}
              type="file"
              accept="image/jpg,image/jpeg,image/png,image/webp"
              className="hidden"
              data-testid="drawing-image-file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void change(file);
              }}
            />
          </Row>
        );
      }
      case 'line': {
        const first = !lineSeen;
        lineSeen = true;
        const on = row.toggle ? flag(row.toggle) : true;
        // A study line tool keeps one transparency for all its lines: the swatch shows it, and its opacity slider sets it.
        const shown = row.alpha ? withOpacity(colour(row.color), 1 - num(row.alpha, 0) / 100) : colour(row.color);
        return (
          <Row
            key={i}
            testId="drawing-settings-line"
            labelWidth={row.toggle ? 121 : 106}
            label={row.toggle ? <Checkbox checked={on} label={row.label} onChange={(next) => setStyle({ [row.toggle as string]: next })} /> : row.label}
          >
            <ColorButton
              label={row.label}
              value={shown}
              testId="drawing-settings-color"
              onChange={(color) => setStyle(row.alpha ? { [row.color]: toHex(color), [row.alpha]: 100 - Math.round(alphaOf(color) * 100) } : { [row.color]: color })}
              {...(row.width ? { width: num(row.width, 1), onWidth: (width: number) => setStyle({ [row.width as string]: width }) } : {})}
              {...(row.style ? { lineStyle: num(row.style, 0), onLineStyle: (lineStyle: number) => setStyle({ [row.style as string]: lineStyle }) } : {})}
              sample={!!row.width}
              sampleColor={row.alpha ? toHex(colour(row.color)) : colour(row.color)}
            />
            {first && hasEnds && (
              <>
                <EndButton side="left" value={num('leftEnd', 0)} onChange={(leftEnd) => setStyle({ leftEnd })} />
                <EndButton side="right" value={num('rightEnd', 0)} onChange={(rightEnd) => setStyle({ rightEnd })} />
              </>
            )}
          </Row>
        );
      }
      case 'color': {
        const on = row.toggle ? flag(row.toggle) : true;
        return (
          <Row
            key={i}
            testId="drawing-settings-fill"
            labelWidth={row.toggle ? 121 : 106}
            label={row.toggle ? <Checkbox checked={on} label={row.label} onChange={(next) => setStyle({ [row.toggle as string]: next })} /> : row.label}
          >
            <ColorButton
              label={row.label}
              value={row.alpha ? withOpacity(colour(row.color), 1 - num(row.alpha, 0) / 100) : colour(row.color)}
              testId="drawing-settings-color"
              onChange={(color) => setStyle(row.alpha ? { [row.color]: toHex(color), [row.alpha]: 100 - Math.round(alphaOf(color) * 100) } : { [row.color]: color })}
            />
            {row.color2 && (
              <ColorButton label={`${row.label} 2`} value={colour(row.color2)} testId="drawing-settings-color2" onChange={(color) => setStyle({ [row.color2 as string]: color })} />
            )}
          </Row>
        );
      }
      case 'font':
        return (
          <Row key={i} label={row.label} labelWidth={106} testId="drawing-settings-font">
            <ColorButton label={row.label} value={colour(row.color, '#FFFFFF')} testId="drawing-font-color" onChange={(color) => setStyle({ [row.color]: color })} />
            <Select value={num(row.size, 12)} options={FONT_SIZES} width={76} testId="drawing-font-size" onChange={(size) => setStyle({ [row.size]: size })} />
            {!row.plain && (
              <>
                <button type="button" className="tv-toggle-btn text-[17px] font-bold leading-none" aria-label="Bold" aria-pressed={!!s.bold} data-testid="drawing-font-bold" onClick={() => setStyle({ bold: !s.bold })}>
                  B
                </button>
                <button
                  type="button"
                  className="tv-toggle-btn text-[18px] italic leading-none"
                  style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}
                  aria-label="Italic"
                  aria-pressed={!!s.italic}
                  data-testid="drawing-font-italic"
                  onClick={() => setStyle({ italic: !s.italic })}
                >
                  I
                </button>
              </>
            )}
          </Row>
        );
      case 'emoji': {
        // TradingView's emoji row: shown or not, the plate's colour, the emoji (picked from the icons).
        const on = flag(row.toggle);
        return (
          <Row
            key={i}
            testId="drawing-settings-emoji"
            labelWidth={121}
            label={<Checkbox checked={on} label={row.label} testId={`drawing-check-${row.toggle}`} onChange={(next) => setStyle({ [row.toggle]: next })} />}
          >
            <ColorButton label={row.label} value={colour(row.color)} disabled={!on} testId="drawing-settings-color" onChange={(color) => setStyle({ [row.color]: color })} />
            <button
              ref={emojiRef}
              type="button"
              className="tv-toggle-btn text-[20px] leading-none"
              aria-label="Emoji"
              disabled={!on}
              data-open={emojiOpen || undefined}
              data-testid="drawing-settings-emoji-button"
              onClick={() => setEmojiOpen((o) => !o)}
            >
              {typeof s[row.key] === 'string' ? (s[row.key] as string) : '🙂'}
            </button>
            <Popover open={emojiOpen} onClose={() => setEmojiOpen(false)} anchor={emojiRef.current} width={318} className="!p-[6px]" testId="drawing-settings-emoji-menu">
              <div className="max-h-[260px] overflow-y-auto">
                {EMOJI_SECTIONS.map((section) => (
                  <div key={section.title} className="flex flex-wrap">
                    {section.items.map((char) => (
                      <button
                        key={char}
                        type="button"
                        data-testid="drawing-settings-emoji-item"
                        data-emoji={char}
                        className={cx('flex h-[38px] w-[38px] items-center justify-center rounded-[6px] text-[24px] leading-none hover:bg-tv-hover', s[row.key] === char && 'bg-tv-active')}
                        onClick={() => {
                          setStyle({ [row.key]: char });
                          setEmojiOpen(false);
                        }}
                      >
                        {char}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </Popover>
          </Row>
        );
      }
      case 'width': {
        const on = row.toggle ? flag(row.toggle) : true;
        return (
          <Row
            key={i}
            testId="drawing-settings-width"
            labelWidth={row.toggle ? 121 : 106}
            label={row.toggle ? <Checkbox checked={on} label={row.label} onChange={(next) => setStyle({ [row.toggle as string]: next })} /> : row.label}
          >
            <Select value={num(row.key, 2)} options={WIDTHS} width={100} testId={`drawing-width-${row.key}`} onChange={(width) => setStyle({ [row.key]: width })} />
          </Row>
        );
      }
      case 'check': {
        if (hasExtend && (row.key === 'extendLeft' || row.key === 'extendRight')) {
          if (extendDone) return null;
          extendDone = true;
          return (
            <Row key={i} label="Extend" testId="drawing-settings-extend">
              <Select
                value={(s.extendLeft ? 1 : 0) + (s.extendRight ? 2 : 0)}
                options={EXTEND_OPTIONS}
                width={180}
                testId="drawing-extend"
                onChange={(v) => setStyle({ extendLeft: (v & 1) === 1, extendRight: (v & 2) === 2 })}
              />
            </Row>
          );
        }
        if (row.key === 'stats') {
          return (
            <React.Fragment key={i}>
              <Section>Info</Section>
              <Row label="Stats" testId="drawing-settings-stats">
                <Select value={s.stats ? 1 : 0} options={STATS_OPTIONS} width={180} testId="drawing-stats" onChange={(v) => setStyle({ stats: v === 1 })} />
              </Row>
            </React.Fragment>
          );
        }
        return (
          <Row
            key={i}
            testId="drawing-settings-check"
            label={<Checkbox checked={flag(row.key)} label={row.label} testId={`drawing-check-${row.key}`} onChange={(next) => setStyle({ [row.key]: next })} />}
          />
        );
      }
      case 'select':
        if (hasEnds && (row.key === 'leftEnd' || row.key === 'rightEnd')) return null;
        return (
          <Row key={i} label={row.label} labelWidth={fitLabel(row.label, 106)}>
            <Select value={num(row.key, row.options[0]?.value ?? 0)} options={row.options} width={180} testId={`drawing-select-${row.key}`} onChange={(v) => setStyle({ [row.key]: v })} />
          </Row>
        );
      case 'number':
        return (
          <Row
            key={i}
            labelWidth={row.toggle ? fitLabel(row.label, 121) + 29 : fitLabel(row.label, 121)}
            label={
              row.toggle ? (
                <Checkbox checked={flag(row.toggle)} label={row.label} testId={`drawing-check-${row.toggle}`} onChange={(next) => setStyle({ [row.toggle as string]: next })} />
              ) : (
                row.label
              )
            }
          >
            <NumberField value={num(row.key, 0)} min={row.min} max={row.max} step={row.step ?? 1} width={96} testId={`drawing-number-${row.key}`} onChange={(v) => setStyle({ [row.key]: v })} />
          </Row>
        );
      case 'levels': {
        const key = row.key ?? 'levels';
        const levels = (Array.isArray(s[key]) ? s[key] : []) as FibLevel[];
        const set = (at: number, patch: Partial<FibLevel>) => setStyle({ [key]: levels.map((l, n) => (n === at ? { ...l, ...patch } : l)) });
        return (
          <div key={i} className="grid grid-cols-2 gap-x-[14px] py-[3px]" data-testid="drawing-settings-levels" data-levels={key}>
            {levels.map((level, n) => (
              <div key={n} className="flex h-[42px] items-center gap-[11px]" data-testid="fib-level" data-on={level.on}>
                <Checkbox checked={level.on} onChange={(on) => set(n, { on })} />
                {row.labels ? (
                  <span className={cx('w-[94px] flex-none text-[14px] tabular-nums text-tv-dim', !level.on && 'opacity-50')} data-testid="fib-level-name">
                    {row.labels[n] ?? level.value}
                  </span>
                ) : (
                  <NumberField value={level.value} step={0.001} width={94} disabled={!level.on} onChange={(value) => set(n, { value })} />
                )}
                <ColorButton
                  label={`Level ${level.value}`}
                  value={level.color}
                  disabled={!level.on}
                  onChange={(color) => set(n, { color })}
                  {...(row.lines
                    ? { width: level.width ?? 2, onWidth: (width: number) => set(n, { width }), lineStyle: level.style ?? 0, onLineStyle: (style: number) => set(n, { style }), sample: true, sampleColor: level.color }
                    : {})}
                />
              </div>
            ))}
          </div>
        );
      }
      case 'opacity': {
        const on = row.toggle ? flag(row.toggle) : true;
        return (
          <Row
            key={i}
            testId="drawing-settings-opacity"
            labelWidth={121}
            label={row.toggle ? <Checkbox checked={on} label={row.label} testId={`drawing-check-${row.toggle}`} onChange={(next) => setStyle({ [row.toggle as string]: next })} /> : row.label}
          >
            {/* The slider shows opacity; the tool keeps TradingView's transparency. */}
            <OpacitySlider label={row.label} value={100 - num(row.key, 0)} disabled={!on} testId={`drawing-opacity-${row.key}`} onChange={(v) => setStyle({ [row.key]: 100 - v })} />
          </Row>
        );
      }
      case 'onecolor': {
        const keys = def?.colorKeys ?? ['color'];
        return (
          <Row key={i} label={row.label} labelWidth={121} testId="drawing-settings-onecolor">
            <ColorButton
              label={row.label}
              value={colour(keys[0], s.levels?.[0]?.color ?? '#2962FF')}
              testId="drawing-one-color"
              onChange={(color) => setStyle(oneColour(s, keys, color))}
            />
          </Row>
        );
      }
      default:
        return null;
    }
  };

  const precision = controller.pricePrecision();
  const setPoint = (at: number, patch: { time?: number; price?: number }) => {
    const points = drawing.points.map((p, n) => (n === at ? { ...p, ...patch } : p));
    if (points.some((p) => !Number.isFinite(p.time) || !Number.isFinite(p.price))) return;
    controller.update(id, { points }, false);
  };
  const pointRow = (at: number, label: string, what: 'both' | 'price' | 'time') => {
    const p = drawing.points[at];
    if (!p) return null;
    return (
      <Row key={at} label={label} labelWidth={111} testId="drawing-settings-point">
        {what !== 'time' && def.coordStyle && at === 0 && (
          <NumberField
            value={Number(num(def.coordStyle.key, 0).toFixed(2))}
            min={def.coordStyle.min}
            max={def.coordStyle.max}
            step={1}
            width={94}
            testId="drawing-point-price"
            onChange={(v) => setStyle({ [def.coordStyle!.key]: Math.max(def.coordStyle!.min, Math.min(def.coordStyle!.max, v)) })}
          />
        )}
        {what !== 'time' && !(def.coordStyle && at === 0) && (
          <NumberField value={Number(p.price.toFixed(precision))} step={Math.pow(10, -precision)} width={94} testId="drawing-point-price" onChange={(price) => setPoint(at, { price })} />
        )}
        {what !== 'price' && (
          <NumberField value={controller.barOf(p.time)} step={1} width={94} testId="drawing-point-bar" onChange={(bar) => setPoint(at, { time: controller.timeOfBar(Math.round(bar)) })} />
        )}
      </Row>
    );
  };

  const visibility = drawing.visibility;
  const setRule = (key: keyof IndicatorVisibility, rule: [boolean, number, number]) => controller.update(id, { visibility: { ...visibility, [key]: rule } }, false);

  const name = drawing.name ?? def.label;
  const styleRows = position ? schema.filter((r) => !(r.t === 'number' && POSITION_INPUTS.has(r.key))) : schema;
  const inputRows = schema.filter((r) => r.t === 'number' && POSITION_INPUTS.has(r.key));
  const wide = schema.some((r) => r.t === 'levels');

  return (
    <Modal
      title={
        <span className="flex items-center gap-[5px]">
          {renaming ? (
            <input
              autoFocus
              className="tv-input !h-[28px] w-[220px] !px-[5px] text-[14px] font-normal"
              defaultValue={name}
              data-testid="drawing-name-input"
              onBlur={(e) => {
                const next = e.target.value.trim();
                controller.update(id, { name: next && next !== def.label ? next.slice(0, 80) : undefined }, false);
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                e.stopPropagation();
              }}
            />
          ) : (
            <span className="truncate" data-testid="drawing-settings-title">
              {name}
            </span>
          )}
          {!renaming && (
            <button
              type="button"
              className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg text-tv-dim hover:bg-tv-hover"
              aria-label="Rename"
              data-testid="drawing-rename"
              onClick={() => setRenaming(true)}
            >
              <ToolIcon name="pencil" size={18} />
            </button>
          )}
        </span>
      }
      onClose={cancel}
      width={tab === 'visibility' ? 455 : wide && tab === 'style' ? 457 : 378}
      keepTop
      keepLeft
      testId="drawing-settings"
      footer={
        <>
          <button ref={templateRef} type="button" className="tv-select w-[100px]" data-open={templateOpen || undefined} data-testid="drawing-settings-template" onClick={() => setTemplateOpen((o) => !o)}>
            <span>Template</span>
            <TvIcon name="chevronDown" size={18} />
          </button>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" data-testid="drawing-settings-cancel" onClick={cancel}>
            Cancel
          </button>
          <button type="button" className="tv-primary" data-testid="drawing-settings-ok" onClick={ok}>
            Ok
          </button>
          <Popover open={templateOpen} onClose={() => setTemplateOpen(false)} anchor={templateRef.current} side="top" minWidth={190}>
            <MenuItem
              label="Apply default"
              testId="drawing-settings-apply-default"
              onClick={() => {
                setTemplateOpen(false);
                setStyle(styleFor(drawing.tool));
              }}
            />
            <MenuItem
              label="Save as default"
              testId="drawing-settings-save-default"
              onClick={() => {
                setTemplateOpen(false);
                saveDefaultStyle(drawing.tool, drawing.style);
                toast(`New ${def.label.toLowerCase()}s start with this style.`);
              }}
            />
            <MenuItem
              label="Reset default"
              testId="drawing-settings-reset-default"
              onClick={() => {
                setTemplateOpen(false);
                clearDefaultStyle(drawing.tool);
                setStyle(styleFor(drawing.tool));
              }}
            />
          </Popover>
        </>
      }
    >
      <div className="relative mx-5 flex h-[32px] flex-none gap-6" role="tablist">
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-[4px] rounded-[2px] bg-tv-active" aria-hidden="true" />
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} data-testid={`drawing-settings-tab-${t.id}`} onClick={() => setTab(t.id)} className="tv-utab">
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4" style={{ paddingBottom: TAB_BOTTOM[tab] }} data-testid="drawing-settings-body">
        {tab === 'inputs' && (
          <>
            {inputRows.map(renderRow)}
            {!position && (def.inputs ?? []).map(renderRow)}
            {position && drawing.points[0] && (
              <>
                <Row label="Entry price" labelWidth={121}>
                  <NumberField value={Number(drawing.points[0].price.toFixed(precision))} step={Math.pow(10, -precision)} width={96} testId="drawing-point-price" onChange={(price) => setPoint(0, { price })} />
                </Row>
                {drawing.points[1] && (
                  <Row label="Profit level" labelWidth={121}>
                    <NumberField value={Number(drawing.points[1].price.toFixed(precision))} step={Math.pow(10, -precision)} width={96} onChange={(price) => setPoint(1, { price })} />
                  </Row>
                )}
                {drawing.points[2] && (
                  <Row label="Stop level" labelWidth={121}>
                    <NumberField value={Number(drawing.points[2].price.toFixed(precision))} step={Math.pow(10, -precision)} width={96} onChange={(price) => setPoint(2, { price })} />
                  </Row>
                )}
              </>
            )}
          </>
        )}

        {tab === 'style' && styleRows.map(renderRow)}

        {tab === 'text' && (
          <>
            <div className="flex h-[50px] items-center gap-2" data-testid="drawing-settings-text-row">
              {!def.noTextColor && <ColorButton label="Text color" value={colour('textColor')} testId="drawing-text-color" onChange={(textColor) => setStyle({ textColor })} />}
              <Select value={num('fontSize', 14)} options={FONT_SIZES} width={100} testId="drawing-text-size" onChange={(fontSize) => setStyle({ fontSize })} />
              {!def.noBoldItalic && (
                <>
                  <button type="button" className="tv-toggle-btn text-[17px] font-bold leading-none" aria-label="Bold" aria-pressed={!!s.bold} data-testid="drawing-text-bold" onClick={() => setStyle({ bold: !s.bold })}>
                    B
                  </button>
                  <button
                    type="button"
                    className="tv-toggle-btn text-[18px] italic leading-none"
                    style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}
                    aria-label="Italic"
                    aria-pressed={!!s.italic}
                    data-testid="drawing-text-italic"
                    onClick={() => setStyle({ italic: !s.italic })}
                  >
                    I
                  </button>
                </>
              )}
            </div>
            <textarea
              className="tv-input mt-2 block !h-[108px] flex-none resize-none !py-[7px] leading-[20px]"
              value={drawing.text ?? ''}
              placeholder="Add text"
              autoFocus
              data-testid="drawing-text-input"
              onChange={(e) => controller.update(id, { text: e.target.value.slice(0, 2000) }, false)}
              // Typed keys are text, not shortcuts. Escape goes on to the dialog, which cancels.
              onKeyDown={(e) => {
                if (e.key !== 'Escape') e.stopPropagation();
              }}
            />
            {(ALIGN_TOOLS.has(drawing.tool) || def.textAlign) && (
              <Row label="Text alignment" labelWidth={114} testId="drawing-settings-align">
                <Select value={num('textV', 0)} options={def.textAlign === 'channel' ? ALIGN_V_CHANNEL : ALIGN_V} width={100} testId="drawing-text-v" onChange={(textV) => setStyle({ textV })} />
                <Select value={num('textH', def.textAlign === 'channel' ? 0 : 1)} options={ALIGN_H} width={100} testId="drawing-text-h" onChange={(textH) => setStyle({ textH })} />
              </Row>
            )}
            {textTool && <div className="pt-2">{schema.map(renderRow)}</div>}
            {!textTool && def.textRows && <div className="pt-2" data-testid="drawing-settings-text-rows">{def.textRows.map(renderRow)}</div>}
          </>
        )}

        {tab === 'coords' && (
          <>
            {drawing.points.map((_, at) =>
              pointRow(at, def.coordLabels?.[at] ?? `#${at + 1} (${def.coords === 'price' ? 'price' : def.coords === 'time' ? 'bar' : 'price, bar'})`, def.coords ?? 'both')
            )}
          </>
        )}

        {tab === 'visibility' && (
          <>
            <Row label={<Checkbox checked label="Ticks" onChange={() => undefined} />} />
            {VISIBILITY_ROWS.map((r) => {
              const rule = visibility?.[r.key] ?? [true, r.min, r.max];
              return (
                <div key={r.key} className="flex min-h-[50px] items-center" data-testid="drawing-settings-visibility">
                  <div className="w-[98px] flex-none">
                    <Checkbox checked={rule[0]} label={r.label} testId={`drawing-visibility-${r.key}`} onChange={(on) => setRule(r.key, [on, rule[1], rule[2]])} />
                  </div>
                  <NumberField value={rule[1]} min={r.min} max={rule[2]} width={100} disabled={!rule[0]} onChange={(v) => setRule(r.key, [rule[0], Math.round(v), rule[2]])} />
                  <RangeTrack from={rule[1]} to={rule[2]} min={r.min} max={r.max} off={!rule[0]} />
                  <NumberField value={rule[2]} min={rule[1]} max={r.max} width={100} disabled={!rule[0]} onChange={(v) => setRule(r.key, [rule[0], rule[1], Math.round(v)])} />
                </div>
              );
            })}
            <Row label={<Checkbox checked label="Ranges" onChange={() => undefined} />} />
          </>
        )}
      </div>
    </Modal>
  );
};

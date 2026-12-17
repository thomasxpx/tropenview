import React, { useEffect, useRef, useState } from 'react';
import { describeSymbol } from '../services/symbolMeta';
import {
  FillDef,
  IndicatorDef,
  InputDef,
  LevelDef,
  PlotDef,
  indicatorDef,
  instanceInputs,
  resolveFill,
  resolveLevel,
  resolvePlot, compareSymbol } from '../lib/indicators';
import type { IndicatorInstance, IndicatorVisibility, InputValue, PlotStyle } from '../types';
import { Checkbox, ColorButton, cx, MenuItem, Modal, NumberField, Popover, Select } from './ui';
import { TvIcon } from '../tv/Icon';

/**
 * Indicator settings, TradingView style: Inputs, Style and Visibility tabs.
 * Changes apply to the chart at once; Cancel puts the indicator back as it was.
 * (Built without a reference capture: TradingView gates this dialog for
 * anonymous users. It uses the chart settings dialog's chrome and controls.)
 */

type Tab = 'inputs' | 'style' | 'visibility';

interface IndicatorSettingsModalProps {
  instance: IndicatorInstance;
  onChange: (next: IndicatorInstance) => void;
  onOk: () => void;
  onCancel: () => void;
}

const PLOT_KINDS: Array<{ value: string; label: string }> = [
  { value: 'line', label: 'Line' },
  { value: 'stepline', label: 'Step line' },
  { value: 'histogram', label: 'Histogram' },
  { value: 'columns', label: 'Columns' },
  { value: 'area', label: 'Area' },
  { value: 'circles', label: 'Circles' },
  { value: 'cross', label: 'Cross' },
];

const PRECISIONS: Array<{ value: string; label: string }> = [
  { value: 'default', label: 'Default' },
  ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: String(n), label: String(n) })),
];

const VISIBILITY_ROWS: Array<{ key: keyof IndicatorVisibility; label: string; min: number; max: number }> = [
  { key: 'seconds', label: 'Seconds', min: 1, max: 59 },
  { key: 'minutes', label: 'Minutes', min: 1, max: 59 },
  { key: 'hours', label: 'Hours', min: 1, max: 24 },
  { key: 'days', label: 'Days', min: 1, max: 366 },
  { key: 'weeks', label: 'Weeks', min: 1, max: 52 },
  { key: 'months', label: 'Months', min: 1, max: 12 },
];

const Row: React.FC<{ label?: React.ReactNode; children?: React.ReactNode; testId?: string; full?: boolean }> = ({ label, children, testId, full }) => (
  <div className="flex min-h-[46px] items-center gap-3 py-[6px]" data-testid={testId}>
    <div className={cx('min-w-0 text-[14px] leading-[18px] text-tv-dim', full ? 'flex-1' : 'w-[168px] flex-none max-md:w-[132px]')}>{label}</div>
    {children !== undefined && <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>}
  </div>
);

const Section: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="tv-section pb-1 pt-4">{children}</div>;

export const IndicatorSettingsModal: React.FC<IndicatorSettingsModalProps> = ({ instance, onChange, onOk, onCancel }) => {
  const def = indicatorDef(instance.type);
  const hasInputs = !!def && def.inputs.length > 0;
  const [tab, setTab] = useState<Tab>(hasInputs ? 'inputs' : 'style');
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const defaultsRef = useRef<HTMLButtonElement | null>(null);
  if (!def) return null;

  const inputs = instanceInputs(def, instance);
  const compared = compareSymbol(instance);
  const setInput = (id: string, value: InputValue) => onChange({ ...instance, inputs: { ...instance.inputs, [id]: value } });
  const setStyle = (id: string, patch: Partial<PlotStyle>) =>
    onChange({ ...instance, styles: { ...instance.styles, [id]: { ...instance.styles?.[id], ...patch } } });
  const setVisibility = (key: keyof IndicatorVisibility, rule: [boolean, number, number]) =>
    onChange({ ...instance, visibility: { ...instance.visibility, [key]: rule } });

  const tabs: Array<{ id: Tab; label: string }> = [
    ...(hasInputs ? [{ id: 'inputs' as const, label: 'Inputs' }] : []),
    { id: 'style', label: 'Style' },
    { id: 'visibility', label: 'Visibility' },
  ];

  return (
    <Modal
      // A compared symbol's dialog carries its name, as TradingView's does.
      title={compared ? describeSymbol(compared).ticker : def.short}
      onClose={onCancel}
      width={460}
      testId="indicator-settings"
      footer={
        <>
          <button
            ref={defaultsRef}
            type="button"
            className="tv-quiet"
            data-testid="settings-defaults"
            onClick={() => setDefaultsOpen((o) => !o)}
          >
            Defaults
            <TvIcon name="chevronDown" size={18} />
          </button>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" data-testid="settings-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="tv-primary" data-testid="settings-ok" onClick={onOk}>
            Ok
          </button>
          <Popover open={defaultsOpen} onClose={() => setDefaultsOpen(false)} anchor={defaultsRef.current} side="top" minWidth={180}>
            <MenuItem
              label="Reset settings"
              testId="settings-reset"
              onClick={() => {
                setDefaultsOpen(false);
                onChange({ id: instance.id, type: instance.type, visible: instance.visible });
              }}
            />
          </Popover>
        </>
      }
    >
      <div className="flex flex-none gap-6 border-b border-tv-border px-5" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            data-testid={`settings-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={cx(
              '-mb-px flex h-[38px] items-center border-b-2 text-[14px]',
              tab === t.id ? 'border-tv-white font-semibold text-white' : 'border-transparent text-tv-dim hover:text-white'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-[260px] flex-1 overflow-y-auto px-5 pb-2 pt-2 md:max-h-[min(520px,calc(100vh-260px))]">
        {tab === 'inputs' && def.inputs.map((input) => <InputRow key={input.id} input={input} value={inputs[input.id]} onChange={(v) => setInput(input.id, v)} />)}

        {tab === 'style' && (
          <StyleTab def={def} instance={instance} setStyle={setStyle} onChange={onChange} />
        )}

        {tab === 'visibility' &&
          VISIBILITY_ROWS.map((r) => {
            const rule = instance.visibility?.[r.key] ?? [true, r.min, r.max];
            return (
              <Row
                key={r.key}
                testId="settings-visibility"
                label={<Checkbox checked={rule[0]} label={r.label} onChange={(on) => setVisibility(r.key, [on, rule[1], rule[2]])} />}
              >
                <NumberField value={rule[1]} min={r.min} max={rule[2]} width={72} disabled={!rule[0]} onChange={(v) => setVisibility(r.key, [rule[0], Math.round(v), rule[2]])} />
                <span className="h-px w-4 bg-tv-border" />
                <NumberField value={rule[2]} min={rule[1]} max={r.max} width={72} disabled={!rule[0]} onChange={(v) => setVisibility(r.key, [rule[0], rule[1], Math.round(v)])} />
              </Row>
            );
          })}
      </div>
    </Modal>
  );
};

/** The symbol of a Compare study: its full id, taken over on Enter or on leaving the field. */
const SymbolRow: React.FC<{ input: InputDef; value: string; onChange: (v: InputValue) => void }> = ({ input, value, onChange }) => {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (next && next !== value) onChange(next);
    else setText(value);
  };
  return (
    <Row label={input.name}>
      <input
        type="text"
        className="tv-input"
        style={{ width: 190 }}
        value={text}
        spellCheck={false}
        autoComplete="off"
        data-testid="settings-symbol"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
    </Row>
  );
};

const InputRow: React.FC<{ input: InputDef; value: InputValue; onChange: (v: InputValue) => void }> = ({ input, value, onChange }) => {
  if (input.type === 'bool') {
    return <Row full label={<Checkbox checked={value === true} label={input.name} onChange={onChange} testId="settings-bool" />} />;
  }
  if (input.type === 'symbol') return <SymbolRow input={input} value={String(value)} onChange={onChange} />;
  if (input.type === 'source' || input.type === 'select') {
    return (
      <Row label={input.name}>
        <Select
          value={String(value)}
          options={(input.options ?? []).map((o) => ({ value: o, label: o }))}
          onChange={onChange}
          width={input.type === 'source' ? 110 : 190}
          testId="settings-select"
        />
      </Row>
    );
  }
  return (
    <Row label={input.name}>
      <NumberField
        value={Number(value)}
        min={input.min}
        max={input.max}
        step={input.step ?? 1}
        width={110}
        testId="settings-input"
        onChange={(v) => onChange(input.type === 'int' ? Math.round(v) : v)}
      />
    </Row>
  );
};

const StyleTab: React.FC<{
  def: IndicatorDef;
  instance: IndicatorInstance;
  setStyle: (id: string, patch: Partial<PlotStyle>) => void;
  onChange: (next: IndicatorInstance) => void;
}> = ({ def, instance, setStyle, onChange }) => {
  const canvas = def.engine === 'canvas';
  return (
    <>
      {def.plots.map((plotDef: PlotDef) => {
        const plot = resolvePlot(plotDef, instance.styles?.[plotDef.id]);
        const lineLike = plot.kind === 'line' || plot.kind === 'stepline' || plot.kind === 'area';
        return (
          <Row
            key={plotDef.id}
            testId="settings-line"
            label={<Checkbox checked={plot.visible} label={plotDef.title} onChange={(visible) => setStyle(plotDef.id, { visible })} />}
          >
            {(plotDef.palette ?? [{ title: plotDef.title, color: plotDef.color }]).map((p, i) => (
              <ColorButton
                key={i}
                label={p.title}
                value={plot.colors[i]}
                testId="settings-color"
                onChange={(color) => {
                  const colors = [...plot.colors];
                  colors[i] = color;
                  setStyle(plotDef.id, plotDef.palette ? { colors } : { color });
                }}
                {...(lineLike && i === 0
                  ? {
                      width: plot.width ?? 1,
                      onWidth: (width: number) => setStyle(plotDef.id, { width }),
                      lineStyle: plot.lineStyle ?? 0,
                      onLineStyle: (lineStyle: number) => setStyle(plotDef.id, { lineStyle }),
                    }
                  : {})}
              />
            ))}
            {def.type !== 'PIVOTS' && plotDef.kind !== 'shape' && (
              <Select value={plot.kind} options={PLOT_KINDS} onChange={(kind) => setStyle(plotDef.id, { kind })} width={124} testId="settings-kind" />
            )}
          </Row>
        );
      })}

      {(def.levels ?? []).map((levelDef: LevelDef) => {
        const level = resolveLevel(levelDef, instance.styles?.[levelDef.id]);
        return (
          <Row
            key={levelDef.id}
            testId="settings-line"
            label={<Checkbox checked={level.visible} label={levelDef.title} onChange={(visible) => setStyle(levelDef.id, { visible })} />}
          >
            <ColorButton
              label={levelDef.title}
              value={level.color}
              onChange={(color) => setStyle(levelDef.id, { color })}
              width={level.width}
              onWidth={(width) => setStyle(levelDef.id, { width })}
              lineStyle={level.lineStyle}
              onLineStyle={(lineStyle) => setStyle(levelDef.id, { lineStyle })}
            />
            <NumberField value={level.value} step={1} width={84} onChange={(value) => setStyle(levelDef.id, { value })} />
          </Row>
        );
      })}

      {(def.fills ?? []).map((fillDef: FillDef) => {
        const fill = resolveFill(fillDef, instance.styles?.[fillDef.id]);
        return (
          <Row
            key={fillDef.id}
            testId="settings-line"
            label={<Checkbox checked={fill.visible} label={fillDef.title} onChange={(visible) => setStyle(fillDef.id, { visible })} />}
          >
            <ColorButton label={fillDef.title} value={fill.color} onChange={(color) => setStyle(fillDef.id, { color })} />
            {fill.color2 !== undefined && (
              <ColorButton label={`${fillDef.title} 2`} value={fill.color2} onChange={(color2) => setStyle(fillDef.id, { color2 })} />
            )}
          </Row>
        );
      })}

      {canvas && (
        <Row testId="settings-line" label="Opacity">
          <input
            type="range"
            min={10}
            max={100}
            value={Math.round((instance.opacity ?? 1) * 100)}
            aria-label="Opacity"
            data-testid="settings-opacity"
            onChange={(e) => onChange({ ...instance, opacity: Number(e.target.value) / 100 })}
            className="h-[4px] w-[160px] cursor-pointer accent-[#f2f2f2]"
          />
          <span className="w-10 text-[13px] tabular-nums text-tv-dim">{Math.round((instance.opacity ?? 1) * 100)}%</span>
        </Row>
      )}

      {!canvas && (
        <>
          <Section>Output values</Section>
          <Row label="Precision">
            <Select
              value={typeof instance.precision === 'number' ? String(instance.precision) : 'default'}
              options={PRECISIONS}
              onChange={(v) => onChange({ ...instance, precision: v === 'default' ? undefined : Number(v) })}
              width={110}
              testId="settings-precision"
            />
          </Row>
          <Row full label={<Checkbox checked={instance.labels !== false} label="Labels on price scale" onChange={(labels) => onChange({ ...instance, labels })} />} />
          <Row full label={<Checkbox checked={instance.values !== false} label="Values in status line" onChange={(values) => onChange({ ...instance, values })} />} />
          {def.inputs.length > 0 && (
            <>
              <Section>Input values</Section>
              <Row full label={<Checkbox checked={instance.args !== false} label="Inputs in status line" onChange={(args) => onChange({ ...instance, args })} />} />
            </>
          )}
        </>
      )}
    </>
  );
};

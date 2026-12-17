import React, { useEffect, useRef, useState } from 'react';
import { drawingHub, useDrawings } from '../chart/drawings/hub';
import { drawingPrefs } from '../chart/drawings/prefs';
import { Drawing, toolDef } from '../chart/drawings/types';
import { chartRegistry } from '../services/chartRegistry';
import { describeSymbol } from '../services/symbolMeta';
import { formatCompact, formatPrice } from '../lib/format';
import { compareSymbol, indicatorDef } from '../lib/indicators';
import { intervalDef } from '../lib/intervals';
import type { IndicatorInstance } from '../types';
import { cx, MenuItem, Popover, toast } from './ui';
import { TvIcon } from '../tv/Icon';
import { ToolIcon } from '../tv/toolIcons';

/**
 * TradingView's "Object tree and data window" panel (ref/tv/auth 52-54): the
 * main series, the indicators and every drawing of the focused chart, newest
 * first, with lock / hide / remove on the hovered row; and a data window with
 * the values of the last bar.
 */

interface ObjectTreeProps {
  chartId: string;
  symbol: string;
  interval: string;
  indicators: IndicatorInstance[];
  onToggleIndicator: (id: string) => void;
  onRemoveIndicator: (id: string) => void;
  onOpenIndicatorSettings: (id: string) => void;
}

const HeaderButton: React.FC<{ icon: string; label: string; disabled?: boolean; testId?: string; onClick?: () => void; innerRef?: React.Ref<HTMLButtonElement> }> = ({
  icon,
  label,
  disabled,
  testId,
  onClick,
  innerRef,
}) => (
  <button
    ref={innerRef}
    type="button"
    className={cx('tv-float-btn w-[38px]', disabled && '!opacity-30')}
    data-tip={label}
    data-tip-side="bottom"
    aria-label={label}
    data-testid={testId}
    disabled={disabled}
    onClick={onClick}
  >
    <ToolIcon name={icon} size={28} />
  </button>
);

const RowAction: React.FC<{ icon: string; label: string; on?: boolean; testId: string; onClick: () => void }> = ({ icon, label, on, testId, onClick }) => (
  <button
    type="button"
    className="tv-tree-action"
    data-on={on || undefined}
    aria-label={label}
    aria-pressed={on}
    data-tip={label}
    data-tip-side="top"
    data-testid={testId}
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
    onDoubleClick={(e) => e.stopPropagation()}
  >
    <ToolIcon name={icon} size={18} />
  </button>
);

const SERIES_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor"><path d="M9.500 5v3.500M9.500 18.500V23M7.500 8.500h4v10h-4zM18.500 4v5.500M18.500 15.500V21M16.500 9.500h4v6h-4z"/></svg>';
const STUDY_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor"><path d="M4.500 17.500 9 11l4.500 5.500 4-6 6 7"/></svg>';

const InlineIcon: React.FC<{ svg: string }> = ({ svg }) => <span className="tv-icon flex-none" style={{ width: 28, height: 28 }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;

function drawingTitle(d: Drawing): string {
  return d.name ?? toolDef(d.tool)?.label ?? d.tool;
}

export const ObjectTree: React.FC<ObjectTreeProps> = ({ chartId, symbol, interval, indicators, onToggleIndicator, onRemoveIndicator, onOpenIndicatorSettings }) => {
  const controller = useDrawings(chartId);
  const [tab, setTab] = useState<'tree' | 'data'>('tree');
  // Alt + D ("Open data window") opens this panel on its data tab; the app's key handler sends the event.
  useEffect(() => {
    const show = () => setTab('data');
    window.addEventListener('openview:data-window', show);
    return () => window.removeEventListener('openview:data-window', show);
  }, []);
  const [manageOpen, setManageOpen] = useState(false);
  const manageRef = useRef<HTMLButtonElement | null>(null);
  const [, tick] = useState(0);

  // The data window follows the last bar.
  useEffect(() => {
    if (tab !== 'data') return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [tab]);

  const meta = describeSymbol(symbol);
  const source = meta.exchange;
  const list = controller ? [...controller.drawings()].reverse() : [];
  const selected = controller?.selected() ?? null;
  const count = list.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="object-tree">
      <div className="flex h-[48px] flex-none items-end px-4">
        <div className="flex h-[34px] w-full gap-[3px] rounded-[8px] bg-tv-hover p-[3px]" role="tablist">
          {(
            [
              ['tree', 'Object tree'],
              ['data', 'Data window'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              data-testid={`object-tree-tab-${id}`}
              onClick={() => setTab(id)}
              className={cx('h-[28px] flex-1 rounded-[5px] text-[14px]', tab === id ? 'bg-[#464646] font-medium text-white' : 'text-tv-dim hover:text-white')}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'tree' && (
        <>
          <div className="flex h-[39px] flex-none items-center border-b border-tv-line px-2">
            <HeaderButton icon="treeGroup" label="Create a group of drawings" testId="object-tree-group" onClick={() => toast('Groups of drawings are not available in OpenView yet.')} />
            <HeaderButton icon="treeClone" label="Clone, Copy" disabled={!selected || !!toolDef(selected.tool)?.noClone} testId="object-tree-clone" onClick={() => selected && controller?.clone(selected.id)} />
            <HeaderButton icon="treeMove" label="Move to" disabled />
            <span className="flex-1" />
            <HeaderButton innerRef={manageRef} icon="treeManage" label="Manage layout drawings" testId="object-tree-manage" onClick={() => setManageOpen((o) => !o)} />
            <Popover open={manageOpen} onClose={() => setManageOpen(false)} anchor={manageRef.current} align="end" minWidth={220}>
              <MenuItem
                label={`Remove ${count} drawing${count === 1 ? '' : 's'}`}
                disabled={count === 0}
                testId="object-tree-remove-all"
                onClick={() => {
                  setManageOpen(false);
                  controller?.removeAll(!drawingPrefs.get().removeLocked);
                }}
              />
              <MenuItem
                label="Show all drawings"
                disabled={!list.some((d) => d.hidden)}
                onClick={() => {
                  setManageOpen(false);
                  list.filter((d) => d.hidden).forEach((d) => controller?.update(d.id, { hidden: false }));
                }}
              />
            </Popover>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pt-[6px]" role="tree" data-testid="object-tree-rows">
            <div className="tv-tree-row" role="treeitem" data-testid="object-tree-series">
              <InlineIcon svg={SERIES_ICON} />
              <span className="tv-tree-title min-w-0 flex-1 truncate pl-2 font-semibold">
                {meta.ticker} · {source}, {intervalDef(interval).legend}
              </span>
            </div>
            {indicators.map((inst) => (
              <div
                key={inst.id}
                className="tv-tree-row"
                role="treeitem"
                data-dim={!inst.visible || undefined}
                data-testid="object-tree-indicator"
                onDoubleClick={() => onOpenIndicatorSettings(inst.id)}
              >
                <InlineIcon svg={STUDY_ICON} />
                <span className="tv-tree-title min-w-0 flex-1 truncate pl-2">
                  {compareSymbol(inst) ? describeSymbol(compareSymbol(inst) as string).ticker : indicatorDef(inst.type)?.short ?? inst.type}
                  {inst.type === 'VOL' && meta.base ? ` · ${meta.base}` : ''}
                </span>
                <RowAction icon="treeHide" label={inst.visible ? 'Hide' : 'Show'} on={!inst.visible} testId="object-tree-hide" onClick={() => onToggleIndicator(inst.id)} />
                <RowAction icon="treeRemove" label="Remove" testId="object-tree-remove" onClick={() => onRemoveIndicator(inst.id)} />
              </div>
            ))}
            {list.map((d) => (
              <div
                key={d.id}
                className="tv-tree-row"
                role="treeitem"
                aria-selected={selected?.id === d.id}
                data-selected={selected?.id === d.id || undefined}
                data-dim={d.hidden || undefined}
                data-testid="object-tree-row"
                data-drawing={d.id}
                data-tool={d.tool}
                onClick={() => controller?.select(d.id)}
                onDoubleClick={() => controller?.openSettings(d.id)}
              >
                {d.tool === 'emoji' ? (
                  <span className="flex h-7 w-7 flex-none items-center justify-center text-[18px] leading-none">{d.text}</span>
                ) : (
                  <ToolIcon name={d.tool} size={28} />
                )}
                <span className="tv-tree-title min-w-0 flex-1 truncate pl-2">{drawingTitle(d)}</span>
                <RowAction icon="treeLock" label={d.locked ? 'Unlock' : 'Lock'} on={!!d.locked} testId="object-tree-lock" onClick={() => controller?.update(d.id, { locked: !d.locked })} />
                <RowAction icon="treeHide" label={d.hidden ? 'Show' : 'Hide'} on={!!d.hidden} testId="object-tree-hide" onClick={() => controller?.update(d.id, { hidden: !d.hidden })} />
                <RowAction icon="treeRemove" label="Remove" testId="object-tree-remove" onClick={() => controller?.remove(d.id)} />
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'data' && <DataWindow chartId={chartId} symbol={symbol} interval={interval} />}
    </div>
  );
};

const DataWindow: React.FC<{ chartId: string; symbol: string; interval: string }> = ({ chartId, symbol, interval }) => {
  const bars = chartRegistry.get(chartId)?.getBars() ?? [];
  const bar = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  const meta = describeSymbol(symbol);
  const precision = drawingHub.get(chartId)?.pricePrecision() ?? 2;
  if (!bar) return <div className="px-4 py-3 text-[14px] text-tv-muted">No data.</div>;
  const change = prev ? bar.close - prev.close : 0;
  const pct = prev && prev.close ? (change / prev.close) * 100 : 0;
  const up = bar.close >= bar.open;
  const rows: Array<[string, string, boolean?]> = [
    ['Date', new Date(bar.timestamp).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: intervalDef(interval).unit === 'd' ? undefined : 'short' })],
    ['Open', formatPrice(bar.open, precision), true],
    ['High', formatPrice(bar.high, precision), true],
    ['Low', formatPrice(bar.low, precision), true],
    ['Close', formatPrice(bar.close, precision), true],
    ['Change', `${change >= 0 ? '+' : '−'}${formatPrice(Math.abs(change), precision)} (${change >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%)`, true],
    ['Vol', formatCompact(bar.volume)],
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2" data-testid="data-window">
      <div className="flex h-[38px] items-center gap-2 text-[14px] font-semibold text-tv-dim">
        <TvIcon name="chevronDown" size={18} />
        {meta.ticker} · {intervalDef(interval).legend}
      </div>
      {rows.map(([label, value, coloured]) => (
        <div key={label} className="flex h-[30px] items-center justify-between text-[14px]">
          <span className="text-tv-dim">{label}</span>
          <span className={cx('tabular-nums', coloured ? (up ? 'text-tv-up' : 'text-tv-down') : 'text-tv-dim')}>{value}</span>
        </div>
      ))}
    </div>
  );
};

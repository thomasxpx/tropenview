import React, { useMemo, useState } from 'react';
/**
 * The Price Action Gym still runs on klinecharts (it was not ported in phase B),
 * so it keeps the old indicator picker with the klinecharts indicator names.
 */
type IndicatorCategory = 'technicals' | 'volume' | 'smc' | 'openview';

interface IndicatorDef {
  type: string;
  name: string;
  short: string;
  category: IndicatorCategory;
  description: string;
}

const INDICATOR_CATEGORIES: Array<{ id: IndicatorCategory; label: string }> = [
  { id: 'technicals', label: 'Technicals' },
  { id: 'volume', label: 'Volume' },
  { id: 'smc', label: 'Smart Money / ICT' },
  { id: 'openview', label: 'OpenView custom' },
];

const row = (type: string, name: string, category: IndicatorCategory, description: string): IndicatorDef => ({
  type, name, short: type, category, description,
});

const INDICATORS: IndicatorDef[] = [
  row('MA', 'Moving Average', 'technicals', 'Simple average of the close over each length.'),
  row('EMA', 'Moving Average Exponential', 'technicals', 'Average of the close that weights recent bars more.'),
  row('SMA', 'Smoothed Moving Average', 'technicals', 'Wilder-style smoothed average.'),
  row('BOLL', 'Bollinger Bands', 'technicals', 'Moving average with bands a number of standard deviations away.'),
  row('SAR', 'Parabolic SAR', 'technicals', 'Trailing stop-and-reverse dots that follow the trend.'),
  row('BBI', 'Bull and Bear Index', 'technicals', 'Average of four moving averages of different lengths.'),
  row('RSI', 'Relative Strength Index', 'technicals', 'Momentum oscillator from 0 to 100.'),
  row('MACD', 'Moving Average Convergence Divergence', 'technicals', 'Difference of two EMAs with a signal line and histogram.'),
  row('KDJ', 'Stochastic (KDJ)', 'technicals', 'Stochastic oscillator with K, D and the faster J line.'),
  row('CCI', 'Commodity Channel Index', 'technicals', 'Distance of price from its average, in mean deviations.'),
  row('WR', 'Williams %R', 'technicals', 'Where the close sits in the recent high-low range.'),
  row('ATR', 'Average True Range', 'technicals', 'Average bar range including gaps.'),
  row('DMI', 'Directional Movement Index', 'technicals', '+DI, -DI and ADX trend strength.'),
  row('ROC', 'Rate of Change', 'technicals', 'Percent change of the close over the length.'),
  row('MTM', 'Momentum', 'technicals', 'Close minus the close a number of bars ago.'),
  row('AO', 'Awesome Oscillator', 'technicals', 'Difference of a fast and a slow average of the bar midpoint.'),
  row('TRIX', 'TRIX', 'technicals', 'Rate of change of a triple-smoothed EMA.'),
  row('VOL', 'Volume', 'volume', 'Traded volume per bar.'),
  row('OBV', 'On Balance Volume', 'volume', 'Running total of volume, signed by the close direction.'),
  row('VP', 'Volume Profile (visible range)', 'volume', 'Volume by price for the bars on screen.'),
  row('SMC', 'Smart Money Concepts', 'smc', 'Order blocks, fair value gaps and structure breaks.'),
  row('SUPPLY_DEMAND', 'Supply and Demand Zones', 'smc', 'Zones left by strong displacement moves.'),
  row('LIQUIDITY_SWEEP', 'Liquidity Sweeps', 'smc', 'Wicks that take a swing high or low and close back inside.'),
  row('PREMIUM_DISCOUNT', 'Premium / Discount Zones', 'smc', 'The current range split at 50%.'),
  row('KILLZONES', 'ICT Sessions and Killzones', 'smc', 'Asian range with London and New York session windows.'),
  row('AVWAP', 'Anchored VWAP (auto swing)', 'openview', 'VWAP anchored to the last major swing.'),
  row('LIQUIDATION_HEATMAP', 'Liquidation Levels (estimate)', 'openview', 'Estimated liquidation clusters. A model, not exchange data.'),
  row('CIPHER_A', 'EMA Ribbon (Cipher A style)', 'openview', 'Eight-EMA ribbon with trend markers.'),
  row('CIPHER_B', 'WaveTrend and Money Flow (Cipher B style)', 'openview', 'WaveTrend oscillator with money flow.'),
  row('CVD', 'Cumulative Volume Delta', 'openview', 'Taker buy volume minus taker sell volume.'),
];

function unavailableReason(_def: IndicatorDef, _source: 'binance' | 'hyperliquid'): string | null {
  return null;
}

import { cx, Modal } from '../components/ui';
import { IconClose, IconSearch, IconStar, IconStarFilled } from '../components/icons';

/**
 * Indicators dialog: search on top, categories on the left, names on the
 * right. Clicking a name adds it to the chart; the star keeps a favourites list.
 */

interface IndicatorsModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Indicator types already on the chart. */
  activeTypes: string[];
  onAdd: (type: string) => void;
  /** When given, indicators on the chart get a remove button here too. */
  onRemove?: (type: string) => void;
  favourites?: string[];
  onToggleFavourite?: (type: string) => void;
  /** Data source of the chart, to flag indicators it cannot feed. */
  source?: 'binance' | 'hyperliquid';
}

type Category = 'favourites' | 'all' | IndicatorCategory;

function matches(def: IndicatorDef, q: string): boolean {
  if (!q) return true;
  const hay = `${def.name} ${def.short} ${def.type} ${def.description}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}

export const GymIndicatorsModal: React.FC<IndicatorsModalProps> = ({
  isOpen,
  onClose,
  activeTypes,
  onAdd,
  onRemove,
  favourites,
  onToggleFavourite,
  source = 'binance',
}) => {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<Category>('technicals');
  const canFavourite = !!favourites && !!onToggleFavourite;
  const favSet = useMemo(() => new Set(favourites ?? []), [favourites]);

  const list = useMemo(() => {
    const q = search.trim();
    if (q) return INDICATORS.filter((d) => matches(d, q));
    if (category === 'favourites') return INDICATORS.filter((d) => favSet.has(d.type));
    if (category === 'all') return INDICATORS;
    return INDICATORS.filter((d) => d.category === category);
  }, [search, category, favSet]);

  if (!isOpen) return null;

  const categoryButton = (id: Category, label: string, icon?: React.ReactNode) => (
    <button
      key={id}
      type="button"
      data-testid="indicator-category"
      data-category={id}
      onClick={() => {
        setCategory(id);
        setSearch('');
      }}
      className={cx(
        'flex h-[34px] flex-none items-center gap-2 rounded-[4px] px-3 text-left text-[14px] max-md:h-9 max-md:rounded-full md:w-full',
        category === id && !search.trim() ? 'bg-tv-hover text-tv-text' : 'text-tv-dim hover:bg-tv-hover hover:text-tv-text'
      )}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );

  return (
    <Modal title="Indicators, metrics and strategies" onClose={onClose} width={860} tall testId="indicators-dialog">
      <div className="relative flex-none border-y border-tv-line">
        <IconSearch size={20} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-tv-muted" />
        <input
          autoFocus
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-testid="indicator-search"
          className="h-[46px] w-full bg-transparent pl-[52px] pr-12 text-[16px] text-tv-text outline-none placeholder:text-tv-faint focus:outline-none focus-visible:outline-none"
        />
        {search && (
          <button
            type="button"
            className="tv-icon-btn absolute right-3 top-1/2 -translate-y-1/2"
            aria-label="Clear"
            onClick={() => setSearch('')}
          >
            <IconClose />
          </button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <nav className="no-scrollbar flex flex-none gap-1 border-tv-line p-2 max-md:overflow-x-auto max-md:border-b md:w-[214px] md:flex-col md:overflow-y-auto md:border-r">
          {canFavourite && categoryButton('favourites', 'Favourites', <IconStar size={16} className="flex-none" />)}
          <div className="tv-menu-label !px-3 max-md:hidden">Built-ins</div>
          {categoryButton('all', 'All')}
          {INDICATOR_CATEGORIES.map((c) => categoryButton(c.id, c.label))}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto py-1" data-testid="indicator-list">
          {list.length === 0 && (
            <div className="flex h-32 items-center justify-center px-6 text-center text-[14px] text-tv-muted">
              {category === 'favourites' && !search.trim()
                ? 'No favourites yet. Use the star next to an indicator to keep it here.'
                : 'No indicators match your search.'}
            </div>
          )}
          {list.map((def) => {
            const active = activeTypes.includes(def.type);
            const reason = unavailableReason(def, source);
            const fav = favSet.has(def.type);
            return (
              <div
                key={def.type}
                className="group flex h-[40px] items-center hover:bg-tv-hover max-md:h-12"
                data-testid="indicator-row"
                data-type={def.type}
                data-active={active ? 'true' : 'false'}
              >
                {canFavourite ? (
                  <button
                    type="button"
                    aria-label={fav ? `Remove ${def.name} from favourites` : `Add ${def.name} to favourites`}
                    onClick={() => onToggleFavourite?.(def.type)}
                    className={cx(
                      'flex h-full w-11 flex-none items-center justify-center',
                      fav ? 'text-[#f5a623]' : 'text-tv-faint opacity-0 hover:text-tv-dim group-hover:opacity-100 max-md:opacity-100'
                    )}
                  >
                    {fav ? <IconStarFilled size={16} /> : <IconStar size={16} />}
                  </button>
                ) : (
                  <span className="w-4 flex-none" />
                )}
                <button
                  type="button"
                  onClick={() => onAdd(def.type)}
                  title={reason ?? def.description}
                  data-testid="indicator-add"
                  className="flex h-full min-w-0 flex-1 items-center gap-3 pr-4 text-left"
                >
                  <span className="flex-none truncate text-[14px] text-tv-text max-md:min-w-0 max-md:flex-1">{def.name}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-tv-muted max-md:hidden">{def.description}</span>
                  {reason && <span className="tv-badge flex-none">not on Hyperliquid</span>}
                  {active && <span className="flex-none text-[12px] text-tv-accent">on chart</span>}
                </button>
                {active && onRemove && (
                  <button
                    type="button"
                    aria-label={`Remove ${def.name}`}
                    data-testid="indicator-remove"
                    onClick={() => onRemove(def.type)}
                    className="tv-icon-btn mr-2"
                  >
                    <IconClose />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
};

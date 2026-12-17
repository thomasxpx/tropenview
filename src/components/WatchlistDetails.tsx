/** The symbol details under the watchlist: the big price, the session, the performance tiles and the key stats. */
import React, { useRef } from 'react';
import { describeSymbol, useSymbolMetaVersion } from '../services/symbolMeta';
import { Quote, useQuote } from '../services/quotes';
import { PERF_PERIODS, useSymbolStats } from '../services/symbolStats';
import { useWatchlists, Watchlists } from '../services/watchlists';
import { DASH, formatCompact, formatFunding, formatPercent, formatPrice, formatSigned, formatUsd } from '../lib/format';
import { EXTRA_HOURS_NAME, formatAdaptiveTime } from '../shared/prepost';
import { MarketStatusIcon } from '../tv/marketStatus';
import { DerivativesBlock } from './DerivativesBlock';
import { cx, SymbolLogo } from './ui';
import { TvIcon } from '../tv/Icon';
import { PanelIcon } from '../tv/PanelIcon';
import { plain, useTick } from './WatchlistRow';

const STABLES = new Set(['USDT', 'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USD', 'DAI', 'USD1', 'USDP']);

const StatRow: React.FC<{ label: string; children: React.ReactNode; title?: string }> = ({ label, children, title }) => (
  <div className="tv-dt-item" title={title}>
    <span>{label}</span>
    <span>{children}</span>
  </div>
);

/** The big price, TradingView's `LastPrice`: the tick colours the whole number for 500 ms, then the changed digits. */
const BigPrice: React.FC<{ quote: Quote | undefined }> = ({ quote }) => {
  const text = quote ? formatPrice(quote.price, quote.precision) : DASH;
  const { head, tail, dir, flash } = useTick(text, quote?.price);
  const tone = dir === 'up' ? 'tv-dt-up' : 'tv-dt-down';
  return (
    <span className={cx('tv-dt-price', flash && dir && tone)} data-testid="details-price" data-flash={flash && dir ? dir : undefined} data-tick={dir ?? undefined}>
      {flash || !dir || !tail ? (
        text
      ) : (
        <>
          {head}
          <span className={tone}>{tail}</span>
        </>
      )}
    </span>
  );
};

/** TradingView's tile shades: under 5 %, under 10 %, and from 10 % on (bundle 16121). */
function perfLevel(v: number | null): string | undefined {
  if (v === null) return undefined;
  const a = Math.abs(v);
  return `${v >= 0 ? 'up' : 'down'}-${a >= 10 ? 'high' : a >= 5 ? 'medium' : 'low'}`;
}

export const DetailsPanel: React.FC<{ symbol: string; standalone?: boolean; onClose?: () => void }> = ({ symbol, standalone, onClose }) => {
  const quote = useQuote(symbol);
  useSymbolMetaVersion();
  const meta = describeSymbol(symbol);
  const stats = useSymbolStats(symbol);
  const detailsHeight = useWatchlists().detailsHeight;
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Perpetuals whose ticker carries funding, open interest and a mark price: Hyperliquid's and Bybit's.
  const isHl = (meta.source === 'hyperliquid' && !meta.spot) || (meta.source === 'bybit' && meta.kind === 'perp');

  const tone = !quote || quote.changePct === null || quote.changePct === 0 ? '' : quote.changePct > 0 ? 'tv-dt-up' : 'tv-dt-down';
  const funding = quote?.funding !== undefined ? formatFunding(quote.funding) : null;
  const fundingTone = quote?.funding === undefined || quote.funding === 0 ? '' : quote.funding > 0 ? 'tv-dt-up' : 'tv-dt-down';
  const low = quote?.low24h ?? null;
  const high = quote?.high24h ?? null;
  const rangePos = quote && low !== null && high !== null && high > low ? Math.max(0, Math.min(1, (quote.price - low) / (high - low))) : null;
  const volume24 =
    !quote || quote.volumeUsd === null
      ? DASH
      : isHl || meta.quote === 'USD' || meta.source === 'hyperliquid' || STABLES.has(meta.quote)
        ? formatUsd(quote.volumeUsd)
        : `${formatCompact(quote.volumeUsd)} ${meta.quote}`;
  const dayVol = stats?.dayVolume ?? null;
  const avgVol = stats?.avgVolume30 ?? null;
  const volShare = dayVol !== null && avgVol !== null && dayVol + avgVol > 0 ? dayVol / (dayVol + avgVol) : null;
  const TV_KIND: Record<string, string> = { index: 'Index', bond: 'Bond', economy: 'Economy', future: 'Futures', forex: 'Forex', other: 'Symbol' };
  const kind = meta.kind === 'spread' ? 'Spread' : meta.kind === 'spot' ? 'Spot' : meta.kind === 'stock' ? 'Common stock' : meta.kind === 'fund' ? 'ETF' : TV_KIND[meta.kind] ?? 'Perpetual';
  const category =
    meta.kind === 'stock' || meta.kind === 'fund'
      ? 'USA'
      : meta.source === 'tv'
        ? meta.listedExchange ?? meta.exchange
        : meta.category === 'crypto' ? 'Crypto' : meta.category === 'stocks' ? 'Stock' : meta.category === 'fx' ? 'Forex' : meta.category === 'indices' ? 'Index' : meta.category === 'commodities' ? 'Commodity' : 'Crypto';
  // TradingView's symbols trade in sessions: the state is the feed's own; every other market here never closes.
  const session = meta.source === 'tv' ? quote?.session ?? null : 'market';
  // The price of the pre-market, post-market or overnight session that runs now; TradingView's status block
  // (bundle 16121) shows it under the last price, with the session's name and the time of that price.
  const ext = meta.source === 'tv' ? quote?.ext ?? null : null;
  const sessionText = ext ? EXTRA_HOURS_NAME[ext.session] : session === 'market' ? 'Market open' : session === 'holiday' ? 'Holiday' : session ? 'Market closed' : '';
  const lastTime = meta.source === 'tv' && session && session !== 'market' ? quote?.lastTime ?? null : null;
  const currency = meta.source === 'tv' ? meta.quote : meta.quote || 'USD';

  /** The line between the list and the details moves, as between TradingView's two widgets. */
  const startSplit = (e: React.PointerEvent) => {
    const root = rootRef.current;
    const parent = root?.parentElement;
    if (!root || !parent) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = root.getBoundingClientRect().height;
    const max = parent.getBoundingClientRect().height - 160;
    const onMove = (ev: PointerEvent) => Watchlists.setDetailsHeight(Math.max(52, Math.min(max, h0 - (ev.clientY - y0))));
    const onUp = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  };

  return (
    <div
      ref={rootRef}
      className={cx('tv-dt', standalone ? 'flex-1' : 'tv-dt-split flex-none')}
      style={standalone ? undefined : { flexBasis: detailsHeight === null ? 'calc(50% + 2px)' : detailsHeight, maxHeight: 'calc(100% - 160px)' }}
      data-testid="symbol-details"
      data-symbol={symbol}
    >
      {!standalone && <div className="tv-dt-grip max-md:hidden" data-testid="details-grip" onPointerDown={startSplit} onDoubleClick={() => Watchlists.setDetailsHeight(null)} />}
      <div className="tv-dt-head">
        <SymbolLogo symbol={symbol} size={24} className="mr-2" />
        <span className="tv-dt-title" data-testid="details-ticker">
          {meta.ticker}
        </span>
        <span className="-mr-2 ml-auto flex flex-none items-center max-md:mr-0">
          <span className="tv-wl-btn cursor-default" aria-hidden="true">
            <PanelIcon name="details/metrics" size={28} />
          </span>
          <span className="tv-wl-btn cursor-default" aria-hidden="true">
            <PanelIcon name="details/note" size={28} />
          </span>
          <span className="tv-wl-btn cursor-default" aria-hidden="true">
            <PanelIcon name="wl/more" size={28} />
          </span>
          {standalone && onClose && (
            <button type="button" className="tv-wl-btn md:hidden" aria-label="Close" onClick={onClose}>
              <TvIcon name="closeDialog" size={18} />
            </button>
          )}
        </span>
      </div>
      <div className="tv-dt-body">
        <div className="tv-dt-wrap">
          <div className="tv-dt-main">
            <span className="min-w-0 truncate" data-testid="details-description">
              {meta.description}
            </span>
            <PanelIcon name="details/link" size={18} className="tv-dt-linkicon" />
            <span className="tv-dt-dot ml-[3px]" />
            <span className="flex-none uppercase" data-testid="details-exchange">
              {meta.exchange}
            </span>
          </div>
          <div>
            <span className="tv-dt-additional" data-testid="details-type">
              {kind}
              <span className="tv-dt-dot" />
              {category}
            </span>
          </div>
        </div>

        <div className="tv-dt-wrap mb-0 flex flex-wrap items-baseline">
          <span className="flex max-w-full items-center overflow-hidden">
            <BigPrice key={symbol} quote={quote} />
            <span className="tv-dt-currency">{currency}</span>
          </span>
          <span className={cx('inline-flex', tone)} data-testid="details-change">
            {quote ? (
              <>
                <span className="tv-dt-change">{formatSigned(quote.changeAbs, quote.precision)}</span>
                <span className="tv-dt-change">{formatPercent(quote.changePct)}</span>
              </>
            ) : (
              <span className="tv-dt-change">{DASH}</span>
            )}
          </span>
        </div>
        <div className="tv-dt-wrap" data-testid="details-status-block">
          <div className="tv-dt-statusrow" data-tone={session ?? undefined}>
            {!ext && (
              <span className="tv-dt-status" data-testid="details-status" data-status={session ?? undefined}>
                {sessionText && <MarketStatusIcon session={session} />}
                {sessionText}
              </span>
            )}
            {lastTime !== null && (
              <span className="tv-dt-lasttime" data-testid="details-last-time">
                Last update at {formatAdaptiveTime(lastTime * 1000)}
              </span>
            )}
            {meta.source === 'tv' && !!quote?.delay && (
              <span className="text-[#fb8c00]" data-testid="details-delayed" data-tip={`Quotes are delayed by ${Math.round(quote.delay / 60)} min`}>
                D
              </span>
            )}
          </div>
          {ext && quote && (
            <>
              {ext.change !== null && (
                <div className="tv-dt-extprice" data-testid="details-ext" data-session={ext.session} data-source={ext.source}>
                  <span className="tv-dt-extvalue">
                    <span data-testid="details-ext-price">{ext.price !== null ? formatPrice(ext.price, quote.precision) : ''}</span>
                    {currency && <span className="tv-dt-extcurrency">{currency}</span>}
                  </span>
                  <span className={cx('tv-dt-extchange', ext.change > 0 && 'tv-dt-up', ext.change < 0 && 'tv-dt-down')}>
                    <span data-testid="details-ext-change">{ext.price !== null ? formatSigned(ext.change, quote.precision) : ''}</span>
                    {ext.changePct !== null && (
                      <span className="ml-[8px]" data-testid="details-ext-pct">
                        {formatPercent(ext.changePct)}
                      </span>
                    )}
                  </span>
                </div>
              )}
              <div className="tv-dt-statusrow tv-dt-extra" data-tone={ext.session}>
                <span className="tv-dt-status" data-testid="details-status" data-status={ext.session}>
                  <MarketStatusIcon session={ext.session} />
                  {sessionText}
                </span>
                {ext.price === null && <span data-testid="details-ext-none">No trades</span>}
                {ext.time !== null && (
                  <span className="tv-dt-lasttime" data-testid="details-ext-time">
                    Last update at {formatAdaptiveTime(ext.time * 1000)}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        <div className="tv-dt-wrap">
          <div className="pb-[4px]">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col">
                <span className="tv-dt-voltitle">Volume</span>
                <span className="tv-dt-volvalue" data-testid="details-volume">
                  {dayVol !== null ? formatCompact(dayVol) : DASH}
                </span>
              </div>
              <div className="flex min-w-0 flex-col items-end text-right">
                <span className="tv-dt-voltitle">Avg. volume (30D)</span>
                <span className="tv-dt-volvalue" data-testid="details-avg-volume">
                  {avgVol !== null ? formatCompact(avgVol) : DASH}
                </span>
              </div>
            </div>
            <div className="tv-dt-ratio" data-filled={volShare !== null ? '' : undefined}>
              {volShare !== null && <span style={{ width: `${volShare * 100}%` }} />}
            </div>
          </div>
        </div>

        {rangePos !== null && quote && (
          <div className="tv-dt-wrap" data-testid="details-range">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col">
                <span className="tv-dt-voltitle">Day&apos;s range</span>
                <span className="tv-dt-volvalue">{formatPrice(low, quote.precision)}</span>
              </div>
              <div className="flex min-w-0 flex-col items-end text-right">
                <span className="tv-dt-voltitle">&nbsp;</span>
                <span className="tv-dt-volvalue">{formatPrice(high, quote.precision)}</span>
              </div>
            </div>
            <div className="relative mt-[4px] h-[6px] rounded-[12px] bg-tv-hover">
              <span className="absolute top-1/2 h-[10px] w-[4px] -translate-x-1/2 -translate-y-1/2 rounded-[2px] bg-[#b8b8b8]" style={{ left: `${rangePos * 100}%` }} />
            </div>
          </div>
        )}

        <DerivativesBlock symbol={symbol} />

        <div className="tv-dt-sep" />
        <div className="tv-dt-wrap">
          <span className="tv-dt-h">Key stats</span>
          <div className="mb-[8px] flex flex-col">
            {isHl ? (
              <>
                <StatRow label="Open interest">
                  <span data-testid="details-oi">{quote?.openInterestUsd !== undefined ? formatUsd(quote.openInterestUsd) : DASH}</span>
                </StatRow>
                <StatRow label="Funding rate" title="Hourly funding rate. Positive: longs pay shorts.">
                  <span className={fundingTone} data-testid="details-funding">
                    {funding ? funding.hourly : DASH}
                  </span>
                </StatRow>
                <StatRow label="Funding, annualised" title="Hourly rate × 24 × 365">
                  <span className={fundingTone}>{funding ? funding.annual : DASH}</span>
                </StatRow>
                <StatRow label="Volume 24h">{volume24}</StatRow>
                <StatRow label="Mark price">{quote?.markPx !== undefined ? formatPrice(quote.markPx, quote.precision) : DASH}</StatRow>
                <StatRow label={meta.source === 'bybit' ? 'Index price' : 'Oracle price'}>{quote?.oraclePx !== undefined ? formatPrice(quote.oraclePx, quote.precision) : DASH}</StatRow>
                {meta.maxLeverage !== undefined && meta.maxLeverage > 0 && <StatRow label="Max leverage">{meta.maxLeverage}x</StatRow>}
              </>
            ) : (
              <>
                <StatRow label="Volume 24h">{volume24}</StatRow>
                <StatRow label="High 24h">{quote && high !== null ? formatPrice(high, quote.precision) : DASH}</StatRow>
                <StatRow label="Low 24h">{quote && low !== null ? formatPrice(low, quote.precision) : DASH}</StatRow>
              </>
            )}
          </div>
        </div>

        <div className="tv-dt-sep" />
        <div className="tv-dt-wrap mb-4">
          <span className="tv-dt-h">Performance</span>
          <div className="tv-dt-cards" data-testid="details-performance">
            {PERF_PERIODS.map((p) => {
              const v = stats?.perf[p] ?? null;
              return (
                <div key={p} className="tv-dt-card" data-testid="details-perf" data-period={p} data-tone={v === null ? undefined : v >= 0 ? 'up' : 'down'} data-level={perfLevel(v)}>
                  <span>{v === null ? DASH : plain(formatPercent(v))}</span>
                  <span>{p}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

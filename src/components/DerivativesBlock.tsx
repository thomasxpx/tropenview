/**
 * The derivatives block of the symbol details panel, under Day's range: a coin's open interest over Binance, Bybit,
 * OKX and Hyperliquid with its change and each venue's share, the funding rate averaged by open interest, and how
 * many accounts are long or short. The numbers are read in src/services/derivatives.ts (when, and how seldom) and
 * put together in src/shared/derivs.ts. Nothing is shown for a symbol that is not a coin quoted in dollars.
 */
import React, { useEffect, useState } from 'react';
import { DASH, formatPercent, formatUsd } from '../lib/format';
import { Derivatives, derivsCoinFor, type DerivsSnapshot } from '../services/derivatives';
import { useSymbolMetaVersion } from '../services/symbolMeta';
import { DERIVS_VENUE_LABELS, DERIVS_VENUES, FUNDING_DISPLAY_HOURS, summariseDerivs, type DerivsSummary, type DerivsVenue, type OiChange } from '../shared/derivs';

const VENUE_COLORS: Record<DerivsVenue, string> = { binance: '#f0b90b', bybit: '#ff7e29', okx: '#9e9e9e', hyperliquid: '#50d2c1' };

/** The coin's snapshot while its block is on screen: what is kept at once, then each new reading. */
function useDerivatives(coin: string | null): DerivsSnapshot | null {
  const [snapshot, setSnapshot] = useState<DerivsSnapshot | null>(null);
  useEffect(() => {
    setSnapshot(coin ? Derivatives.peek(coin) : null);
    if (!coin) return undefined;
    return Derivatives.follow(coin, setSnapshot);
  }, [coin]);
  // For one render after a change of symbol the state still holds the coin before.
  return snapshot && snapshot.coin === coin ? snapshot : null;
}

const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const share = (fraction: number, digits = 1): string => `${(fraction * 100).toFixed(digits)}%`;
const rate = (fraction: number, digits: number): string => formatPercent(fraction * 100, digits, false);
const toneOf = (value: number): string => (value > 0 ? 'tv-dt-up' : value < 0 ? 'tv-dt-down' : '');
const listOf = (venues: DerivsVenue[]): string => venues.map((venue) => DERIVS_VENUE_LABELS[venue]).join(', ');

function oiTitle(coin: string, snapshot: DerivsSnapshot, summary: DerivsSummary): string {
  const lines = [`Open interest of ${coin} perpetuals in dollars (contracts × mark price), added up over the venues.`];
  for (const row of summary.venues) {
    const symbol = snapshot.readings.find((reading) => reading.venue === row.venue)?.symbol ?? '';
    lines.push(`${DERIVS_VENUE_LABELS[row.venue]} ${symbol}: ${formatUsd(row.oiUsd)} (${share(row.share)}), read ${clock(row.at)}`);
  }
  const failed = DERIVS_VENUES.filter((venue) => snapshot.errors[venue]);
  if (failed.length) lines.push(`Could not be read now: ${failed.map((venue) => `${DERIVS_VENUE_LABELS[venue]} (${snapshot.errors[venue]})`).join('; ')}`);
  return lines.join('\n');
}

function changeTitle(span: string, change: OiChange | null, summary: DerivsSummary): string {
  if (!change) return `No venue has open interest history ${span} back yet.`;
  const without = summary.venues.map((row) => row.venue).filter((venue) => !change.venues.includes(venue));
  return [
    `Open interest in dollars now against ${span} ago; a move of the price counts too.`,
    `Measured over ${listOf(change.venues)}.${without.length ? ` No history that far back: ${listOf(without)}.` : ''}`,
  ].join('\n');
}

function fundingTitle(summary: DerivsSummary, at: number): string {
  if (!summary.funding) return 'No venue gave a funding rate.';
  return [
    `The venues' current funding rates, averaged by open interest and shown per ${FUNDING_DISPLAY_HOURS} hours. Positive: longs pay shorts.`,
    ...summary.funding.venues.map((row) => `${DERIVS_VENUE_LABELS[row.venue]}: ${rate(row.rate, 4)} every ${row.intervalHours} h = ${rate(row.annual, 2)} a year`),
    `Read ${clock(at)}`,
  ].join('\n');
}

function accountsTitle(summary: DerivsSummary): string {
  const accounts = summary.accounts;
  if (!accounts) return 'No venue gave a long/short split.';
  const newest = Math.max(...accounts.venues.map((row) => row.at ?? 0));
  return [
    'Share of the accounts holding a position that are net long or net short.',
    'In dollars longs always equal shorts: every contract has a long and a short side, which is why there is one open interest number. This bar counts accounts, so many small longs can face a few large shorts.',
    `${accounts.venues.map((row) => `${DERIVS_VENUE_LABELS[row.venue]} ${share(row.long)} long`).join(', ')}; weighted by each venue's open interest. Hyperliquid publishes no such split.`,
    newest > 0 ? `Hourly figures, the newest of ${clock(newest)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const Row: React.FC<{ label: string; title: string; children: React.ReactNode }> = ({ label, title, children }) => (
  <div className="tv-dt-item" title={title}>
    <span>{label}</span>
    <span>{children}</span>
  </div>
);

const ChangeRow: React.FC<{ label: string; testId: string; change: OiChange | null; title: string }> = ({ label, testId, change, title }) => (
  <Row label={label} title={title}>
    <span className={change ? toneOf(change.pct) : ''} data-testid={testId}>
      {change ? formatPercent(change.pct) : DASH}
    </span>
  </Row>
);

/** Long against short as TradingView draws a ratio: the two numbers over one bar. `long` null draws the empty bar. */
const LongShortBar: React.FC<{ heading: string; testId: string; long: number | null; title: string }> = ({ heading, testId, long, title }) => (
  <div className="pt-[8px]" data-testid={testId} data-long={long === null ? undefined : long.toFixed(4)} title={title}>
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col">
        <span className="tv-dt-voltitle">{heading}</span>
        <span className="tv-dt-volvalue">{long === null ? DASH : `${share(long)} long`}</span>
      </div>
      <div className="flex min-w-0 flex-col items-end text-right">
        <span className="tv-dt-voltitle">&nbsp;</span>
        <span className="tv-dt-volvalue">{long === null ? DASH : `${share(1 - long)} short`}</span>
      </div>
    </div>
    <div className="tv-dt-ls" data-filled={long === null ? undefined : ''}>{long !== null && <span style={{ width: `${long * 100}%` }} />}</div>
  </div>
);

/** Memoised: the details panel around it renders on every tick of the price, and nothing here follows the price. */
export const DerivativesBlock: React.FC<{ symbol: string }> = React.memo(({ symbol }) => {
  // What one of TradingView's symbols is arrives after the symbol: the block comes up once it is known to be a coin.
  useSymbolMetaVersion();
  const coin = derivsCoinFor(symbol);
  const snapshot = useDerivatives(coin);
  if (!coin || Derivatives.unlisted(coin)) return null;
  const summary = snapshot ? summariseDerivs(snapshot.readings) : null;
  const failed = snapshot ? Object.keys(snapshot.errors).length > 0 : false;
  // Read, and no venue lists a perpetual of this coin.
  if (snapshot && !summary && !failed) return null;
  const state = !snapshot ? 'loading' : summary ? 'ready' : 'error';
  const waiting = snapshot ? `The venues could not be read: ${Object.values(snapshot.errors).join('; ')}` : 'Reading the venues…';
  const venues = summary?.venues ?? [];
  // A venue that lists the coin and is in none of the sums: the total is short of it, and the block says so.
  const missing = snapshot ? DERIVS_VENUES.filter((venue) => snapshot.errors[venue] && !snapshot.readings.some((reading) => reading.venue === venue)) : [];

  return (
    <>
      <div className="tv-dt-sep" />
      <div className="tv-dt-wrap" data-testid="details-derivs" data-coin={coin} data-state={state} data-read-at={snapshot?.at}>
        <span className="tv-dt-h">
          Derivatives
          <span className="tv-dt-hnote" data-testid="derivs-note">
            {coin} perpetuals{summary && missing.length > 0 ? `, without ${listOf(missing)}` : ''}
          </span>
        </span>
        <div className="flex flex-col">
          <Row label="Open interest" title={summary && snapshot ? oiTitle(coin, snapshot, summary) : waiting}>
            <span data-testid="derivs-oi">{summary ? formatUsd(summary.oiUsd) : DASH}</span>
          </Row>
          <ChangeRow label="OI change, 1h" testId="derivs-oi-1h" change={summary?.change1h ?? null} title={summary ? changeTitle('1 hour', summary.change1h, summary) : waiting} />
          <ChangeRow label="OI change, 24h" testId="derivs-oi-24h" change={summary?.change24h ?? null} title={summary ? changeTitle('24 hours', summary.change24h, summary) : waiting} />
        </div>
        <div className="tv-dt-venues" title={summary && snapshot ? oiTitle(coin, snapshot, summary) : waiting}>
          {venues.map((row) => (
            <span key={row.venue} style={{ flexGrow: Math.max(row.share, 0.004), background: VENUE_COLORS[row.venue] }} />
          ))}
        </div>
        <div className="tv-dt-venuelist">
          {venues.map((row) => (
            <span key={row.venue} data-testid="derivs-venue" data-venue={row.venue} title={`${DERIVS_VENUE_LABELS[row.venue]}: ${formatUsd(row.oiUsd)}, read ${clock(row.at)}`}>
              <i style={{ background: VENUE_COLORS[row.venue] }} />
              {DERIVS_VENUE_LABELS[row.venue]}
              <b>{share(row.share)}</b>
            </span>
          ))}
        </div>
        <div className="flex flex-col">
          <Row label="Funding, OI-weighted" title={summary && snapshot ? fundingTitle(summary, snapshot.at) : waiting}>
            <span className={summary?.funding ? toneOf(summary.funding.per8h) : ''} data-testid="derivs-funding">
              {summary?.funding ? rate(summary.funding.per8h, 4) : DASH}
              {summary?.funding && <span className="tv-dt-unit">/ {FUNDING_DISPLAY_HOURS}h</span>}
            </span>
          </Row>
          <Row label="Funding, annualised" title={summary && snapshot ? fundingTitle(summary, snapshot.at) : waiting}>
            <span className={summary?.funding ? toneOf(summary.funding.annual) : ''} data-testid="derivs-funding-annual">
              {summary?.funding ? rate(summary.funding.annual, Math.abs(summary.funding.annual) >= 1 ? 0 : 2) : DASH}
            </span>
          </Row>
        </div>
        <LongShortBar heading="Long/short (accounts)" testId="derivs-accounts" long={summary?.accounts?.long ?? null} title={summary ? accountsTitle(summary) : waiting} />
        <LongShortBar
          heading="Top traders (Binance)"
          testId="derivs-top"
          long={summary?.topTraders?.long ?? null}
          title={
            summary?.topTraders
              ? `Long and short share of the positions of Binance's top traders (the fifth of its accounts with the largest margin balance).${summary.topTraders.at ? `\nHourly figure of ${clock(summary.topTraders.at)}` : ''}`
              : summary
                ? 'Binance gave no figure for this coin.'
                : waiting
          }
        />
      </div>
    </>
  );
});
DerivativesBlock.displayName = 'DerivativesBlock';

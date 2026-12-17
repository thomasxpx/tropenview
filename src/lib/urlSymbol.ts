/** The symbol the page's address names: `?symbol=`, as the link in an alert's message carries it. */
import { isExpressionText } from '../services/spreads';
import { isSpreadId, parseSpreadId } from '../shared/spread';

/** `?symbol=BTCUSDT` in the address (the link in an alert's Telegram message) names the symbol to open. */
export function symbolFromUrl(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('symbol');
    if (!raw || raw.length > 400 || expressionFromUrl()) return null;
    // A spread's own id ("=XMRUSDT/ZECUSDT", what an alert's link carries).
    if (isSpreadId(raw)) return parseSpreadId(raw) ? raw : null;
    return raw.length <= 160 && /^[A-Za-z0-9:@._\-/]+$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * `?symbol=BINANCE:XMRUSDT/BINANCE:ZECUSDT`: an expression in TradingView's writing. Its symbols are looked up in
 * the symbol lists, so it opens once those are loaded. OKX's and Hyperliquid's own ids hold a "-" or a "/" too.
 */
export function expressionFromUrl(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('symbol');
    if (!raw || raw.length > 400 || isSpreadId(raw)) return null;
    if (/^(OKX:[A-Za-z0-9]+(-[A-Za-z0-9]+)+|HL:spot:\S+|DEX:\S+)$/i.test(raw)) return null;
    return /^[A-Za-z0-9:@._\-/+*^()' ]+$/.test(raw) && isExpressionText(raw) ? raw : null;
  } catch {
    return null;
  }
}

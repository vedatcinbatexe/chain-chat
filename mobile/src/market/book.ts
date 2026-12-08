import { formatUnits } from 'viem';

/** "60,000", "40", "0.000245" — enough digits to compare prices, never a long tail. */
export function formatPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '—';
  if (price >= 1000) return price.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return price.toLocaleString('en-US', { maximumSignificantDigits: 6 });
}

/** A wei amount in whole units, up to 6 decimals. */
export const formatUnitsShort = (wei: string | bigint) => Number(formatUnits(BigInt(wei), 18)).toLocaleString('en-US', { maximumFractionDigits: 6 });

/** `percent` of `amount`, rounded down; 100 % is exactly `amount`. */
export const shareOf = (amount: bigint, percent: number) => (percent >= 100 ? amount : (amount * BigInt(Math.round(percent * 100))) / 10_000n);

/** Asks are listed with the highest price on top, so the best (lowest) ask sits next to the spread. */
export const asksTopDown = <T extends { price: number }>(asks: T[]) => [...asks].sort((a, b) => b.price - a.price);

/** The gap between the lowest ask and the highest bid, as a share of the ask; null without both sides. */
export function spread(asks: { price: number }[], bids: { price: number }[]): number | null {
  if (asks.length === 0 || bids.length === 0) return null;
  const bestAsk = Math.min(...asks.map((a) => a.price));
  const bestBid = Math.max(...bids.map((b) => b.price));
  return bestAsk > 0 ? (bestAsk - bestBid) / bestAsk : null;
}

/** Prices are quoted in the first of these that is in the pair, fiat first — the same rule the server uses (MarketPairs). */
export const QUOTE_PRIORITY = ['TRY', 'USD', 'CHAT', 'ETH', 'BTC'];

/** The base and quote of the pair made of two assets: "1 BTC = 98,000 USD", "1 USD = 42.5 TRY", "1 ETH = 30,000 CHAT". */
export function orient(a: string, b: string): { base: string; quote: string } {
  const rank = (symbol: string) => (QUOTE_PRIORITY.includes(symbol) ? QUOTE_PRIORITY.indexOf(symbol) : Number.MAX_SAFE_INTEGER);
  const aIsQuote = rank(a) !== rank(b) ? rank(a) < rank(b) : a < b;
  return aIsQuote ? { base: b, quote: a } : { base: a, quote: b };
}

/** Every pair the system's assets can form, each in its usual orientation. */
export function allPairs(symbols: string[]): { base: string; quote: string }[] {
  const pairs: { base: string; quote: string }[] = [];
  symbols.forEach((a, i) => symbols.slice(i + 1).forEach((b) => pairs.push(orient(a, b))));
  return pairs;
}

/** Running totals down a side of the book (best price first): each row's amount plus everything before it. */
export function cumulative(amounts: (string | bigint)[]): number[] {
  let total = 0;
  return amounts.map((a) => (total += Number(formatUnits(BigInt(a), 18))));
}

export interface PairStats {
  last: number | null;
  /** Change of the last price against the window's first trade, as a share (0.024 = +2.4 %); null without trades. */
  change: number | null;
  high: number | null;
  low: number | null;
  /** Base and quote traded in the window, in whole units. */
  volume: number;
  quoteVolume: number;
  /** Trades in the window. */
  count: number;
}

/** The ticker's 24 h figures from the server's candles (oldest first); `last` is the latest trade's price if known. */
export function candleStats(candles: { open: number; high: number; low: number; close: number; volume: number; quoteVolume: number; trades: number }[], lastTrade: number | null): PairStats {
  const traded = candles.filter((c) => c.trades > 0);
  const last = lastTrade ?? (candles.length ? candles[candles.length - 1].close : null);
  if (traded.length === 0) return { last, change: null, high: null, low: null, volume: 0, quoteVolume: 0, count: 0 };
  const first = traded[0].open;
  return {
    last,
    change: first > 0 && last !== null ? (last - first) / first : null,
    high: Math.max(...traded.map((c) => c.high)),
    low: Math.min(...traded.map((c) => c.low)),
    volume: traded.reduce((sum, c) => sum + c.volume, 0),
    quoteVolume: traded.reduce((sum, c) => sum + c.quoteVolume, 0),
    count: traded.reduce((sum, c) => sum + c.trades, 0),
  };
}

export interface TradeSummary {
  trades: number;
  /** Base bought and sold, in whole units. */
  bought: number;
  sold: number;
  /** Quote paid for what was bought and received for what was sold. */
  spent: number;
  received: number;
  /** Volume-weighted prices; null without a trade on that side. */
  avgBuy: number | null;
  avgSell: number | null;
}

/** Totals of the user's own trades in one pair: how much was bought and sold, and at what average price. */
export function tradeSummary(trades: { side: 'buy' | 'sell'; baseAmount: string; quoteAmount: string }[]): TradeSummary {
  const units = (wei: string) => Number(formatUnits(BigInt(wei), 18));
  let [bought, sold, spent, received] = [0, 0, 0, 0];
  for (const t of trades) {
    if (t.side === 'buy') {
      bought += units(t.baseAmount);
      spent += units(t.quoteAmount);
    } else {
      sold += units(t.baseAmount);
      received += units(t.quoteAmount);
    }
  }
  return { trades: trades.length, bought, sold, spent, received, avgBuy: bought > 0 ? spent / bought : null, avgSell: sold > 0 ? received / sold : null };
}

/** About `count` evenly spaced, round price levels between `low` and `high` for a chart's axis. */
export function priceTicks(low: number, high: number, count = 4): number[] {
  if (!(high > low)) return [low];
  const raw = (high - low) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let v = Math.ceil(low / step) * step; v <= high + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

/** A compact number for tables: 1.2K, 3.4M, or up to 4 decimals. */
export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString('en-US', { maximumFractionDigits: value >= 100 ? 2 : 4 });
}

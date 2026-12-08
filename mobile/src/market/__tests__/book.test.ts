import { parseEther } from 'viem';

import { allPairs, asksTopDown, candleStats, cumulative, formatPrice, orient, priceTicks, shareOf, spread } from '../book';

describe('order book helpers', () => {
  it('formats prices without long tails', () => {
    expect(formatPrice(60000)).toBe('60,000');
    expect(formatPrice(40)).toBe('40');
    expect(formatPrice(0.000245123456)).toBe('0.000245123');
    expect(formatPrice(0)).toBe('—');
  });

  it('takes a share of an amount, exact at 100 %', () => {
    const amount = parseEther('3');
    expect(shareOf(amount, 25)).toBe(parseEther('0.75'));
    expect(shareOf(7n, 100)).toBe(7n);
  });

  it('orders asks top-down and measures the spread', () => {
    expect(asksTopDown([{ price: 41 }, { price: 45 }]).map((a) => a.price)).toEqual([45, 41]);
    expect(spread([{ price: 50 }], [{ price: 40 }])).toBeCloseTo(0.2);
    expect(spread([], [{ price: 40 }])).toBeNull();
  });
});

describe('pairs, ticker and chart axis', () => {
  it('orients pairs like the server and lists every combination', () => {
    expect(orient('USD', 'BTC')).toEqual({ base: 'BTC', quote: 'USD' });
    expect(orient('USD', 'TRY')).toEqual({ base: 'USD', quote: 'TRY' });
    expect(orient('ETH', 'CHAT')).toEqual({ base: 'ETH', quote: 'CHAT' });
    expect(allPairs(['ETH', 'BTC', 'CHAT', 'USD', 'TRY'])).toHaveLength(10);
  });

  it('adds up the book and the 24 h ticker', () => {
    expect(cumulative([parseEther('1'), parseEther('0.5')])).toEqual([1, 1.5]);
    const quiet = { open: 40, high: 40, low: 40, close: 40, volume: 0, quoteVolume: 0, trades: 0 };
    const stats = candleStats(
      [
        { open: 50, high: 52, low: 48, close: 49, volume: 2, quoteVolume: 100, trades: 3 },
        { open: 49, high: 49, low: 39, close: 40, volume: 1, quoteVolume: 40, trades: 1 },
        quiet, // a bucket without trades does not count
      ],
      40,
    );
    expect(stats).toEqual({ last: 40, change: -0.2, high: 52, low: 39, volume: 3, quoteVolume: 140, count: 4 });
    expect(candleStats([quiet], null)).toEqual({ last: 40, change: null, high: null, low: null, volume: 0, quoteVolume: 0, count: 0 });
  });

  it('picks round price levels for the axis', () => {
    expect(priceTicks(37, 41, 4)).toEqual([37, 38, 39, 40, 41]);
    expect(priceTicks(5, 5)).toEqual([5]);
  });
});

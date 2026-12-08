import { parseEther } from 'viem';

import { allPairs, asksTopDown, cumulative, formatPrice, orient, pairStats, priceTicks, shareOf, spread } from '../book';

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
    const now = Date.parse('2026-12-07T12:00:00Z');
    const stats = pairStats(
      [
        { price: 40, filledAt: '2026-12-07T10:00:00Z', baseAmount: parseEther('1').toString() },
        { price: 50, filledAt: '2026-12-07T09:00:00Z', baseAmount: parseEther('2').toString() },
        { price: 99, filledAt: '2026-12-05T09:00:00Z', baseAmount: parseEther('5').toString() }, // older than 24 h
      ],
      now,
    );
    expect(stats).toEqual({ last: 40, change: -0.2, high: 50, low: 40, volume: 3, quoteVolume: 0, count: 2 });
    expect(pairStats([], now).last).toBeNull();
  });

  it('picks round price levels for the axis', () => {
    expect(priceTicks(37, 41, 4)).toEqual([37, 38, 39, 40, 41]);
    expect(priceTicks(5, 5)).toEqual([5]);
  });
});

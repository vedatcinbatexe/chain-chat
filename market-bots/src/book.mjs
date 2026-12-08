// The bots' own copy of the SwapDesk order book, rebuilt from the contract's events (the same events the ChainChat
// server indexes). Every bot reads it; nothing here needs the API.
import { chain, deskAbi, units } from './chain.mjs';

/** Prices are quoted in the first of these that is in the pair — the same rule as the server and the app. */
const QUOTE_PRIORITY = ['TRY', 'USD', 'CHAT', 'ETH', 'BTC'];

export function orient(a, b) {
  const rank = (symbol) => (QUOTE_PRIORITY.includes(symbol) ? QUOTE_PRIORITY.indexOf(symbol) : Number.MAX_SAFE_INTEGER);
  const aIsQuote = rank(a) !== rank(b) ? rank(a) < rank(b) : a < b;
  return aIsQuote ? { base: b, quote: a } : { base: a, quote: b };
}

export class Book {
  constructor(desk, symbols) {
    this.desk = desk;
    this.symbols = symbols;
    /** id → order; only orders that are still open. */
    this.open = new Map();
    /** "BASE/QUOTE" → price of the last fill. */
    this.last = new Map();
    this.syncedTo = -1n;
    /** Orders a bot is filling right now, so two bots do not race for the same one. */
    this.reserved = new Set();
  }

  /** Reads the events since the last call. */
  async sync() {
    const latest = await chain.getBlockNumber();
    if (latest <= this.syncedTo) return;
    const logs = await chain.getContractEvents({ address: this.desk, abi: deskAbi, fromBlock: this.syncedTo + 1n, toBlock: latest });
    for (const event of logs) this.apply(event);
    this.syncedTo = latest;
  }

  apply({ eventName, args }) {
    const id = args.id;
    if (eventName === 'OrderCreated') {
      const sell = this.symbols[args.sellToken.toLowerCase()];
      const buy = this.symbols[args.buyToken.toLowerCase()];
      if (!sell || !buy) return; // a token the bots do not trade
      this.open.set(id, {
        id,
        maker: args.maker.toLowerCase(),
        sell,
        buy,
        sellAmount: args.sellAmount,
        buyAmount: args.buyAmount,
        sellRemaining: args.sellAmount,
        buyRemaining: args.buyAmount,
        expiry: Number(args.expiry),
      });
    } else if (eventName === 'OrderFilled') {
      const order = this.open.get(id);
      if (!order) return;
      const { base, quote } = orient(order.sell, order.buy);
      const [baseAmount, quoteAmount] = order.sell === base ? [args.sellAmount, args.buyAmount] : [args.buyAmount, args.sellAmount];
      if (baseAmount > 0n) this.last.set(`${base}/${quote}`, units(quoteAmount) / units(baseAmount));
      order.sellRemaining = args.sellRemaining;
      order.buyRemaining = args.sellRemaining === 0n ? 0n : order.buyRemaining - args.buyAmount;
      if (args.sellRemaining === 0n) this.open.delete(id);
    } else if (eventName === 'OrderCancelled') {
      this.open.delete(id);
    }
  }

  /** Open, unexpired orders that sell the base (asks, cheapest first) or buy it (bids, highest first). */
  side(base, quote, side, nowSeconds = Date.now() / 1000) {
    const orders = [];
    for (const order of this.open.values()) {
      if (order.expiry <= nowSeconds + 5) continue;
      if (side === 'ask' && order.sell === base && order.buy === quote) orders.push({ ...order, price: units(order.buyAmount) / units(order.sellAmount) });
      if (side === 'bid' && order.sell === quote && order.buy === base) orders.push({ ...order, price: units(order.sellAmount) / units(order.buyAmount) });
    }
    return orders.sort((a, b) => (side === 'ask' ? a.price - b.price : b.price - a.price));
  }

  ordersOf(address) {
    const maker = address.toLowerCase();
    return [...this.open.values()].filter((o) => o.maker === maker);
  }
}

// What the bots do. Every action is an ordinary SwapDesk transaction — exactly what the app would send — so the
// ChainChat server indexes it like any other trade.
import { deskAbi, units, wei } from './chain.mjs';
import { MAJOR, MAJOR_PAIRS, MINOR, PACE, PAIR_WEIGHTS, QUOTE_LIFETIME_S, SIZE } from './config.mjs';
import { amount, log, price } from './log.mjs';

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const between = (low, high) => low + Math.random() * (high - low);
/** A random wait with the given mean (seconds), scaled by MARKET_PACE. */
const waitAbout = (mean) => sleep(-Math.log(1 - Math.random()) * mean * PACE);
/** Rounds to four significant digits so orders read like people's ("1.25 ETH", not "1.2483971"). */
const round4 = (value) => Number(value.toPrecision(4));

export const stats = { trades: 0, quotes: 0, cancels: 0, misses: 0 };

/** Shared state every strategy reads. */
export class Market {
  constructor({ book, prices, tokens, desk, traders }) {
    Object.assign(this, { book, prices, tokens, desk, traders });
    this.pairs = Object.keys(PAIR_WEIGHTS).map((key) => {
      const [base, quote] = key.split('/');
      return { key, base, quote, weight: PAIR_WEIGHTS[key], ...(MAJOR_PAIRS.has(key) ? MAJOR : MINOR) };
    });
    this.botAddresses = new Set(traders.map((t) => t.address.toLowerCase()));
  }

  nameOf(address) {
    return this.traders.find((t) => t.address.toLowerCase() === address.toLowerCase())?.name ?? `${address.slice(0, 8)}…`;
  }

  pickPair() {
    let roll = Math.random() * this.pairs.reduce((sum, p) => sum + p.weight, 0);
    for (const pair of this.pairs) if ((roll -= pair.weight) <= 0) return pair;
    return this.pairs[0];
  }
}

// ---- Taking orders ---------------------------------------------------------------------------------------------

/**
 * Which orders to fill to buy (or sell) about `size` of the base without going past `limit`, priced exactly as the
 * contract prices them: a partial fill pays the maker's price rounded up, the last bit of an order pays what is left.
 */
function planFill(market, trader, pair, side, size, limit) {
  const { base, quote } = pair;
  const buying = side === 'buy';
  const orders = market.book.side(base, quote, buying ? 'ask' : 'bid');
  const me = trader.address.toLowerCase();
  const legs = [];
  let need = wei(size);
  let pay = 0n;
  let receive = 0n;

  for (const order of orders) {
    if (need <= 0n || legs.length >= 6) break;
    if (buying ? order.price > limit : order.price < limit) break;
    if (order.maker === me || market.book.reserved.has(order.id)) continue;

    // How much of the order's sell asset to take: for a buy that is base, for a sale it is quote.
    let take = buying ? (need < order.sellRemaining ? need : order.sellRemaining) : (need >= order.buyRemaining ? order.sellRemaining : (need * order.sellAmount) / order.buyAmount);
    if (take <= 0n) continue;
    let cost = take === order.sellRemaining ? order.buyRemaining : (take * order.buyAmount + order.sellAmount - 1n) / order.sellAmount;
    if (take < order.sellRemaining && cost >= order.buyRemaining) {
      take = order.sellRemaining; // the contract would refuse a remainder that owes nothing
      cost = order.buyRemaining;
    }
    legs.push({ id: order.id, take });
    pay += cost;
    receive += take;
    need -= buying ? take : cost;
  }
  if (legs.length === 0) return null;
  const [baseAmount, quoteAmount] = buying ? [receive, pay] : [pay, receive];
  return { legs, pay, payToken: buying ? quote : base, baseAmount, quoteAmount };
}

/** Sends one fillOrders transaction for a plan; the orders are reserved meanwhile so no other bot races for them. */
async function execute(market, trader, pair, side, plan, why) {
  for (const leg of plan.legs) market.book.reserved.add(leg.id);
  try {
    await trader.send({
      address: market.desk,
      abi: deskAbi,
      functionName: 'fillOrders',
      args: [plan.legs.map((l) => l.id), plan.legs.map((l) => l.take), plan.pay],
      value: plan.payToken === 'ETH' ? plan.pay : 0n,
    });
    stats.trades++;
    const avg = units(plan.quoteAmount) / units(plan.baseAmount);
    log(`@${trader.name.padEnd(5)} ${side === 'buy' ? 'BUY ' : 'SELL'} ${amount(units(plan.baseAmount))} ${pair.base} @ ${price(avg)} ${pair.quote}${plan.legs.length > 1 ? ` (${plan.legs.length} orders)` : ''}${why ? ` — ${why}` : ''}`);
  } catch {
    stats.misses++; // another trade got there first; the book catches up on the next sync
  } finally {
    for (const leg of plan.legs) market.book.reserved.delete(leg.id);
  }
}

/** A taker: now and then buys or sells a random amount of a random pair at the best prices on the book. */
export async function runTaker(market, trader) {
  for (;;) {
    await waitAbout(12);
    try {
      const pair = market.pickPair();
      const fair = market.prices.price(pair.base, pair.quote);
      const trend = market.prices.change(pair.base, pair.quote, 60);
      const withTrend = trend > 0 ? 'buy' : 'sell';
      const againstTrend = trend > 0 ? 'sell' : 'buy';
      // Momentum traders mostly follow the last minute's move, contrarians mostly fade it, noise traders flip a coin.
      const side =
        trader.style === 'momentum'
          ? Math.random() < 0.7 ? withTrend : againstTrend
          : trader.style === 'contrarian'
            ? Math.random() < 0.65 ? againstTrend : withTrend
            : Math.random() < 0.5 ? 'buy' : 'sell';
      // A log-normal size: mostly around the typical one, now and then much bigger.
      const size = SIZE[pair.base] * Math.exp(0.6 * (Math.random() + Math.random() + Math.random() - 1.5) * 2);
      const limit = side === 'buy' ? fair * 1.004 : fair * 0.996;
      const plan = planFill(market, trader, pair, side, size, limit);
      if (plan) await execute(market, trader, pair, side, plan);
    } catch (error) {
      log(`@${trader.name}: ${error.shortMessage ?? error.message}`);
    }
  }
}

/**
 * The arbitrageur: takes any order priced better than the fair value — stale quotes after a jump, and people's limit
 * orders once the market reaches them. This is what fills a user's resting order when the price comes to it.
 */
export async function runArbitrage(market, trader) {
  for (;;) {
    await sleep(1.5 * PACE);
    for (const pair of market.pairs) {
      try {
        const fair = market.prices.price(pair.base, pair.quote);
        const edge = 0.0015;
        const cap = SIZE[pair.base] * 4;
        const buy = planFill(market, trader, pair, 'buy', cap, fair * (1 - edge));
        if (buy) await execute(market, trader, pair, 'buy', buy, 'below fair value');
        const sell = planFill(market, trader, pair, 'sell', cap, fair * (1 + edge));
        if (sell) await execute(market, trader, pair, 'sell', sell, 'above fair value');
      } catch (error) {
        log(`@${trader.name}: ${error.shortMessage ?? error.message}`);
      }
    }
  }
}

// ---- Making markets -------------------------------------------------------------------------------------------

/**
 * A maker on one pair: keeps `levels` asks above and bids below the fair value, `half` from it and `step` apart.
 * Each round it keeps quotes that are still close to where they should be, cancels the ones the price moved away
 * from (or that expire soon), and places what is missing. `offset` widens a second maker's quotes a little so the
 * two do not sit on exactly the same prices.
 */
export async function runMaker(market, trader, pair, offset = 0) {
  const expiry = () => BigInt(Math.floor(Date.now() / 1000) + QUOTE_LIFETIME_S);
  const create = (side, level) => {
    const fair = market.prices.price(pair.base, pair.quote);
    const distance = pair.half + (level + offset) * pair.step;
    const at = side === 'ask' ? fair * (1 + distance) : fair * (1 - distance);
    const size = round4(SIZE[pair.base] * (1 + 0.6 * level) * between(0.7, 1.3));
    const [sell, sellAmount, buy, buyAmount] = side === 'ask' ? [pair.base, wei(size), pair.quote, wei(size * at)] : [pair.quote, wei(size * at), pair.base, wei(size)];
    if (sellAmount === 0n || buyAmount === 0n) return Promise.resolve();
    stats.quotes++;
    return trader.send({
      address: market.desk,
      abi: deskAbi,
      functionName: 'createOrder',
      args: [market.tokens[sell], sellAmount, market.tokens[buy], buyAmount, expiry()],
      value: sell === 'ETH' ? sellAmount : 0n,
    });
  };
  const cancel = (id) => {
    stats.cancels++;
    return trader.send({ address: market.desk, abi: deskAbi, functionName: 'cancelOrder', args: [id] });
  };

  await sleep(between(0, pair.refresh)); // so the makers do not all start in the same block
  for (;;) {
    try {
      const fair = market.prices.price(pair.base, pair.quote);
      const now = Date.now() / 1000;
      const mine = market.book
        .ordersOf(trader.address)
        .filter((o) => (o.sell === pair.base && o.buy === pair.quote) || (o.sell === pair.quote && o.buy === pair.base))
        .map((o) => {
          const ask = o.sell === pair.base;
          return { ...o, side: ask ? 'ask' : 'bid', price: ask ? units(o.buyAmount) / units(o.sellAmount) : units(o.sellAmount) / units(o.buyAmount) };
        });

      const work = [];
      const kept = new Set();
      for (const side of ['ask', 'bid']) {
        for (let level = 0; level < pair.levels; level++) {
          const distance = pair.half + (level + offset) * pair.step;
          const target = side === 'ask' ? fair * (1 + distance) : fair * (1 - distance);
          const match = mine.find((o) => o.side === side && !kept.has(o.id) && Math.abs(o.price / target - 1) < pair.step * 0.5 && o.expiry - now > 300);
          if (match) kept.add(match.id);
          else work.push(create(side, level));
        }
      }
      for (const order of mine) if (!kept.has(order.id) && !market.book.reserved.has(order.id)) work.push(cancel(order.id));

      if (work.length > 0) {
        await Promise.allSettled(work);
        await market.book.sync(); // see our own changes before the next round
      }
    } catch (error) {
      log(`@${trader.name}: ${error.shortMessage ?? error.message}`);
    }
    await sleep(pair.refresh * PACE * between(0.8, 1.2));
  }
}

/** Withdraws every open order of the maker bots — a clean book after a restart (quotes are rebuilt in seconds). */
export async function cancelLeftovers(market) {
  const work = [];
  for (const trader of market.traders) {
    for (const order of market.book.ordersOf(trader.address)) {
      work.push(trader.send({ address: market.desk, abi: deskAbi, functionName: 'cancelOrder', args: [order.id] }).catch(() => undefined));
    }
  }
  if (work.length > 0) {
    log(`cancelling ${work.length} order(s) left from the last run…`);
    await Promise.all(work);
    await market.book.sync();
  }
}

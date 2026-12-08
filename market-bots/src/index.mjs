// ChainChat market bots — LOCAL DEMO ONLY. Ten simulated traders keep the local market moving: four market makers
// quote every pair around a simulated fair price, five takers trade against them, and one arbitrageur takes anything
// priced better than fair (including people's limit orders once the market reaches them). Every action is a real
// SwapDesk transaction, so the app's order book, trades, chart and portfolio values move with it.
import { approveAll, createTraders, fund, loadDeployment, register, waitForChain } from './chain.mjs';
import { orient, Book } from './book.mjs';
import { MAJOR_PAIRS, START_USD } from './config.mjs';
import { log, price } from './log.mjs';
import { FairPrices } from './prices.mjs';
import { cancelLeftovers, Market, runArbitrage, runMaker, runTaker, stats } from './traders.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Keeps calling `task` every `ms`, logging (not crashing on) errors. */
function every(ms, task, label) {
  (async () => {
    for (;;) {
      try {
        await task();
      } catch (error) {
        log(`${label}: ${error.shortMessage ?? error.message}`);
      }
      await sleep(ms);
    }
  })();
}

/** Starts the simulation where the market already is: the last trades of the USD pairs and of USD/TRY. */
function startingPrices(book) {
  const usd = { ...START_USD };
  for (const symbol of ['ETH', 'BTC', 'CHAT']) {
    const { base, quote } = orient(symbol, 'USD');
    const last = book.last.get(`${base}/${quote}`);
    if (last) usd[symbol] = base === symbol ? last : 1 / last;
  }
  const usdTry = book.last.get('USD/TRY');
  if (usdTry) usd.TRY = 1 / usdTry;
  return usd;
}

async function main() {
  const { desk, registry, tokens, symbols } = loadDeployment();
  await waitForChain(desk);
  const traders = createTraders();

  log('registering and funding 10 traders…');
  await register(traders, registry);
  await fund(traders, tokens);
  await approveAll(traders, tokens, desk);

  const book = new Book(desk, symbols);
  await book.sync();
  const prices = new FairPrices(startingPrices(book));
  const market = new Market({ book, prices, tokens, desk, traders });
  log(`book synced: ${book.open.size} open orders · start ETH ${price(prices.usd.ETH)} USD · BTC ${price(prices.usd.BTC)} USD · USD/TRY ${price(1 / prices.usd.TRY)}`);
  await cancelLeftovers(market);

  every(1000, async () => prices.step(1), 'prices');
  every(1000, () => book.sync(), 'book');
  every(60_000, () => fund(traders, tokens), 'funding');
  every(60_000, async () => {
    const fair = market.pairs.slice(0, 5).map((p) => `${p.key} ${price(prices.price(p.base, p.quote))}`).join(' · ');
    log(`— ${stats.trades} trades, ${stats.quotes} quotes, ${stats.cancels} cancels in total · fair: ${fair}`);
  }, 'stats');

  // Makers: busy pairs get two makers (the second a little wider), quiet pairs one. Spread over the four makers.
  const makers = traders.filter((t) => t.role === 'maker');
  let next = 0;
  for (const pair of market.pairs) {
    runMaker(market, makers[next++ % makers.length], pair, 0);
    if (MAJOR_PAIRS.has(pair.key)) runMaker(market, makers[next++ % makers.length], pair, 0.5);
  }
  for (const taker of traders.filter((t) => t.role === 'taker')) runTaker(market, taker);
  for (const arb of traders.filter((t) => t.role === 'arbitrage')) runArbitrage(market, arb);
  log(`trading: ${makers.length} makers on ${market.pairs.length} pairs, ${traders.length - makers.length - 1} takers, 1 arbitrageur`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

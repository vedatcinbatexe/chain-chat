# ChainChat market bots

> **LOCAL DEMO ONLY.** The bots use Anvil's public development mnemonic (accounts #10–#19) and the deployer key to mint
> test tokens. Never point them at a real network.

Ten simulated traders keep the local market moving. Every action is a real `SwapDesk` transaction, so the app's order
book, trades, candles, 24 h figures and portfolio values move exactly as they would with real users.

| Bot | Role | What it does |
|---|---|---|
| @atlas, @nova, @orion, @vega | Market makers | Keep a ladder of bids and asks around the fair price on all 10 pairs (5 levels on the busy pairs, two makers each; 3 levels on the quiet ones). They cancel quotes the price moved away from and replace the ones that were taken. |
| @lyra, @kai | Noise takers | Buy or sell a random amount of a random pair every ~12 s. |
| @juno, @rhea | Momentum takers | Mostly trade in the direction of the last minute's move. |
| @zeno | Contrarian | Mostly trades against the last minute's move. |
| @iris | Arbitrageur | Every 1.5 s, takes any order priced better than fair by more than 0.15 % — stale quotes after a jump, and **your limit orders once the market reaches them**. |

**Prices.** Each asset has a simulated fair value in US dollars that moves every second: a shared crypto factor (ETH and
BTC move together), each asset's own noise, trends that change every couple of minutes, rare jumps, and a slow pull
back towards the start (half-life six hours). Pair prices follow from it — ETH/TRY is ETH/USD × USD/TRY — so all pairs
stay consistent. The simulation starts from the market's last trades, so restarting does not make prices jump.

**Funding.** Every bot is registered in the Registry (so it shows up as @name), topped up to 5,000 ETH, 4M USD, 160M
TRY, 80 BTC and 2M CHAT, and topped up again whenever an asset falls below half.

## Running

The service starts with the rest of the local stack (`infra/local`):

```bash
docker compose up -d --build market-bots   # start (or rebuild after a change)
docker compose logs -f market-bots         # watch the trading tape
docker compose stop market-bots            # pause the market
```

`MARKET_PACE` scales every wait: `1` (default) ≈ one trade every 2–3 s, `2` is half as busy, `0.5` twice as busy:

```bash
MARKET_PACE=2 docker compose up -d market-bots
```

Outside Docker (after `npm install` here, with the stack running): `node src/index.mjs`.

On start the bots cancel the quotes left from their last run and rebuild the book within seconds.

## Files

| File | |
|---|---|
| `src/index.mjs` | Start-up: register, fund, sync the book, start every trader |
| `src/chain.mjs` | Clients, a wallet that sends transactions back to back, registration and funding |
| `src/book.mjs` | The bots' copy of the order book, rebuilt from `OrderCreated` / `OrderFilled` / `OrderCancelled` |
| `src/prices.mjs` | The fair-price model |
| `src/traders.mjs` | Makers, takers and the arbitrageur |
| `src/config.mjs` | Bots, funding, sizes, spreads, pair weights |

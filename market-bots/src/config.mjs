// Settings of the simulated market. LOCAL DEMO ONLY: the keys and mnemonic are Anvil's public development ones —
// never use them on a real network.

const env = (name, fallback) => process.env[name] ?? fallback;

export const RPC_URL = env('RPC_URL', 'http://localhost:8545');
export const DEPLOYMENTS_FILE = env('DEPLOYMENTS_FILE', new URL('../../shared/deployments/anvil.json', import.meta.url).pathname);
/** Anvil's default mnemonic; the bots are its accounts #10–#19 (#0–#9 belong to demo users and the backend). */
export const MNEMONIC = env('BOT_MNEMONIC', 'test test test test test test test test test test test junk');
export const FIRST_ACCOUNT = Number(env('BOT_FIRST_ACCOUNT', '10'));
/** Owner of the test tokens (Anvil #0, the deployer): mints USD, TRY, BTC and CHAT for the bots. */
export const FUNDER_KEY = env('FUNDER_PRIVATE_KEY', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
/** Multiplies every waiting time: 1 = about one trade every 2–3 s; 2 = half as busy; 0.5 = twice as busy. */
export const PACE = Number(env('MARKET_PACE', '1'));

/** The traders. Makers quote the book, takers trade against it, the arbitrageur takes mispriced orders. */
export const BOTS = [
  { name: 'atlas', role: 'maker' },
  { name: 'nova', role: 'maker' },
  { name: 'orion', role: 'maker' },
  { name: 'vega', role: 'maker' },
  { name: 'lyra', role: 'taker', style: 'noise' },
  { name: 'kai', role: 'taker', style: 'noise' },
  { name: 'juno', role: 'taker', style: 'momentum' },
  { name: 'rhea', role: 'taker', style: 'momentum' },
  { name: 'zeno', role: 'taker', style: 'contrarian' },
  { name: 'iris', role: 'arbitrage' },
];

/** What each bot is topped up to (whole units) whenever it falls below half. ETH is set directly on Anvil. */
export const FUNDING = { ETH: 5_000, USD: 4_000_000, TRY: 160_000_000, BTC: 80, CHAT: 2_000_000 };

/** Where prices start when the chain has no trades yet: one unit in US dollars. */
export const START_USD = { ETH: 3_600, BTC: 98_000, CHAT: 0.12, USD: 1, TRY: 1 / 42.5 };

/** Typical order size per base asset, in whole units. */
export const SIZE = { ETH: 0.8, BTC: 0.05, USD: 1_500, CHAT: 8_000, TRY: 50_000 };

/**
 * Makers quote `levels` per side, the first `half` from the fair value and then `step` apart (shares of the price),
 * and look at the pair again every `refresh` seconds. Busy pairs get a deeper, tighter book.
 */
export const MAJOR = { levels: 5, half: 0.0007, step: 0.0009, refresh: 3 };
export const MINOR = { levels: 3, half: 0.0018, step: 0.002, refresh: 8 };
/** How often takers pick each pair (relative). */
export const PAIR_WEIGHTS = { 'ETH/USD': 5, 'BTC/USD': 4, 'USD/TRY': 3, 'ETH/TRY': 2, 'BTC/TRY': 2, 'CHAT/USD': 2, 'CHAT/TRY': 1, 'BTC/ETH': 1, 'ETH/CHAT': 0.5, 'BTC/CHAT': 0.5 };
export const MAJOR_PAIRS = new Set(['ETH/USD', 'BTC/USD', 'USD/TRY', 'ETH/TRY', 'BTC/TRY']);

/** Maker quotes expire after this long (they are refreshed long before); a safety net if the service stops. */
export const QUOTE_LIFETIME_S = 60 * 60;

// Opens the fiat markets on the local chain: gives @alice, @bob and @carol USD, TRY, BTC and CHAT, then builds every
// fiat pair (USD/TRY, BTC/USD, ETH/USD, CHAT/USD, BTC/TRY, ETH/TRY, CHAT/TRY) with a few real trades — so each pair
// has a price history and a last price for valuing wallets — and resting bids and asks around that price.
// Every step is an ordinary SwapDesk transaction; the server indexes them like any trade from the app.
// Usage (after the contracts are deployed and the demo users seeded): node scripts/demo/seed-market.mjs
import { RPC, anvil, chain, demoUser, deployment, viem } from './common.mjs';

const { parseAbi, parseEther, formatEther, zeroAddress } = viem;

for (const name of ['UsdToken', 'TryToken', 'BtcToken', 'ChatToken', 'SwapDesk']) {
  if (!deployment[name]) throw new Error(`${name} is not deployed — run the deploy script first`);
}
const desk = deployment.SwapDesk.address;
const TOKENS = { USD: deployment.UsdToken.address, TRY: deployment.TryToken.address, BTC: deployment.BtcToken.address, CHAT: deployment.ChatToken.address, ETH: zeroAddress };

const erc20 = parseAbi([
  'function mint(address to, uint256 amount)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
]);
const deskAbi = parseAbi([
  'function createOrder(address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry) payable returns (uint256)',
  'function fillOrder(uint256 id, uint256 sellAmount) payable',
  'function quote(uint256 id, uint256 sellAmount) view returns (uint256)',
  'event OrderCreated(uint256 indexed id, address indexed maker, address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry)',
]);

const user = (name) => {
  const u = demoUser(name);
  return { ...u, wallet: viem.createWalletClient({ account: u.account, chain: anvil, transport: viem.http(RPC) }) };
};
const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(user);
const send = async (who, request) => {
  const receipt = await chain.waitForTransactionReceipt({ hash: await who.wallet.writeContract(request) });
  if (receipt.status !== 'success') throw new Error(`${request.functionName} reverted`);
  return receipt;
};
/** Whole units → wei, without floating-point tails. */
const wei = (units) => parseEther(units.toFixed(12).replace(/\.?0+$/, ''));
const expiry = BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 3600);

async function approve(who, symbol, amount) {
  if (symbol === 'ETH') return;
  const allowance = await chain.readContract({ address: TOKENS[symbol], abi: erc20, functionName: 'allowance', args: [who.account.address, desk] });
  if (allowance < amount) await send(who, { address: TOKENS[symbol], abi: erc20, functionName: 'approve', args: [desk, 2n ** 255n] });
}

/** An order on the base/quote pair: an ask sells `amount` of the base at `price`, a bid buys it. Returns its id. */
async function place(who, side, base, quote, amount, price) {
  const [sell, buy] = side === 'ask' ? [[base, wei(amount)], [quote, wei(amount * price)]] : [[quote, wei(amount * price)], [base, wei(amount)]];
  await approve(who, sell[0], sell[1]);
  const receipt = await send(who, {
    address: desk,
    abi: deskAbi,
    functionName: 'createOrder',
    args: [TOKENS[sell[0]], sell[1], TOKENS[buy[0]], buy[1], expiry],
    value: sell[0] === 'ETH' ? sell[1] : 0n,
  });
  return viem.parseEventLogs({ abi: deskAbi, eventName: 'OrderCreated', logs: receipt.logs })[0].args.id;
}

/** `taker` takes the whole order: a trade at the maker's price. */
async function take(taker, id, sellAmount, paySymbol) {
  const pay = await chain.readContract({ address: desk, abi: deskAbi, functionName: 'quote', args: [id, sellAmount] });
  await approve(taker, paySymbol, pay);
  await send(taker, { address: desk, abi: deskAbi, functionName: 'fillOrder', args: [id, sellAmount], value: paySymbol === 'ETH' ? pay : 0n });
}

// 1. Balances, topped up to these amounts (safe to run again). Alice deployed the contracts, so she owns the
//    tokens' mint function and the initial CHAT supply.
const FUNDING = { USD: 500_000, TRY: 20_000_000, BTC: 25, CHAT: 100_000 };
for (const who of [alice, bob, carol]) {
  for (const [symbol, units] of Object.entries(FUNDING)) {
    if (symbol === 'CHAT' && who === alice) continue;
    const held = await chain.readContract({ address: TOKENS[symbol], abi: erc20, functionName: 'balanceOf', args: [who.account.address] });
    if (held >= wei(units)) continue;
    const missing = wei(units) - held;
    if (symbol === 'CHAT') await send(alice, { address: TOKENS.CHAT, abi: erc20, functionName: 'transfer', args: [who.account.address, missing] });
    else await send(alice, { address: TOKENS[symbol], abi: erc20, functionName: 'mint', args: [who.account.address, missing] });
  }
}
console.log('funded @alice, @bob and @carol with USD, TRY, BTC and CHAT');

// 2. Markets: [base, quote, trade size, trade prices (oldest first), spacing of the resting orders].
const MARKETS = [
  ['USD', 'TRY', 1_000, [42.3, 42.45, 42.5], 0.002],
  ['BTC', 'USD', 0.05, [97_400, 97_850, 98_200], 0.003],
  ['ETH', 'USD', 1, [3_560, 3_590, 3_612], 0.003],
  ['CHAT', 'USD', 2_000, [0.118, 0.12], 0.01],
  ['BTC', 'TRY', 0.05, [4_150_000, 4_170_000], 0.003],
  ['ETH', 'TRY', 1, [152_600, 153_400], 0.003],
  ['CHAT', 'TRY', 2_000, [5.08, 5.12], 0.01],
];

for (const [base, quote, size, prices, step] of MARKETS) {
  // Trades: carol offers, bob takes — alternating buys and sales so the chart shows both colors.
  for (const [i, price] of prices.entries()) {
    const side = i % 2 === 0 ? 'ask' : 'bid';
    const id = await place(carol, side, base, quote, size, price);
    if (side === 'ask') await take(bob, id, wei(size), quote); // bob buys the base
    else await take(bob, id, wei(size * price), base); // bob sells the base
  }
  // The book: three asks above the last price and three bids below it, from alice and carol.
  const last = prices[prices.length - 1];
  for (let level = 1; level <= 3; level++) {
    await place(level % 2 ? alice : carol, 'ask', base, quote, size * level, last * (1 + step * level));
    await place(level % 2 ? carol : alice, 'bid', base, quote, size * level, last * (1 - step * level));
  }
  console.log(`${base}/${quote}: ${prices.length} trades, last ${last}; 3 asks and 3 bids around it`);
}

const balance = await chain.getBalance({ address: bob.account.address });
console.log(`done — @bob still has ${formatEther(balance)} ETH. Open the Market tab, or deposit USD/TRY from the exchange portal.`);

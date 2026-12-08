// Talking to the local chain: clients, contracts, sending transactions without waiting for each block, and keeping
// the bots registered and funded.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import nacl from 'tweetnacl';
import { bytesToHex, createPublicClient, createWalletClient, http, maxUint256, parseAbi, parseEther, zeroAddress } from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';

import { BOTS, DEPLOYMENTS_FILE, FIRST_ACCOUNT, FUNDER_KEY, FUNDING, MNEMONIC, RPC_URL } from './config.mjs';
import { log } from './log.mjs';

export const chain = createPublicClient({ chain: anvil, transport: http(RPC_URL), pollingInterval: 500 });

export const erc20Abi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
]);
export const deskAbi = parseAbi([
  'function createOrder(address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry) payable returns (uint256)',
  'function fillOrders(uint256[] ids, uint256[] sellAmounts, uint256 maxPay) payable returns (uint256 paid, uint256 received)',
  'function cancelOrder(uint256 id)',
  'event OrderCreated(uint256 indexed id, address indexed maker, address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry)',
  'event OrderFilled(uint256 indexed id, address indexed maker, address indexed taker, uint256 sellAmount, uint256 buyAmount, uint256 sellRemaining)',
  'event OrderCancelled(uint256 indexed id, address indexed maker, uint256 refunded)',
]);
const registryAbi = parseAbi([
  'function register(string username, bytes32 encryptionKey)',
  'function resolveByAddress(address user) view returns ((string username, bytes32 encryptionKey, uint64 registeredAt))',
]);

/** Contract addresses from the deploy job, and the asset symbol ↔ token address maps (ETH is the zero address). */
export function loadDeployment() {
  const contracts = JSON.parse(readFileSync(DEPLOYMENTS_FILE, 'utf8')).contracts;
  for (const name of ['SwapDesk', 'Registry', 'ChatToken', 'UsdToken', 'TryToken', 'BtcToken']) {
    if (!contracts[name]) throw new Error(`${name} is not in ${DEPLOYMENTS_FILE} — deploy the contracts first`);
  }
  const tokens = { ETH: zeroAddress, USD: contracts.UsdToken.address, TRY: contracts.TryToken.address, BTC: contracts.BtcToken.address, CHAT: contracts.ChatToken.address };
  const symbols = Object.fromEntries(Object.entries(tokens).map(([symbol, address]) => [address.toLowerCase(), symbol]));
  return { desk: contracts.SwapDesk.address, registry: contracts.Registry.address, tokens, symbols };
}

/** Whole units → wei (18 decimals), rounded to 9 decimals so no floating-point tail reaches the chain. */
export const wei = (units) => (BigInt(Math.round(units * 1e9)) * 10n ** 9n);
export const units = (amount) => Number(amount) / 1e18;

/**
 * A wallet that sends transactions back to back without waiting for each to be mined: it keeps its own nonce and a
 * fixed gas limit, so many orders can go into one block. A reverted transaction only costs (free) test gas. When a
 * send fails the nonce is read again from the chain, which also fills any gap.
 */
export class Trader {
  constructor(account, name, role, style) {
    this.account = account;
    this.address = account.address;
    this.name = name;
    this.role = role;
    this.style = style;
    this.wallet = createWalletClient({ account, chain: anvil, transport: http(RPC_URL) });
    this.nonce = null;
    this.loadingNonce = null;
  }

  /** The next nonce. Concurrent callers share one read from the chain, then each takes the next number. */
  async nextNonce() {
    if (this.nonce === null) {
      this.loadingNonce ??= chain.getTransactionCount({ address: this.address, blockTag: 'pending' }).then((count) => {
        this.nonce = count;
        this.loadingNonce = null;
      });
      await this.loadingNonce;
    }
    return this.nonce++;
  }

  async send(request) {
    const nonce = await this.nextNonce();
    let hash;
    try {
      hash = await this.wallet.writeContract({ ...request, nonce, gas: 2_000_000n });
    } catch (error) {
      this.nonce = null; // read it again next time
      throw error;
    }
    const receipt = await chain.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (receipt.status !== 'success') throw new Error(`${request.functionName} reverted`);
    return receipt;
  }
}

export function createTraders() {
  return BOTS.map((bot, i) => new Trader(mnemonicToAccount(MNEMONIC, { addressIndex: FIRST_ACCOUNT + i }), bot.name, bot.role, bot.style));
}

/** Gives every bot a username in the Registry (with an encryption key, so people can message it like anyone). */
export async function register(traders, registry) {
  await Promise.all(
    traders.map(async (trader) => {
      const existing = await chain.readContract({ address: registry, abi: registryAbi, functionName: 'resolveByAddress', args: [trader.address] }).catch(() => null);
      if (existing?.username) return;
      const secret = new Uint8Array(createHash('sha256').update(`chainchat-market-bot-${trader.name}`).digest());
      const encryptionKey = bytesToHex(nacl.box.keyPair.fromSecretKey(secret).publicKey);
      await trader.send({ address: registry, abi: registryAbi, functionName: 'register', args: [trader.name, encryptionKey] });
      log(`registered @${trader.name} (${trader.address})`);
    }),
  );
}

let funder = null;

/**
 * Tops every bot up to FUNDING whenever an asset falls below half of it: tokens are minted by their owner (the
 * deployer account), ETH is set directly on Anvil. Run at start and then every minute, so trading never runs dry.
 * The deployer key is shared with the backend's faucet: a clashing transaction just fails and is retried next minute.
 */
export async function fund(traders, tokens) {
  funder ??= new Trader(privateKeyToAccount(FUNDER_KEY), 'funder', 'funder');
  const work = [];
  for (const trader of traders) {
    const eth = await chain.getBalance({ address: trader.address });
    if (eth < parseEther(String(FUNDING.ETH / 2))) {
      work.push(chain.request({ method: 'anvil_setBalance', params: [trader.address, `0x${parseEther(String(FUNDING.ETH)).toString(16)}`] }));
    }
    for (const symbol of ['USD', 'TRY', 'BTC', 'CHAT']) {
      const balance = await chain.readContract({ address: tokens[symbol], abi: erc20Abi, functionName: 'balanceOf', args: [trader.address] });
      const target = parseEther(String(FUNDING[symbol]));
      if (balance >= target / 2n) continue;
      work.push(
        funder
          .send({ address: tokens[symbol], abi: erc20Abi, functionName: 'mint', args: [trader.address, target - balance] })
          .catch((error) => log(`could not top up @${trader.name} with ${symbol}: ${error.shortMessage ?? error.message}`)),
      );
    }
  }
  await Promise.all(work);
}

/** Lets the SwapDesk take each bot's tokens (once; the allowance never runs out). Retried until every one is set. */
export async function approveAll(traders, tokens, desk) {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await approveMissing(traders, tokens, desk)) return;
  }
  throw new Error('could not approve the SwapDesk for every bot');
}

/** Sends the approvals that are missing; true when none were. */
async function approveMissing(traders, tokens, desk) {
  let missing = 0;
  await Promise.all(
    traders.flatMap((trader) =>
      ['USD', 'TRY', 'BTC', 'CHAT'].map(async (symbol) => {
        const allowance = await chain.readContract({ address: tokens[symbol], abi: erc20Abi, functionName: 'allowance', args: [trader.address, desk] });
        if (allowance >= maxUint256 / 2n) return;
        missing++;
        await trader
          .send({ address: tokens[symbol], abi: erc20Abi, functionName: 'approve', args: [desk, maxUint256] })
          .catch((error) => log(`@${trader.name} could not approve ${symbol}: ${error.shortMessage ?? error.message}`));
      }),
    ),
  );
  return missing === 0;
}

/** Waits until the chain answers and the contracts are there (the stack may still be starting). */
export async function waitForChain(desk) {
  for (;;) {
    try {
      const code = await chain.getCode({ address: desk });
      if (code && code !== '0x') return;
      log('waiting for the SwapDesk contract to be deployed…');
    } catch {
      log(`waiting for the chain at ${RPC_URL}…`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

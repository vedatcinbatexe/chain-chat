// ChainChat demo bot: signs in as a local demo user (default @bob), verifies and decrypts incoming messages, and
// replies with a signed, hash-chained, encrypted message — an independent client that speaks the same protocol
// as the app. It shows "typing…" before replying, verifies payments on-chain, and in groups also reacts with 👍.
// LOCAL DEMO ONLY (see common.mjs).
// Usage: node scripts/demo/chat-bot.mjs [bob|alice|carol] [group invite link or code]
import { API, RPC, anvil, chain, conversationIdFor, demoUser, deployment, hashMessage, nacl, resolveUser, signalR, viem } from './common.mjs';

const { bytesToHex, hexToBytes, hexToString, stringToHex, recoverMessageAddress, parseAbi, parseEventLogs, formatUnits } = viem;
const { name, account, encSecret } = demoUser(process.argv[2] ?? 'bob');
// Token contract (lowercase) → symbol, for the tokens deployed on this chain.
const tokens = Object.fromEntries(
  [['CHAT', 'ChatToken'], ['USD', 'UsdToken'], ['TRY', 'TryToken'], ['BTC', 'BtcToken']].filter(([, name]) => deployment[name]).map(([symbol, name]) => [deployment[name].address.toLowerCase(), symbol]),
);
const erc20Abi = parseAbi(['function approve(address spender, uint256 value) returns (bool)', 'function balanceOf(address account) view returns (uint256)']);
const swapAbi = parseAbi([
  'function getOrder(uint256 id) view returns ((address maker, address taker, address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry, uint8 status, uint256 sellRemaining, uint256 buyRemaining))',
  'function fillOrder(uint256 id, uint256 sellAmount) payable',
]);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), `[@${name}]`, ...a);

async function signIn() {
  const n = await (await fetch(`${API}/api/v1/auth/nonce`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: account.address }) })).json();
  const now = new Date();
  const message = [`${n.domain} wants you to sign in with your Ethereum account:`, account.address, '', n.statement, '', `URI: ${n.uri}`, 'Version: 1', `Chain ID: ${n.chainId}`, `Nonce: ${n.nonce}`, `Issued At: ${now.toISOString()}`, `Expiration Time: ${new Date(now.getTime() + 300000).toISOString()}`].join('\n');
  const r = await fetch(`${API}/api/v1/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, signature: await account.signMessage({ message }) }) });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  const session = await r.json();
  return { token: session.token, expiresAt: Date.parse(session.expiresAt) };
}

// The server's token lasts an hour. The bot signs in again shortly before it expires — and whenever it has to
// reconnect — so it keeps working for as long as it runs.
let session = null;
let signingIn = null;
async function getToken() {
  if (session && session.expiresAt - 60_000 > Date.now()) return session.token;
  signingIn ??= signIn()
    .then((fresh) => {
      if (session) log('signed in again (the previous session expired)');
      session = fresh;
    })
    .finally(() => {
      signingIn = null;
    });
  await signingIn;
  return session.token;
}
const authHeaders = async () => ({ authorization: `Bearer ${await getToken()}`, 'content-type': 'application/json' });

// The first sign-in is retried, so the bot can be started before the API is up.
for (;;) {
  try {
    await getToken();
    break;
  } catch (error) {
    log(`could not sign in (${error.message.split('\n')[0]}) — trying again in 3 s`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
log('signed in as', account.address);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Optional: join a group by its invite link/code.
const invite = process.argv[3]?.trim().match(/([A-Za-z0-9]{16,32})\/?$/)?.[1];
if (invite) {
  const r = await fetch(`${API}/api/v1/groups/join`, { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ inviteCode: invite }) });
  if (!r.ok) throw new Error(`join failed: ${r.status} ${await r.text()}`);
  const group = await r.json();
  log(`joined group "${group.name}" (${group.members.length} members)`);
}

/** The group for a conversation id, or null for a 1:1 chat. Always fresh, so new members get the next message. */
async function groupOf(conversationId) {
  const r = await fetch(`${API}/api/v1/groups/${conversationId}`, { headers: await authHeaders() });
  return r.ok ? r.json() : null;
}

// Group encryption (SDD §6.5): one random message key, wrapped for every member's on-chain key.
function decryptGroup(ciphertext, senderKey) {
  try {
    const envelope = JSON.parse(hexToString(ciphertext));
    const entry = hexToBytes(envelope.k[account.address.toLowerCase()]);
    const messageKey = nacl.box.open(entry.subarray(24), entry.subarray(0, 24), hexToBytes(senderKey), encSecret);
    const plain = messageKey && nacl.secretbox.open(hexToBytes(envelope.c), hexToBytes(envelope.n), messageKey);
    return plain ? new TextDecoder().decode(plain) : null;
  } catch {
    return null;
  }
}
const holdsAllAbi = parseAbi(['function holdsAll(address owner, uint256[] typeIds) view returns (bool)']);

async function encryptGroup(text, group) {
  const messageKey = nacl.randomBytes(32);
  const nonce = nacl.randomBytes(24);
  const required = (group.requiredBadges ?? []).map((badge) => BigInt(badge.id));
  const k = {};
  for (const member of group.members) {
    const registration = await resolveUser(member.address);
    if (!registration.username) continue;
    // NFT-gated group: like the apps, check the member's badges on the chain instead of trusting the server's list.
    if (group.requiredBadgeContract && required.length > 0) {
      const holds = await chain.readContract({ address: group.requiredBadgeContract, abi: holdsAllAbi, functionName: 'holdsAll', args: [member.address, required] });
      if (!holds) {
        log(`  not encrypting to ${member.username ?? member.address}: a required badge is missing`);
        continue;
      }
    }
    const wrapNonce = nacl.randomBytes(24);
    k[member.address.toLowerCase()] = bytesToHex(new Uint8Array([...wrapNonce, ...nacl.box(messageKey, wrapNonce, hexToBytes(registration.encryptionKey), encSecret)]));
  }
  return stringToHex(JSON.stringify({ v: 1, n: bytesToHex(nonce), c: bytesToHex(nacl.secretbox(new TextEncoder().encode(text), nonce, messageKey)), k }));
}

const heads = new Map(); // conversationId → { seq, messageHash } of my last message
async function myHead(conversationId) {
  if (heads.has(conversationId)) return heads.get(conversationId);
  const r = await fetch(`${API}/api/v1/conversations/${conversationId}/messages?limit=200`, { headers: await authHeaders() });
  const mine = r.ok ? (await r.json()).filter((m) => m.sender.toLowerCase() === account.address.toLowerCase()) : [];
  const last = mine.sort((a, b) => Number(BigInt(a.seq) - BigInt(b.seq))).at(-1);
  const head = last ? { seq: BigInt(last.seq), messageHash: last.messageHash } : { seq: 0n, messageHash: `0x${'00'.repeat(32)}` };
  heads.set(conversationId, head);
  return head;
}

const connection = new signalR.HubConnectionBuilder().withUrl(`${API}/hubs/chat`, { accessTokenFactory: getToken }).withAutomaticReconnect({ nextRetryDelayInMilliseconds: () => 2000 }).configureLogging(signalR.LogLevel.Warning).build();

// Live events the bot does not act on (registered so SignalR does not warn about them).
for (const event of ['PaymentUpdated', 'TypingChanged', 'PresenceChanged', 'ReactionChanged', 'ConversationUpdated', 'MarketChanged']) connection.on(event, () => {});
connection.on('MessageDeleted', (m) => log(`✂ message ${m.id} was deleted by its sender — content erased, signed header kept`));

connection.on('MessageReceived', async (m) => {
  if (m.sender.toLowerCase() === account.address.toLowerCase()) return;
  const peer = await resolveUser(m.sender);
  const group = await groupOf(m.conversationId);

  const recomputed = hashMessage(m);
  const signer = await recoverMessageAddress({ message: { raw: recomputed }, signature: m.signature });
  const signatureOk = recomputed === m.messageHash.toLowerCase() && signer.toLowerCase() === m.sender.toLowerCase();

  let text;
  if (group) {
    text = decryptGroup(m.ciphertext, peer.encryptionKey);
  } else {
    const bytes = hexToBytes(m.ciphertext);
    const opened = nacl.box.open(bytes.subarray(24), bytes.subarray(0, 24), hexToBytes(peer.encryptionKey), encSecret);
    text = opened ? new TextDecoder().decode(opened) : null;
  }
  log(`← ${group ? `[${group.name}] ` : ''}@${peer.username} seq ${m.seq} | signature ${signatureOk ? 'VALID' : 'INVALID'} | decrypted: ${JSON.stringify(text)}`);
  if (!signatureOk || text === null) return;
  // A reply carries its text in a small JSON payload that names the answered message by hash.
  let replied = null;
  try { replied = JSON.parse(text); } catch {}
  if (replied?.$chainchat === 'reply' && typeof replied.text === 'string') {
    log(`  it is a reply to message ${replied.to?.hash?.slice(0, 12)}…`);
    text = replied.text;
  }
  // Never answer another bot, or two bots in one group would talk forever.
  if (group && text.startsWith('🤖')) return;

  // A payment message: verify the transfer on-chain ourselves before thanking anyone.
  let replyText = `🤖 @${name} got your message: "${text}"`;
  let payment = null;
  try { payment = JSON.parse(text); } catch {}
  if (payment?.$chainchat === 'payment') {
    const claimed = payment.token ?? 'CHAT';
    log(`  payment claim: ${formatUnits(BigInt(payment.amount), 18)} ${claimed}, tx ${payment.txHash.slice(0, 12)}… — checking the transaction on-chain`);
    const receipt = await chain.waitForTransactionReceipt({ hash: payment.txHash });
    const fromSenderToMe = (from, to) => from.toLowerCase() === m.sender.toLowerCase() && to.toLowerCase() === account.address.toLowerCase();

    // What the transaction really paid me: Transfer events of the supported tokens, and the ETH it carried.
    const paid = parseEventLogs({ abi: parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']), eventName: 'Transfer', logs: receipt.logs })
      .filter((l) => tokens[l.address.toLowerCase()] && fromSenderToMe(l.args.from, l.args.to))
      .map((l) => ({ asset: tokens[l.address.toLowerCase()], value: l.args.value }));
    const tx = await chain.getTransaction({ hash: payment.txHash });
    if (tx.to && tx.value > 0n && fromSenderToMe(tx.from, tx.to)) paid.push({ asset: 'ETH', value: tx.value });

    const asset = paid[0]?.asset;
    const received = paid.filter((p) => p.asset === asset).reduce((sum, p) => sum + p.value, 0n);
    log(`  on-chain: ${receipt.status}, received ${asset ? `${formatUnits(received, 18)} ${asset}` : 'nothing'} in block ${receipt.blockNumber}`);
    replyText = receipt.status === 'success' && received > 0n
      ? `🤖 Thanks @${peer.username}! I verified ${formatUnits(received, 18)} ${asset} on-chain (block ${receipt.blockNumber}).${payment.note ? ` Your note: "${payment.note}"` : ''}`
      : `🤖 Hmm — that transaction did not send me anything. Nice try.`;
  }

  // A voice message: fetch the encrypted audio, check it against the fingerprint in the signed message, decrypt it.
  if (payment?.$chainchat === 'voice') {
    const seconds = Math.round(payment.durationMs / 1000);
    const length = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const response = await fetch(`${API}/api/v1/attachments/${payment.id}`, { headers: await authHeaders() });
    if (!response.ok) {
      replyText = `🤖 I got a voice message (${length}), but the audio is not on the server.`;
    } else {
      const blob = new Uint8Array(await response.arrayBuffer());
      const matches = viem.keccak256(blob).toLowerCase() === String(payment.hash).toLowerCase();
      const audio = matches ? nacl.secretbox.open(blob.subarray(24), blob.subarray(0, 24), hexToBytes(payment.key)) : null;
      log(`  voice message ${length}: ${blob.length} bytes, fingerprint ${matches ? 'matches' : 'DOES NOT MATCH'}, ${audio ? `decrypted ${audio.length} bytes of audio` : 'not decrypted'}`);
      replyText = !matches
        ? `🤖 That voice message does not match its signed fingerprint — the audio was changed after you sent it.`
        : audio
          ? `🤖 I received your voice message (${length}, ${Math.round(audio.length / 1024)} KB). Its fingerprint matches the signed message. I cannot listen, I am a bot.`
          : `🤖 I got a voice message (${length}), but could not decrypt the audio.`;
    }
  }

  // A photo or GIF: the same check as for voice — fetch, compare with the signed fingerprint, decrypt.
  if (payment?.$chainchat === 'image') {
    const kind = payment.mime === 'image/gif' ? 'GIF' : 'photo';
    const response = await fetch(`${API}/api/v1/attachments/${payment.id}`, { headers: await authHeaders() });
    if (!response.ok) {
      replyText = `🤖 I got a ${kind}, but the file is not on the server.`;
    } else {
      const blob = new Uint8Array(await response.arrayBuffer());
      const matches = viem.keccak256(blob).toLowerCase() === String(payment.hash).toLowerCase();
      const picture = matches ? nacl.secretbox.open(blob.subarray(24), blob.subarray(0, 24), hexToBytes(payment.key)) : null;
      log(`  ${kind} ${payment.width}×${payment.height}: ${blob.length} bytes, fingerprint ${matches ? 'matches' : 'DOES NOT MATCH'}, ${picture ? `decrypted ${picture.length} bytes` : 'not decrypted'}`);
      replyText = !matches
        ? `🤖 That ${kind} does not match its signed fingerprint — the file was changed after you sent it.`
        : picture
          ? `🤖 Nice ${kind}! ${payment.width}×${payment.height}, ${Math.round(picture.length / 1024)} KB, and its fingerprint matches the signed message.`
          : `🤖 I got a ${kind}, but could not decrypt it.`;
    }
  }

  // A swap offer (SDD §6.9): read the order from the contract — not from the message — and accept it if it is
  // really the sender's, still open, and the bot holds what the maker asks for.
  if (payment?.$chainchat === 'swap' && deployment.SwapDesk) {
    const desk = deployment.SwapDesk.address;
    const ZERO = '0x0000000000000000000000000000000000000000';
    const symbolOf = (token) => (token === ZERO ? 'ETH' : (tokens[token.toLowerCase()] ?? 'an unknown token'));
    const show = (amount, token) => `${formatUnits(amount, 18)} ${symbolOf(token)}`;
    try {
      const id = BigInt(payment.orderId);
      const order = await chain.readContract({ address: desk, abi: swapAbi, functionName: 'getOrder', args: [id] });
      // Someone may have bought part of it already: the bot takes whatever is left.
      const offer = `${show(order.sellRemaining, order.sellToken)} for ${show(order.buyRemaining, order.buyToken)}`;
      const balance = order.buyToken === ZERO
        ? await chain.getBalance({ address: account.address })
        : await chain.readContract({ address: order.buyToken, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });

      if (order.maker.toLowerCase() !== m.sender.toLowerCase()) replyText = `🤖 Swap #${id} is not your order, so I will not touch it.`;
      else if (order.status !== 1 || Number(order.expiry) * 1000 < Date.now()) replyText = `🤖 Swap #${id} is no longer open.`;
      else if (balance < order.buyRemaining) replyText = `🤖 I would take ${offer}, but I do not have ${show(order.buyRemaining, order.buyToken)}.`;
      else {
        log(`  swap #${id}: ${offer} — accepting`);
        const wallet = viem.createWalletClient({ account, chain: anvil, transport: viem.http(RPC) });
        if (order.buyToken !== ZERO) {
          await chain.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: order.buyToken, abi: erc20Abi, functionName: 'approve', args: [desk, order.buyRemaining] }) });
        }
        const hash = await wallet.writeContract({ address: desk, abi: swapAbi, functionName: 'fillOrder', args: [id, order.sellRemaining], value: order.buyToken === ZERO ? order.buyRemaining : 0n });
        const receipt = await chain.waitForTransactionReceipt({ hash });
        log(`  swap #${id}: ${receipt.status} in block ${receipt.blockNumber}`);
        replyText = receipt.status === 'success'
          ? `🤖 Deal! I accepted swap #${id}: I gave ${show(order.buyRemaining, order.buyToken)} and received ${show(order.sellRemaining, order.sellToken)} (block ${receipt.blockNumber}).`
          : `🤖 I tried to accept swap #${id}, but the transaction was reverted.`;
      }
    } catch (error) {
      log('  swap failed:', error.shortMessage ?? error.message);
      replyText = `🤖 I could not accept that swap (${error.shortMessage ?? 'the order does not exist'}).`;
    }
  }

  // Group extras: react to the message and show "typing…" for a moment.
  const conversationId = group ? m.conversationId : conversationIdFor(account.address, m.sender);
  if (group) {
    await connection.invoke('React', m.id, '👍').catch((error) => log('reaction failed:', error.message));
    if (!['voice', 'image', 'swap'].includes(payment?.$chainchat)) replyText = `🤖 @${name} here — @${peer.username} said: "${text}"`;
  }
  // Show "typing…" for a while (re-sent every 2 s, the apps drop it after 6 s without an update).
  log('  typing…');
  for (let i = 0; i < 3; i++) {
    await connection.invoke('Typing', conversationId, true).catch(() => {});
    await sleep(2000);
  }

  // Reply: encrypt to the sender's on-chain key (or to every group member), link to my previous message, sign.
  const head = await myHead(conversationId);
  let ciphertext;
  if (group) {
    ciphertext = await encryptGroup(replyText, group);
  } else {
    const nonce = nacl.randomBytes(24);
    const box = nacl.box(new TextEncoder().encode(replyText), nonce, hexToBytes(peer.encryptionKey), encSecret);
    ciphertext = bytesToHex(new Uint8Array([...nonce, ...box]));
  }
  const reply = { conversationId, sender: account.address, seq: (head.seq + 1n).toString(), prevHash: head.messageHash, ciphertext, clientTimestamp: Date.now().toString() };
  const hash = hashMessage(reply);
  const signature = await account.signMessage({ message: { raw: hash } });

  try {
    const stored = await connection.invoke('SendMessage', { conversationId, recipient: group ? null : m.sender, seq: reply.seq, prevHash: reply.prevHash, ciphertext, clientTimestamp: reply.clientTimestamp, signature });
    heads.set(conversationId, { seq: head.seq + 1n, messageHash: hash });
    await connection.invoke('Typing', conversationId, false).catch(() => {});
    log(`→ replied seq ${stored.seq} (stored as message #${stored.id})`);
  } catch (error) {
    log('reply rejected:', error.message);
    heads.delete(conversationId);
  }
});

connection.onreconnecting(() => log('connection lost — reconnecting…'));
connection.onreconnected(() => log('reconnected'));

// The first connection is retried too, so the bot can be started before the API is up.
for (;;) {
  try {
    await connection.start();
    break;
  } catch (error) {
    log(`could not connect (${error.message.split('\n')[0]}) — trying again in 3 s`);
    await sleep(3000);
  }
}
log('connected to /hubs/chat — waiting for messages');

using System.Numerics;

namespace ChainChat.Core.Domain;

// Conventions:
// - Addresses are stored lowercase (EthAddress.Normalize); hashes and ids are 0x-prefixed lowercase hex.
// - Rows mirrored from the chain (User, Payment, ...) are a cache: the blockchain stays the source of truth (SDD §4.3).

/// <summary>A registered user, mirrored from the Registry contract's UserRegistered / KeyUpdated events.</summary>
public class User
{
    public required string Address { get; set; }
    public required string Username { get; set; }
    /// <summary>X25519 public key (32 bytes, hex) used for end-to-end encryption.</summary>
    public required string EncryptionPublicKey { get; set; }
    public required string RegistrationTxHash { get; set; }
    public long RegisteredAtBlock { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public enum ConversationType
{
    Direct,
    Group,
}

/// <summary>A 1:1 or group conversation. <see cref="Id"/> is the bytes32 conversation id (SPEC.md §2).</summary>
public class Conversation
{
    public required string Id { get; set; }
    public ConversationType Type { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    public Group? Group { get; set; }
    public List<Participant> Participants { get; set; } = [];
}

/// <summary>Settings of a group conversation. Members join with the invite code (SDD §6.5).</summary>
public class Group
{
    public required string ConversationId { get; set; }
    public required string Name { get; set; }
    /// <summary>Secret code in the invite link (chainchat://join/{code}); anyone with the link can join.</summary>
    public required string InviteCode { get; set; }
    /// <summary>Optional ERC-721 contract (lowercase address) whose badge is required to join and stay a member (SDD §6.5).</summary>
    public string? RequiredBadgeContract { get; set; }
    /// <summary>Badge type ids (in <see cref="RequiredBadgeContract"/>) a member must hold — all of them. Empty for open groups.</summary>
    public int[] RequiredBadgeTypes { get; set; } = [];
    public int MaxMembers { get; set; } = 20;
    public required string CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>Membership of an address in a conversation. <see cref="RemovedAt"/> is set when a badge is transferred away.</summary>
public class Participant
{
    public required string ConversationId { get; set; }
    public required string Address { get; set; }
    public DateTimeOffset JoinedAt { get; set; }
    public DateTimeOffset? RemovedAt { get; set; }

    /// <summary>
    /// Read receipts (SDD §6.13): the id of the newest message of the conversation that reached this member's app.
    /// One bookmark instead of a row per message — everything up to it counts as delivered. Only moves forward.
    /// </summary>
    public long DeliveredUpTo { get; set; }

    /// <summary>The id of the newest message this member has seen with the chat open. Never ahead of <see cref="DeliveredUpTo"/>: a read message was delivered.</summary>
    public long ReadUpTo { get; set; }
}

/// <summary>An emoji reaction to a message. Metadata, visible to the server (unlike message content).</summary>
public class MessageReaction
{
    public long MessageId { get; set; }
    public required string Address { get; set; }
    public required string Emoji { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public enum MessageType
{
    Text,
    Payment,
}

/// <summary>A signed, hash-chained, encrypted message (SDD §6.3). The server never sees plaintext.</summary>
public class Message
{
    public long Id { get; set; }
    public required string ConversationId { get; set; }
    public required string Sender { get; set; }
    public ulong Seq { get; set; }
    public required string PrevHash { get; set; }
    public required string MessageHash { get; set; }
    /// <summary>Encrypted payload exactly as sent; for groups, the per-member encrypted bundle.</summary>
    public required byte[] Ciphertext { get; set; }
    /// <summary>65-byte EIP-191 signature over <see cref="MessageHash"/>.</summary>
    public required byte[] Signature { get; set; }
    public ulong ClientTimestamp { get; set; }
    public DateTimeOffset ServerReceivedAt { get; set; }
    public MessageType Type { get; set; }
    public string? PaymentTxHash { get; set; }

    /// <summary>
    /// Set when the sender deleted the message: <see cref="Ciphertext"/> is erased and only its keccak256 is kept in
    /// <see cref="CiphertextHash"/>. The message hash covers that fingerprint, not the content itself, so the
    /// signature, the hash chain and the anchoring proof of a deleted message can still be verified (SDD §6.10).
    /// </summary>
    public DateTimeOffset? DeletedAt { get; set; }
    public string? CiphertextHash { get; set; }

    // Anchoring (SDD §6.6) — set once the message is included in a confirmed batch.
    public long? AnchorBatchId { get; set; }
    public int? LeafIndex { get; set; }
    public string[]? MerkleProof { get; set; }
}

public enum PaymentStatus
{
    Pending,
    Confirmed,
    Failed,
}

/// <summary>An in-chat payment in ETH or an ERC-20 token. Status comes only from the on-chain receipt (SDD §6.4).</summary>
public class Payment
{
    public required string TxHash { get; set; }
    public required string From { get; set; }
    public required string To { get; set; }
    /// <summary>The asset that was paid (ETH, CHAT, USD, …), as the chain shows it; set once confirmed.</summary>
    public string? Asset { get; set; }
    /// <summary>Amount in the smallest unit (uint256).</summary>
    public BigInteger Amount { get; set; }
    public PaymentStatus Status { get; set; }
    /// <summary>Why a payment failed: TransactionNotFound, TransactionReverted or NoMatchingTransfer.</summary>
    public string? FailureReason { get; set; }
    public long? BlockNumber { get; set; }
    public long? MessageId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? ConfirmedAt { get; set; }
}

public enum AnchorBatchStatus
{
    /// <summary>Built and stored with its proofs; transaction not sent yet.</summary>
    Pending,
    /// <summary>anchorRoot transaction sent; waiting to be mined and indexed.</summary>
    Submitted,
    /// <summary>RootAnchored event seen on-chain with enough confirmations.</summary>
    Confirmed,
    /// <summary>The transaction failed; the batch's messages were released to be anchored again.</summary>
    Failed,
}

/// <summary>A batch of messages whose Merkle root was anchored on-chain (SDD §6.6).</summary>
public class AnchorBatch
{
    public long Id { get; set; }
    public required string Root { get; set; }
    public long FromMessageId { get; set; }
    public long ToMessageId { get; set; }
    public int LeafCount { get; set; }
    public AnchorBatchStatus Status { get; set; }
    /// <summary>The batch index in the Anchor contract (from the RootAnchored event); set once confirmed.</summary>
    public long? ChainBatchId { get; set; }
    public string? TxHash { get; set; }
    public long? BlockNumber { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? AnchoredAt { get; set; }
}

/// <summary>Indexer progress per contract, so it resumes after a restart (SDD §10).</summary>
public class ChainSyncState
{
    public required string ContractName { get; set; }
    public long LastProcessedBlock { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>An event the indexer has already applied, identified by tx hash + log index (idempotency, SDD §10).</summary>
public class ProcessedChainEvent
{
    public required string TxHash { get; set; }
    public int LogIndex { get; set; }
    public long BlockNumber { get; set; }
    /// <summary>Kept so a reorg can be detected by comparing with the canonical block hash.</summary>
    public required string BlockHash { get; set; }
    public DateTimeOffset ProcessedAt { get; set; }
}

/// <summary>A one-time test-ETH drip to a new address (demo only, SDD §4.2).</summary>
public class GasDrip
{
    public required string Address { get; set; }
    public required string TxHash { get; set; }
    public BigInteger AmountWei { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

// ---- Admin dashboard (SDD §4.4) ----

/// <summary>A wallet allowed into the admin dashboard, added by another admin. Root admins come from configuration.</summary>
public class AdminAccount
{
    public required string Address { get; set; }
    public string? Note { get; set; }
    public required string AddedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>A wallet blocked from signing in, sending messages and joining groups. Its on-chain identity is untouched.</summary>
public class BannedUser
{
    public required string Address { get; set; }
    public string? Reason { get; set; }
    public required string BannedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public enum FundingAsset
{
    Eth,
    Chat,
    /// <summary>A ClassBadge (ERC-721) minted to the address; the amount is 1.</summary>
    Badge,
}

/// <summary>Test ETH sent, or CHAT or a ClassBadge minted, to an address by an admin from the dashboard.</summary>
public class AdminFunding
{
    public long Id { get; set; }
    public required string Address { get; set; }
    public FundingAsset Asset { get; set; }
    /// <summary>Amount in the smallest unit (wei).</summary>
    public BigInteger Amount { get; set; }
    public required string TxHash { get; set; }
    public required string Admin { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>What an admin changed, and when (append-only).</summary>
public class AdminAuditEntry
{
    public long Id { get; set; }
    public required string Admin { get; set; }
    public required string Action { get; set; }
    public string? Target { get; set; }
    public string? Details { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>A runtime setting changed from the dashboard; missing keys use their default.</summary>
public class SystemSetting
{
    public required string Key { get; set; }
    public required string Value { get; set; }
    public required string UpdatedBy { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>A message an admin sent to all users from the dashboard; shown as a notification in connected apps.</summary>
public class Announcement
{
    public long Id { get; set; }
    public required string Title { get; set; }
    public required string Body { get; set; }
    public required string Admin { get; set; }
    /// <summary>How many wallets were connected when it was sent.</summary>
    public int OnlineRecipients { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

// ---- Assets and the exchange portal (SDD §4.5) ----

public enum AssetTransferKind
{
    /// <summary>Balance created by the server: a token mint, or test ETH from the funder.</summary>
    Funding,
    /// <summary>From an exchange wallet into a ChainChat wallet.</summary>
    Deposit,
    /// <summary>From a ChainChat wallet to an exchange wallet.</summary>
    Withdrawal,
    /// <summary>From a ChainChat wallet to any other address.</summary>
    Transfer,
}

/// <summary>
/// A transaction that moved an asset, kept as history for the portal and the dashboard. It is a log, not a ledger:
/// balances are always read from the chain.
/// </summary>
public class AssetTransfer
{
    public required string TxHash { get; set; }
    public required string From { get; set; }
    public required string To { get; set; }
    /// <summary>The asset's symbol, e.g. ETH, CHAT, USD.</summary>
    public required string Asset { get; set; }
    /// <summary>Amount in the smallest unit (wei).</summary>
    public BigInteger Amount { get; set; }
    public AssetTransferKind Kind { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>
/// A wallet of the simulated exchange. The server holds its key, as an exchange holds its customers' wallets — it
/// is a demo wallet on the local chain and never a user's ChainChat wallet, whose key stays on the phone.
/// </summary>
public class ExchangeWallet
{
    public required string Address { get; set; }
    /// <summary>The portal account (a name the visitor chose) the wallet belongs to.</summary>
    public required string Owner { get; set; }
    public required string Label { get; set; }
    public required string PrivateKey { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>
/// An encrypted file that belongs to a message — today, a voice message (SDD §6.8). The server stores bytes it
/// cannot read: the key and the file's fingerprint travel inside the end-to-end encrypted, signed message.
/// </summary>
public class Attachment
{
    /// <summary>Random 128-bit id (32 hex characters): unguessable, so knowing it is what grants access.</summary>
    public required string Id { get; set; }
    public required string Uploader { get; set; }
    public int Size { get; set; }
    public required byte[] Content { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public enum SwapOrderStatus
{
    Open,
    Filled,
    Cancelled,
}

/// <summary>
/// A peer-to-peer swap offer in the SwapDesk contract (SDD §6.9), mirrored from its events for the dashboard.
/// The contract is the authority: it holds the locked asset and settles the swap.
/// </summary>
/// <summary>One fill of a swap order — a trade in the order book (SDD §6.11), from SwapDesk's OrderFilled event.</summary>
public class SwapFill
{
    public long Id { get; set; }
    public long OrderId { get; set; }
    public required string Maker { get; set; }
    public required string Taker { get; set; }
    /// <summary>What the taker received from the maker's locked asset.</summary>
    public required string SellAsset { get; set; }
    public BigInteger SellAmount { get; set; }
    /// <summary>What the taker paid the maker.</summary>
    public required string BuyAsset { get; set; }
    public BigInteger BuyAmount { get; set; }
    public required string TxHash { get; set; }
    public int LogIndex { get; set; }
    public long BlockNumber { get; set; }
    public DateTimeOffset FilledAt { get; set; }
}

public class SwapOrder
{
    /// <summary>The order id in the SwapDesk contract.</summary>
    public long Id { get; set; }
    public required string Maker { get; set; }
    public string? Taker { get; set; }
    /// <summary>What the maker gives: an asset symbol (ETH, CHAT, USD, …), or the address of an unknown token.</summary>
    public required string SellAsset { get; set; }
    public BigInteger SellAmount { get; set; }
    /// <summary>What the maker wants in return.</summary>
    public required string BuyAsset { get; set; }
    public BigInteger BuyAmount { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public SwapOrderStatus Status { get; set; }
    /// <summary>What is still for sale (partial fills, SDD §6.11); zero once filled or cancelled.</summary>
    public BigInteger SellRemaining { get; set; }
    /// <summary>What the maker is still owed for <see cref="SellRemaining"/>.</summary>
    public BigInteger BuyRemaining { get; set; }
    public required string CreateTxHash { get; set; }
    /// <summary>The transaction that filled or cancelled the order.</summary>
    public string? CloseTxHash { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? ClosedAt { get; set; }
}

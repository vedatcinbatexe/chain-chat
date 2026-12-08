# ChainChat — Software Design & Architecture Document

**Course:** BLM3730 Blockchain Basics — YTÜ
**Document type:** Software Design Document (SDD)
**Version:** 2.1 (MVP)

---

## 1. Introduction

### 1.1 Purpose
This document describes the architecture, technology choices, core components, data and security design of **ChainChat**, a mobile messaging application that uses a public blockchain for identity, payments, access control and message-integrity proofs.

### 1.2 Project Summary
ChainChat is a WhatsApp-like mobile messenger where **the user's wallet is their identity**. There are no phone numbers or passwords. Users sign in by signing a message with their wallet, register a username on-chain, and exchange end-to-end encrypted messages. They can also send tokens inside conversations and join groups that are gated by NFT ownership. Every message is signed by its sender and linked to the sender's previous message in a hash chain. Message history is periodically anchored on-chain with Merkle roots, so anyone can prove that the stored history has not been altered, reordered or partially deleted.

### 1.3 Goals
- Demonstrate **meaningful, justified** use of blockchain rather than putting everything on-chain.
- Every blockchain action is **publicly verifiable** on a testnet block explorer.
- Run entirely on **test wallets, test tokens and synthetic users**, with no real funds or personal data.
- Deliver a smooth mobile UX: onboarding in under 30 seconds without an external wallet app.

### 1.4 Non-Goals (MVP)
- Storing message content on-chain.
- Mainnet deployment or real-value assets.
- Media/file messages, push notifications, multi-device sync, gasless transactions.

### 1.5 Course Alignment
ChainChat applies the cryptographic and structural building blocks covered in BLM3730:

| ChainChat component | Course topic (week) |
|---|---|
| Message hashing, Merkle leaves, per-sender hash chains | Hash functions (5) |
| XSalsa20-Poly1305 message encryption | Symmetric cryptography (5) |
| X25519 key agreement, public-key registry | Asymmetric cryptography (6) |
| SIWE login and message signatures over secp256k1, address recovery | Elliptic curves & ECDSA (7) |
| Signed transactions sent from the in-app wallet | Transactions (9) |
| Merkle roots anchored on-chain, hash-linked message history | Block assembly & chain structure (11) |
| Confirmation depth and reorg-safe indexing | Proof-of-Work & fork theory (12) |
| Threat model, single-operator risks | Potential attacks (13) |
| ERC-20 test token for in-chat payments | Digital money & stablecoins (14–15) |

---

## 2. Product Overview

### 2.1 Core Features (MVP)

| # | Feature | Blockchain role |
|---|---|---|
| 1 | In-app wallet creation / import | secp256k1 keypair = identity |
| 2 | Wallet login (Sign-In with Ethereum) | Signature-based authentication |
| 3 | On-chain username & encryption key registry | Decentralized, tamper-proof directory |
| 4 | End-to-end encrypted 1:1 chat | Encryption public keys resolved from chain |
| 5 | Send tokens inside a chat | ERC-20 transfers |
| 6 | Group chat with invite links, typing, presence and reactions; optional NFT gating: the creator chooses the badge types members must hold | Member keys resolved from chain; ERC-721 ownership checked on-chain for gated groups |
| 7 | Signed, hash-chained messages with on-chain anchoring & verification | Wallet signatures + Merkle roots stored on-chain |
| 8 | Blockchain activity screen: the wallet's own on-chain history and recent anchor batches, rebuilt in the app from contract events | Event logs read directly from the chain; explorer links for every transaction |
| 12 | Swap offers in group and 1:1 chats, settled by a contract (§6.9) | Escrow and atomic settlement in a smart contract: both transfers happen or neither does |
| 11 | End-to-end encrypted voice messages, photos and GIFs in 1:1 and group chats (§6.8) | The file's fingerprint is inside the signed, anchored message, so a changed recording or picture is detected |
| 10 | Several assets, with deposits from and withdrawals to a simulated exchange (§4.5) | Native ETH and ERC-20 transfers signed on the device; balances read only from the chain |
| 9 | Web admin dashboard (§4.4) | Wallet-based admin login; ERC-20 minting by the contract owner; shows what a server operator can and cannot do |

### 2.2 On-Chain vs Off-Chain Decision

The core design principle is: **the blockchain holds trust, the server holds data.**

| Concern | Location | Reason |
|---|---|---|
| Identity (address ↔ username ↔ public key) | **On-chain** | Must be tamper-proof, and the server must not be able to swap a user's key (prevents MITM) |
| Payments | **On-chain** | Value transfer requires a trustless ledger |
| Group access rights | **On-chain** | Ownership is publicly verifiable, so the server cannot fake membership rules |
| Message integrity proof | **On-chain** (root only) | One small hash proves thousands of messages at constant cost |
| Message authenticity & ordering | **Off-chain, signed by sender** | Sender signatures and hash chains make forgery, reordering and deletion detectable without on-chain cost |
| Message content | **Off-chain** (encrypted) | Cost, latency, privacy; on-chain data is public and permanent |
| Real-time delivery, presence, read receipts | **Off-chain** | Needs millisecond latency |

### 2.3 Actors
- **User:** owns a wallet, chats, pays, joins groups.
- **Admin (course instructor / demo operator):** mints class badges, triggers anchoring, and operates the service through the web dashboard (§4.4).
- **Verifier (anyone):** checks transactions and proofs on the block explorer.

---

## 3. Technology Stack

### 3.1 Mobile

| Technology | Purpose |
|---|---|
| **React Native + TypeScript** | Cross-platform mobile app |
| **Expo** (SDK 57, Expo Go — verified on a physical iPhone in the Phase 1.2 spike) | Tooling and distribution. Expo Go lets classmates on iOS and Android run the app without sideloading |
| **React Native Paper** | Material Design UI components |
| **Expo Router** (built on React Navigation) | File-based screen navigation |
| **viem** | Wallet creation, signing, contract reads/writes |
| **expo-secure-store** | Encrypted on-device storage of private keys |
| **tweetnacl** | X25519 + XSalsa20-Poly1305 end-to-end encryption |
| **@microsoft/signalr** | Real-time connection to the backend |
| **TanStack Query** | Server-state caching and fetching |
| **Zustand** | Lightweight client state (session, wallet) |
| **react-native-get-random-values** | Secure randomness polyfill required by crypto libraries |

All mobile dependencies are pure JavaScript or included in Expo Go. Compatibility is verified on a physical iOS and Android device in the first week.

### 3.2 Backend

| Technology | Purpose |
|---|---|
| **ASP.NET Core (.NET LTS)** | REST API |
| **SignalR** | Real-time messaging hub |
| **PostgreSQL** | Persistent storage (users index, encrypted messages, payments, anchors) |
| **Entity Framework Core** | ORM and migrations |
| **In-memory stores** (`IMemoryCache`, ASP.NET Core rate limiter) | SIWE nonces, presence, cached public keys, rate limiting (single API instance) |
| **Nethereum** | Signature recovery, contract reads, event listening, anchoring transactions |
| **.NET BackgroundService** | Chain event indexer and anchoring job |
| **Serilog** | Structured logging |
| **FluentValidation** | Request validation |

The MVP runs as a **single API instance** (target: 50 concurrent users), so no distributed cache or SignalR backplane is needed. Redis is listed under future work for horizontal scaling.

### 3.3 Blockchain

| Technology | Purpose |
|---|---|
| **Base Sepolia** (EVM L2 testnet) | Public network: ~2s blocks, very low gas, free test ETH |
| **Solidity** | Smart contract language |
| **Foundry** (forge, cast, anvil) | Build, test, deploy, local chain |
| **OpenZeppelin Contracts** | Audited ERC-20, ERC-721, access-control and `MerkleProof` implementations |
| **Alchemy or Infura** | RPC provider (with a public RPC as fallback) |
| **Basescan / Blockscout** | Block explorer and contract source verification |
| **Slither** | Static security analysis |

### 3.4 Infrastructure & Tooling
- **Docker:** every server-side component (API, contract deployer, seed job) has its own Dockerfile.
- **Docker Compose:** the complete local environment (PostgreSQL, Anvil, API, deployer and seed jobs) in one command.
- **Terraform:** AWS infrastructure for a cloud `dev` environment (provided but not required for the demo, see §13).
- **GitHub Actions:** CI (contract tests, backend tests, lint).
- **Seed scripts (TypeScript + viem):** generate and fund test wallets and create on-chain demo data.

---

## 4. System Architecture

### 4.1 High-Level View

```mermaid
flowchart LR
    subgraph Device["Mobile App (React Native)"]
        UI[UI - RN Paper]
        W[Wallet & Keys<br/>secure store]
        C[E2E Crypto<br/>+ signatures]
    end

    subgraph Server["Backend (ASP.NET Core)"]
        API[REST API]
        HUB[SignalR Hub]
        IDX[Chain Indexer]
        ANC[Anchoring Job]
        DRIP[Gas Drip]
    end

    PG[(PostgreSQL)]

    subgraph Chain["Base Sepolia"]
        REG[Registry]
        TOK[Token ERC-20]
        NFT[Badge ERC-721]
        ANCH[Anchor]
    end

    UI --> API
    UI <--> HUB
    W -- signs & sends tx --> Chain
    C -- reads public keys, badges, roots --> Chain
    API --> PG
    HUB --> PG
    IDX -- reads events --> Chain
    IDX --> PG
    ANC -- anchorRoot tx --> ANCH
    DRIP -- test ETH --> Chain
    API -- balanceOf / resolve --> Chain
```

### 4.2 Component Responsibilities

**Mobile app**
- Generates and stores the wallet; private keys never leave the device.
- Signs SIWE login messages, blockchain transactions, and **every chat message**.
- Encrypts and decrypts all message content locally.
- **Resolves encryption public keys and badge ownership directly from the chain via RPC**, never from the backend. Server responses are treated as hints only.
- Sends user transactions (register, transfer) **directly to the RPC**; the server is not a custodian.
- Verifies sender signatures, hash-chain continuity and Merkle proofs against the on-chain root independently.

**REST API**
- SIWE nonce issuance and signature verification, JWT issuance.
- User search, conversation lists, message history, group metadata.
- Group join requests (with on-chain NFT check).
- Merkle proofs for messages.
- **Gas drip (demo only):** sends a small, fixed amount of test ETH to newly created addresses so classmates can register live. Limited to one drip per address and rate-limited per client.

**SignalR Hub**
- Real-time message relay, delivery and read receipts, presence, typing indicators.
- One SignalR group per conversation; membership enforced on join.
- Rejects messages whose signature, sequence number or previous hash is invalid.

**Chain Indexer (background service)**
- Subscribes to contract events: user registrations, token transfers, badge transfers, anchored roots.
- Mirrors on-chain state into PostgreSQL for fast queries (search, history).
- Updates payment status and revokes group access when badges move.

**Anchoring Job (background service)**
- Every N minutes, collects un-anchored message hashes, builds a Merkle tree (§6.7), submits the root on-chain, and stores per-message proofs.

### 4.3 Trust Boundaries
- **The device** is trusted with keys and plaintext.
- **The backend** is *untrusted for content and integrity*: it only ever sees ciphertext, and it cannot forge identity, payments or messages.
- **The blockchain** is the source of truth for identity, ownership, payments and integrity roots.
- PostgreSQL is a **cache/index of chain state**, never the authority for it.

### 4.4 Admin Dashboard
A web application (`web-dashboard/`: React, TypeScript, Tailwind CSS) for the people who operate ChainChat. It talks only to the backend's `/api/v1/admin` routes.

**Access.** Admins have no passwords either: they sign in with Sign-In with Ethereum (§6.2), using a message bound to the dashboard's own address. The backend issues a token only to admin wallets and re-checks the admin list on every request, so removing an admin takes effect immediately. *Root admins* are listed in the server configuration and can add or remove other admins; those are stored in the database.

**What admins can do**
- **Users:** search, inspect on-chain identity and balances (read from the chain), ban and unban. A ban blocks sign-in, sending messages and joining groups on this server.
- **Add balance:** send test ETH, or mint CHAT (`ChatToken.mint`, owner only), to any address. Each funding is a real transaction, recorded with the admin who made it.
- **Groups:** inspect members, remove a member, replace the invite link; see which groups are badge-gated.
- **Badges:** create badge types and mint a badge of a chosen type to a wallet (`ClassBadge.createBadgeType` / `mint`, owner only), so it can join groups that require it.
- **Messages:** metadata only — sender, conversation, size, hash, anchoring state.
- **Transactions:** in-chat payments, admin fundings, gas drips and anchor batches.
- **System:** runtime settings (pause messaging, allow group creation, maximum group size, gas drip), trigger anchoring, and view chain, indexer and configuration status. Secrets are never returned.
- **Announcements:** send a title and a short text to every connected app, where it appears as a notification. Announcements are plain server messages, not end-to-end encrypted chat messages, and are not queued for offline users.
- **Audit log:** every change made through the dashboard is appended with the admin's address.

**What admins cannot do.** The trust boundaries of §4.3 apply to admins as well. They cannot read messages (the server has only ciphertext), and the dashboard deliberately has no action to edit or delete messages: every message is signed, hash-chained and anchored, so such a change would be detected by the apps. They also cannot take away a username or funds, because those live on the chain. Admin power is limited to *availability on this server* (bans, pausing, group membership) and to the admin key's on-chain rights (minting, anchoring).

### 4.5 Assets, Deposits and Withdrawals
**Assets.** A wallet can hold and send the chain's native ETH and several ERC-20 tokens: CHAT, BTC, and the fiat currencies **USD** and **TRY** (one generic `TestToken` contract deployed three times). USD and TRY are *tokenized fiat*, as USDT or BiLira's TRYB are on public chains: one token stands for one dollar or one lira, so fiat moves, trades and settles on the chain exactly like any other asset. The backend lists the available assets in `/api/v1/system/info`; the app shows a balance for each and can send any of them.

**Balances are never stored.** Every balance shown anywhere — the app, the admin dashboard, the exchange portal — is read from the chain (`balanceOf`, or the account balance for ETH). The database keeps only a *history* of transfers, as a log for the screens.

**The exchange portal** (`web-exchange/`) is a simulated exchange that stands for the outside world. A visitor creates wallets, gives them test balances, and deposits from them into ChainChat.
- An exchange wallet is a real address on the chain whose key the **server** holds, as an exchange holds its customers' wallets. It is never a user's ChainChat wallet.
- *Adding a balance* mints the token to the wallet (or sends test ETH) with the admin key.
- *A deposit* is an ordinary ERC-20 or ETH transfer from the exchange wallet to the user's address, found by username. The server sends it, records it, and notifies the user's app.
- The portal has no login and can create balances, so its API exists only when `Exchange:Enabled` is set (local development).

**Withdrawals and sending.** In the app, *Withdraw* lists the wallets of the user's exchange account (linked once, by its name) and sends an asset to the one they pick; *Send* does the same to any address or username. The transaction is **signed on the phone and sent straight to the chain**; the server never holds the user's key and cannot move a user's funds. Afterwards the app reports the transaction hash. The server does not take the app's word for it: it reads the transaction from the chain, checks that it came from the signed-in wallet, records it, and notifies the recipient if they are a ChainChat user. If the report is lost, nothing is lost: the transfer is final on-chain and appears in the Activity tab regardless.

---

## 5. Blockchain Design

### 5.1 Network Choice
**Base Sepolia** was chosen because:
- It is **public**, so every action is independently verifiable (a local chain proves nothing to an outsider).
- ~2-second blocks make live demos feel instant.
- Gas costs are negligible, so many test users can be funded from one faucet wallet.
- It is EVM-compatible, so the standard tooling (Foundry, OpenZeppelin, viem, Nethereum) works unchanged.

Local **Anvil** is used for development and automated tests only. The target network is configurable.

### 5.2 Smart Contracts

Four small contracts, each with a single responsibility:

| Contract | Standard | Responsibility | Key events |
|---|---|---|---|
| **Registry** | Custom | Maps username ↔ address ↔ encryption public key; unique usernames; key rotation | `UserRegistered`, `KeyUpdated` |
| **ChatToken** | ERC-20 | Test currency for in-chat payments; rate-limited faucet for test users | `Transfer` |
| **SwapDesk** | Escrow | Peer-to-peer swaps offered in chats: holds the maker's asset and settles both sides atomically; no owner, no fee | `OrderCreated`, `OrderFilled`, `OrderCancelled` |
| **TestToken** | ERC-20 | Extra assets: tokenized fiat (USD, TRY) and BTC — plain tokens with owner-only minting, for deposits, withdrawals, transfers and trading | `Transfer` |
| **ClassBadge** | ERC-721 | Badges with types (e.g. Student, Instructor) for gated groups; types created and badges minted by admin | `Transfer`, `BadgeTypeCreated` |
| **Anchor** | Custom | Stores Merkle roots of message batches with batch ranges and timestamps; append-only | `RootAnchored` |

**Design rules**
- Built on OpenZeppelin; no custom token logic.
- Admin-only functions (mint, anchor) protected with `Ownable` / role-based access.
- Minimal storage: only data that must be trustless goes on-chain.
- Anchored roots are append-only: a batch can never be overwritten.
- All contracts verified on the explorer after deployment.
- Events are emitted for every state change so the indexer never needs to scan storage.

### 5.3 Wallet Strategy
- **Embedded in-app wallet:** the app generates a keypair and stores it in secure storage. No MetaMask or external wallet is required, which is critical for getting classmates onboarded in a live demo.
- **Import option:** seeded test wallets can be imported from a private key.
- **Gas:** seeded test users are pre-funded by the seed script. Wallets created live during the demo receive a one-time amount of test ETH from the backend gas drip (§4.2), enough for registration and a few transfers. Gasless transactions (account abstraction) are future work.

### 5.4 Two Separate Key Pairs per User
| Key | Algorithm | Use |
|---|---|---|
| Wallet key | secp256k1 | Signing transactions, SIWE login and chat messages |
| Encryption key | X25519 | End-to-end message encryption |

The encryption public key is registered on-chain **by a transaction sent from the wallet**, which cryptographically binds it to the wallet identity. Keeping the keys separate allows key rotation without changing identity, and avoids reusing a signing key for encryption.

---

## 6. Key Flows

### 6.1 Onboarding & Registration
```mermaid
sequenceDiagram
    participant U as App
    participant A as API
    participant C as Registry (chain)
    participant I as Indexer
    U->>U: Generate wallet + X25519 keypair, store securely
    U->>A: Sign in with Ethereum (§6.2) → JWT
    U->>A: Request test ETH for the signed-in wallet (once per address)
    A-->>U: drip tx hash
    U->>C: register(username, encPubKey) [signed tx]
    C-->>U: tx hash → "pending"
    C-->>I: UserRegistered event
    I->>I: Save user to PostgreSQL index
    U->>U: Show "Registered ✅" + explorer link
```

### 6.2 Sign-In with Ethereum (SIWE)
```mermaid
sequenceDiagram
    participant U as App
    participant A as API
    U->>A: Request nonce (address)
    A->>A: Store nonce in memory (TTL 5 min)
    A-->>U: nonce
    U->>U: Sign EIP-4361 message (API domain, address, nonce, expiry)
    U->>A: message + signature
    A->>A: Recover address from signature
    A->>A: Validate & delete nonce (single use)
    A-->>U: JWT
```

### 6.3 Sending a Signed, Encrypted Message
Each message is linked to the **sender's previous message in the same conversation** (a per-sender hash chain). Chaining per sender rather than per conversation avoids sequence conflicts when two participants send at the same moment.

1. The app resolves the recipient's encryption public key **directly from the Registry contract via RPC** (cached locally, re-checked on `KeyUpdated`).
2. The app encrypts the plaintext locally (X25519 shared secret + XSalsa20-Poly1305, random nonce). For group messages, the plaintext is encrypted once with a random message key, and that key is wrapped for each member (§6.5).
3. The app builds the message header and computes the message hash:
   ```
   messageHash = keccak256(abi.encode(
       conversationId, sender, seq, prevHash, keccak256(ciphertext), clientTimestamp))
   ```
   where `seq` is the sender's message counter in this conversation and `prevHash` is the `messageHash` of the sender's previous message (zero for the first).
4. The app signs `messageHash` with the wallet key (EIP-191).
5. The ciphertext, header and signature are sent through SignalR.
6. The server checks the signature, that `seq` is exactly the previous value plus one, and that `prevHash` matches. It then stores the message, marks it "un-anchored", and relays it to the recipient (or queues it if offline).
7. The recipient verifies the signature and chain continuity, then decrypts locally. A gap in `seq` or a broken `prevHash` is shown as a warning ("a message from this sender is missing").

### 6.4 In-Chat Payment
1. In a 1:1 chat the user taps the payment button and chooses an **asset** — ETH or any supported token (BTC, CHAT, USD, TRY; §4.5) — and an amount.
2. The app signs and sends the transfer **directly to the RPC**: an ERC-20 `transfer`, or a plain ETH transaction.
3. The app posts a "payment" message into the chat. Its encrypted, signed content names the asset, the amount and the transaction hash; the hash is also given to the server in the clear → status *pending*.
4. The server reads that transaction from the chain and works out what it really paid the recipient from the sender: `Transfer` events of the supported tokens, or the ETH the transaction itself carried. Events from unknown contracts are ignored.
5. Status becomes *confirmed* — with the asset and amount **the chain shows** — and is pushed to both users via SignalR. Both apps run the same check themselves against the RPC and do not rely on the server's verdict.

> The server never trusts the client's claim about a payment; it trusts only the on-chain transaction. A message that claims "500 BTC" for a transaction that sent 1 USD is shown as 1 USD with a warning, and a transaction that pays someone else is shown as a failed payment.

### 6.5 Group Chat
**Creating and joining.** A user creates a group with a name; the API assigns a random 32-byte conversation id and a random invite code (22 base62 characters, about 131 bits). The creator shares the invite link `chainchat://join/<code>`. Opening the link shows a preview (name, member count, creator) and a Join button; joining adds the wallet to the member list (maximum 20 members). Anyone holding the link can join, so the link is the access secret. Members can leave, and rejoin with the link.

**Encryption (hybrid).** For every group message the sender:
1. generates a fresh random 32-byte message key and encrypts the text once with it (XSalsa20-Poly1305 secretbox);
2. wraps the message key for each current member (including themselves) with X25519 + XSalsa20-Poly1305, using the member's encryption key **read from the Registry contract**, not from the server;
3. sends the envelope `{"v":1,"n":nonce,"c":ciphertext,"k":{member address: wrapped key}}` as the message ciphertext.

The envelope bytes are what goes into the message hash, so signatures, the per-sender hash chain and anchoring work exactly as for 1:1 messages. There is no long-lived group key to distribute or rotate: a member who joins later cannot read earlier messages, and a member who leaves is simply no longer included in new envelopes. Each wrapper costs 72 bytes, about 1.4 KB for a full group.

**Live metadata.** Typing indicators, online status and emoji reactions travel over the SignalR hub. They are not encrypted, not signed and not anchored: they are convenience metadata that the server can see, and could forge. Message content and authorship never depend on them.

**NFT gating (optional).** The ClassBadge contract (ERC-721) defines *badge types* — for example "Student", "Assistant", "Instructor"; the admin can add more. Every badge is an NFT of one type. When creating a group, the creator chooses the badge types it requires (up to 5). The group stores the contract address and the list of type ids, and a wallet must hold **all** of them to join and to stay a member.
1. **Joining.** The API reads the wallet's badges from the chain (`balanceOfType`) when the group is created (the creator must hold the badges too) and on every join. If one is missing, the request is refused (`BadgeRequired`); the invite preview shows which. Ownership is never cached in the database.
2. **Clients do not trust the member list.** Before wrapping a message key, **every member's app calls `holdsAll(member, requiredTypes)` via RPC for each member** and skips those who fail. A server that adds an unauthorized wallet to the member list therefore gains nothing: no app encrypts to it.
3. **Revocation.** Badges are transferable on purpose. The indexer follows the badge contract's `Transfer` events; the sender is removed from every group whose required badges they no longer all hold, and the remaining members are notified. Independently of the server, the other apps stop encrypting to that wallet as soon as their own check fails.
4. **Badge types and minting.** Only the contract owner can create a badge type (`createBadgeType`) or mint (`mint(to, typeId)`). The admin does both from the dashboard (§4.4); each is a transaction recorded in the audit log. Types cannot be renamed or deleted.

The gate decides who can read *new* messages. As in any group, messages sent while a wallet was a member stay readable to it.

### 6.6 Integrity Anchoring & Verification
```mermaid
sequenceDiagram
    participant J as Anchoring Job
    participant DB as PostgreSQL
    participant C as Anchor (chain)
    participant U as App
    J->>DB: Fetch un-anchored message hashes
    J->>J: Build Merkle tree → root
    J->>C: anchorRoot(root, batchRange)
    C-->>J: RootAnchored event
    J->>DB: Store batch id + per-message proofs
    U->>U: User taps message "Verify"
    U->>U: Verify sender signature over messageHash
    U->>C: Read root for batch (directly from chain)
    U->>U: Recompute leaf, verify Merkle proof
    U->>U: Show ✅ match or ❌ tampered
```

**What each mechanism guarantees**

| Mechanism | Detects |
|---|---|
| Poly1305 authentication tag | Modified ciphertext (decryption fails) |
| Sender's wallet signature | Forged or altered messages, including before anchoring |
| Per-sender hash chain (`seq`, `prevHash`) | Deleted, reordered or injected messages |
| On-chain Merkle root | Rewriting history after anchoring, even with a later-compromised sender key; proves a message existed by the anchoring block's time |

The app verifies against the root it reads **from the chain itself**, not from the server, so a compromised server cannot fake a ✅. Because messages are signed by their senders, the anchoring operator cannot anchor a forged version of a message.

### 6.7 Merkle Tree Specification
Both the backend (C#) and mobile (TypeScript) implementations follow this specification and are tested against shared test vectors. It is compatible with OpenZeppelin's `MerkleProof.verify`.

- **Hash function:** keccak256.
- **Leaf:** `leaf = keccak256(bytes.concat(keccak256(abi.encode(messageHash))))`. Double hashing separates leaves from internal nodes, which prevents second-preimage attacks where an internal node is presented as a leaf.
- **Leaf order:** messages ordered by server receive time, then message id.
- **Internal node:** `keccak256(a < b ? a ‖ b : b ‖ a)` (sorted pair). Proofs therefore need no left/right flags.
- **Odd number of nodes:** the last node at a level is promoted unchanged to the next level and contributes no proof element at that level.
- **Empty batch:** never anchored.

### 6.8 Voice Messages and Images
A recording or a picture is too large to travel inside a message, so it is stored as a separate encrypted file and the message carries what is needed to fetch, check and open it. This works in 1:1 chats and in groups. The steps below describe a voice message; a photo or GIF follows exactly the same steps.

1. The app records up to 60 seconds of speech-quality audio (AAC, mono).
2. The app generates a fresh random 32-byte **file key** and encrypts the audio with it (XSalsa20-Poly1305). The result — nonce ‖ ciphertext — is the *encrypted file*.
3. The app uploads the encrypted file. The server stores it under a random 128-bit id and returns the id. It never sees the key.
4. The app sends an ordinary chat message whose content is `{"$chainchat":"voice", id, key, hash, durationMs, size}`, where `hash` is the keccak256 **fingerprint of the encrypted file**. This message is end-to-end encrypted, signed, hash-chained and later anchored like any text message (§6.3, §6.6); in a group the usual per-member key wrapping applies (§6.5).
5. The recipient's app downloads the encrypted file when the user taps play, recomputes its fingerprint and compares it with the one in the signed message, and only then decrypts and plays it.

What this gives:
- **Confidential:** the server holds only ciphertext; the file key exists only inside the encrypted message.
- **Tamper-evident:** if the stored file is changed or swapped, its fingerprint no longer matches the signed message and the app refuses to play it. Because the fingerprint is part of the message that is anchored on-chain, the audio is covered by the same proof as text.
- **Access:** any signed-in wallet that knows an attachment's id can download the ciphertext; the id is unguessable and the bytes are useless without the key.

**Images.** The message content is `{"$chainchat":"image", id, key, hash, mime, width, height, size}`. Photos are scaled down (longer side at most 1600 px) and re-encoded as JPEG on the phone before encryption, which also removes their metadata such as location; GIFs are sent unchanged so they stay animated. A picture is downloaded, checked and decrypted when its bubble appears, and one whose fingerprint does not match is not shown. An encrypted file may be up to 8 MB.

**Reactions.** A reaction may be any single emoji. The server checks that it is exactly one emoji and nothing else, because reactions are stored in the clear (§8.3) and must not become a channel for unencrypted text.

### 6.9 Swap Offers in a Chat
Members of a chat can trade one asset for another directly with each other. A swap is settled by the `SwapDesk` contract, so neither side has to trust the other, or the server.

1. In a group or a 1:1 chat, a user creates an offer: *I give 1,000 USD, I want 0.01 BTC, valid for one hour.*
2. The app calls `SwapDesk.createOrder`. The contract **takes the offered asset and holds it** (for a token after an `approve`; ETH is sent with the call) and returns an order id.
3. The app posts a "swap offer" message with that id into the chat — encrypted and signed like any message.
4. Every app that shows the message reads the order **from the contract**: the terms, whether it is still open, who accepted it. The message itself is only a pointer; if it describes other terms than the contract holds, the contract's terms are what is shown. An offer is also flagged if the order does not belong to the person who posted it.
5. Any other member taps *Accept*. Their app calls `fillOrder`: in **one transaction** the contract pays the maker the requested asset from the taker and releases the held asset to the taker. If either transfer fails, the whole transaction reverts and nothing moves.
6. Only the first acceptance succeeds; later ones revert because the order is no longer open. The maker can cancel an open or expired order at any time and gets the held asset back.

The indexer mirrors the contract's events for the dashboard and notifies the maker when an offer is accepted. An order is public on-chain, so a wallet outside the chat could accept it as well — the chat is where offers are announced, not a restriction on who may take them.

---

### 6.10 Replies, Deleting and Searching Messages

**Reply.** A reply is an ordinary encrypted, signed message whose content is a small payload: `{"$chainchat":"reply","v":1,"to":{"hash":"0x…","sender":"0x…"},"text":"…"}`. The answered message is named by its **message hash** — the value its sender signed and that is anchored on-chain — so the reference cannot be pointed at another message afterwards, and the server cannot see which message is answered. The payload carries no copy of the original text: the app finds the original among the loaded messages and draws it as a quote. If the original was deleted, the quote says so.

**Delete for everyone.** Only the sender can delete a message (`ChatHub.DeleteMessage`). The server erases the ciphertext and the reactions, sets `deleted_at`, and keeps the signed header together with `keccak256(ciphertext)`. Because the message hash is `keccak256(abi.encode(…, keccak256(ciphertext), …))` (§6.3), that fingerprint is all the hash ever covered. A deleted message therefore still verifies: apps recompute the hash from the fingerprint, check the signature, the sender's hash chain has no gap, and the Merkle proof against the anchored root still holds. Everyone can see *that* a message existed and was removed — not what it said. This is deliberate: content can be erased, history cannot be silently rewritten. Payment messages cannot be deleted (they are the record of an on-chain transfer), and the app does not offer deletion for swap offers. Encrypted attachment files of a deleted voice or image message are not removed from the server yet; without the key in the erased message they cannot be decrypted.

**Search.** The server stores only ciphertext and cannot search it, so searching happens on the phone over messages it has already decrypted. Inside a chat, a search bar filters the conversation by text and by kind (text, photos, voice, payments, swaps); tapping a result shows it in its place. The Search tab searches across all chats: the app loads the latest 100 messages of every conversation, decrypts them with the senders' keys read from the Registry contract, and filters them the same way. Opening a result jumps to that message in its chat, where it is verified as usual.

### 6.11 Order Book and Partial Fills

SwapDesk version 2 lets an offer be bought in parts, so the open offers of a pair form a small order book.

**Contract.** `fillOrder(id, sellAmount)` buys any part of an open order; `quote(id, sellAmount)` returns its price. A partial fill pays the maker's price rounded up; the fill that empties the order pays exactly what is still owed, so a fully filled order always pays the maker the asked total. A partial fill that would leave nothing owed for the rest is refused (`RemainderTooSmall`). `cancelOrder` returns whatever is left. Every fill emits `OrderFilled(id, maker, taker, sellAmount, buyAmount, sellRemaining)` — one event per trade. `fillOrders(ids, sellAmounts, maxPay)` (version 3) fills several orders of one pair in a single transaction: every leg succeeds or the whole call reverts, the total paid may not exceed `maxPay` (`PriceAboveLimit`), mixed pairs are refused (`MixedPairs`), and any ETH sent beyond the total is refunded. `VERSION` is 3; the deploy script replaces an older desk (its orders stay on the chain).

**Server.** The swap indexer keeps each order's remaining amounts and stores every fill as a trade (`swap_fills`). `GET /api/v1/market/pairs`, `/market/book?base=&quote=` and `/market/trades?base=&quote=` serve the pairs, the open orders (asks sell the base, bids buy it) and recent trades; prices are quote per base, in the first of TRY, USD, CHAT, ETH, BTC that is in the pair — fiat first, so the pairs read BTC/USD, ETH/TRY, USD/TRY. `GET /api/v1/market/quote?base=&quote=&side=buy|sell&amount=` is the matching engine: it walks the opposite side of the book best price first (asks for a buy, bids for a sell), skips the caller's own and expired orders, prices each leg exactly as the contract does, and returns the legs, the total to pay, the amount received and the average price. `GET /api/v1/market/history[?base=&quote=]` is the caller's own trade history: every fill where they took an order (taker) or their order was taken (maker), seen from their side — bought or sold, price, amounts, counterparty and transaction. When an order is filled the indexer sends its maker an `OrderFilled` notification in market terms ("Sell order filled · ETH/USD — @bob bought 2 ETH @ 3,600.00 USD. You received 7,200 USD."; a partial fill also says what is still on the book). A `MarketChanged` SignalR event tells apps to refetch. The view decides nothing: apps read an order's terms from the contract before filling it.

**App.** The Market tab opens on a **markets overview**: 24 h volume in the user's currency, the number of markets and trades, highlight cards for the top gainer, top loser and most active pair, and a table of every pair the deployed assets form — filterable by quote currency and sortable by volume, last price or 24 h change — with each pair's volume, a 24 h sparkline, the last price (and its value in the user's currency) and a colored 24 h change. Tapping a pair opens its **detail page** (`/market/ETH-USD`), laid out like an exchange terminal: a pair switcher and a ticker with the last price, its value in the user's currency, its 24 h change, high, low, trade count, base and quote volume, the spread and a live indicator; a price chart (1H / 24H / 7D / All) with a price axis, the last price tagged and a marker per fill (green buys, red sales); and a panel with the order book (asks above bids around the spread, with running totals, depth bars, a buy/sell pressure bar and bids-only or asks-only views; tapping a price opens a limit order at it), the latest trades, the user's own open orders with how much of each is filled, and **History** — the user's fills in this pair with what they bought and sold at what average price, or across all pairs. Buy and Sell stay pinned at the bottom and open the **order terminal**, a full-screen ticket: Buy/Sell and Market/Limit tabs, the form (price, amount with 25 / 50 / 75 % / Max, a total linked to amount × price, and how long a limit order is good for — 1 hour, 24 hours, 7 days or 30 days) beside a live mini order book whose levels set the limit price when tapped, an order summary, then a **review** step listing everything that will be signed before **Confirm**, and a result screen. The user does not pick orders: they tap **Buy** or **Sell**, enter an amount of the base (or 25 %, 50 %, Max when selling), and see what they will pay, what they will receive, the average price and the orders they were matched with. Confirming sends one `fillOrders` call with `maxPay` set to the quoted total, so a book that moved in the meantime can only make the trade fail, never cost more. When nothing (or not enough) matches, the user can switch the same sheet to a **limit order**: an amount and a price per unit become an ordinary open order (`createOrder`, valid for the chosen time, 7 days by default) that waits on the book for a taker; a limit price that crosses the book makes it a **marketable limit order** — the matching engine is asked only for orders at that price or better (`GET /market/quote?…&limit=`), the phone fills those first with `fillOrders` (`maxPay` = the quoted total) and places only the remainder as an open order at the limit price, so the order never trades worse than its limit and the ticket shows what fills now and what rests on the book. Their own orders, marked • in the book, can be tapped to cancel, and "New offer" creates an order for the book without posting it in a chat.

**Candles and the simulated market.** `GET /api/v1/market/candles?base=&quote=&interval=1m|5m|15m|30m|1h|4h|1d&limit=` returns OHLC bars with base and quote volume and the trade count, aggregated in SQL over the `(sell_asset, buy_asset, filled_at)` index; a bucket without trades repeats the previous close. `/market/pairs` likewise aggregates in the database instead of loading every fill: per pair the last price, 24 h change, high, low, trade count, base and quote volume, and a sparkline of half-hour closes. The app's chart shows candles or a line through the closes (1H, 6H, 24H, 7D) with volume bars and a readout of the candle under the finger, and the ticker's 24 h figures come from the half-hour candles. Because an active market sends several `MarketChanged` events a second, the app refreshes market data at most every 1.5 s. Locally, the `market-bots` service (`market-bots/`, LOCAL DEMO ONLY) runs ten simulated traders — four market makers, five takers and an arbitrageur — around a simulated fair price, so the market moves with real SwapDesk transactions; the arbitrageur fills users' limit orders once the market reaches them.

### 6.12 Fiat Pairs and Portfolio Value

USD and TRY are tokens (§4.5), so fiat trades on the same order book as everything else: BTC/USD, ETH/USD, CHAT/USD, BTC/TRY, ETH/TRY, CHAT/TRY and USD/TRY. A wallet's value is therefore not a guess — it is its balances priced at what the market last paid.

**Valuation** (`FiatValuation`, served by `GET /api/v1/market/prices`). Every asset gets a price in USD and in TRY:
1. USD is worth 1 USD; the lira rate is the last **USD/TRY** trade.
2. An asset with a fiat market takes its last trade there — the dollar market first (ETH/USD), otherwise the lira market converted with USD/TRY (BTC/TRY ÷ USD/TRY).
3. An asset that only traded against another priced asset is valued through it (CHAT/ETH × ETH/USD) — a *cross* price.
4. Only an asset that has never traded falls back to a fixed reference price, and the app marks it as an estimate (~).

The answer names its source (`Market`, `Cross`, `Reference`) and the pair, so the app can say where each number came from.

**App.** The portfolio card has a **USD / TRY** switch (remembered on the phone). Each asset shows its unit price and the pair it came from; the total, the profile's value tile and the share of each asset use the same prices; the footnote states the USD/TRY rate and whether it is a market rate.

**Deposits and withdrawals.** Nothing new is needed: the exchange portal (§4.5) can fund its wallets with USD or TRY and deposit them to a username, and the app's Withdraw sends them back — the same ERC-20 transfers as for any other asset. `scripts/demo/seed-market.mjs` funds the demo users and opens every fiat pair with a few trades and resting orders, so prices exist from the start.

### 6.13 Read Receipts and Unread Counts

**Model.** Every member of a conversation has two bookmarks, both message ids: *delivered up to* (the newest message that reached their app) and *read up to* (the newest one they saw with the chat open). Message ids grow across the whole conversation, so one number covers every earlier message — no row per message per reader. Bookmarks only move forward, never past the newest message, and reading implies delivery. Sending a message also marks everything before it as read. A member who joins a group starts with both bookmarks at the newest message (older messages were never encrypted for them).

**Server.** The `MarkDelivered(conversationId, upTo)` and `MarkRead(conversationId, upTo)` hub methods move the caller's bookmarks; the change goes to every member as `ReceiptChanged(conversationId, address, deliveredUpTo, readUpTo)`, the caller's other devices included. `GET /api/v1/conversations` adds `unreadCount` (messages from others after the caller's read bookmark, deleted ones excluded), the caller's `readUpTo`, and `othersDeliveredUpTo` / `othersReadUpTo` — the lowest bookmarks among the other members. `GET /api/v1/conversations/{id}/receipts` lists every member's bookmarks. The server learns nothing new: it already knows which messages exist and when they were fetched, and never sees their contents.

**App.** The app reports *delivered* when a message arrives live and when the chat list shows unread messages, and *read* while a chat is on screen with the app in the foreground. Its own messages show ✓ (stored), ✓✓ (delivered to every other member) and blue ✓✓ (read by every other member — in a group, by all of them). The chat list shows the unread count per chat with the name in bold, the Chats tab shows the total, and an opened chat draws a "New messages" divider before the first unread message.

## 7. Data Design

### 7.1 Storage Responsibilities

| Store | Holds |
|---|---|
| **Blockchain** | Usernames, encryption public keys, token balances, badge ownership, Merkle roots |
| **PostgreSQL** | Index of chain data; encrypted messages with headers and signatures; conversations; payment records; anchor batches and proofs; indexer progress |
| **API memory** | SIWE nonces (TTL), presence/online status, cached public keys and balances, rate-limit counters |
| **Device** | Private keys (secure storage), decrypted message cache, last `seq`/`prevHash` per conversation |

### 7.2 Core Entities (conceptual)
- **User:** address, username, encryption public key, registration tx.
- **Conversation:** 1:1 or group; participants.
- **Message:** ciphertext (or per-member ciphertexts for groups), sender, seq, prevHash, messageHash, sender signature, client and server timestamps, type (text or payment), delivery state, anchor batch reference, Merkle proof.
- **Payment:** tx hash, from, to, amount, status, block number.
- **Group:** required NFT contract, members.
- **AnchorBatch:** root, message range, tx hash, block number.
- **ChainSyncState:** last processed block per contract (for indexer resume).
- **GasDrip:** address, tx hash, timestamp (one per address).
- **SwapOrder (§6.9):** a copy of the SwapDesk contract's orders (maker, taker, assets, amounts, status, transactions) for the dashboard.
- **Attachment (§6.8):** id, uploader, size and the encrypted bytes of a voice message or an image.
- **Assets (§4.5):** AssetTransfer (a history of deposits, withdrawals and transfers — not a ledger), ExchangeWallet (the simulated exchange's wallets and their keys).
- **Admin dashboard (§4.4):** AdminAccount (admins added by root admins), BannedUser, AdminFunding (asset, amount, tx hash, admin), AdminAuditEntry (append-only), SystemSetting (runtime settings).

---

## 8. Security Design

### 8.1 Principles
- **Keys never leave the device.** No private key is sent to or logged by the server.
- **Content-blind server.** The server stores ciphertext only.
- **Chain is the authority.** Identity, payment and membership decisions are checked against on-chain state, and clients read that state directly.
- **Senders sign their messages.** The server relays messages but cannot create or change them.
- **Least privilege on contracts.** Only the admin role can mint badges or anchor roots.

### 8.2 Threat Model

| Threat | Mitigation |
|---|---|
| Server reads messages | E2E encryption; server holds ciphertext only |
| Server swaps a user's public key (MITM) | Clients resolve keys from the on-chain Registry via RPC, not from the server |
| Server forges or alters a message before anchoring | Sender's wallet signature over `messageHash` |
| Server deletes, reorders or injects messages | Per-sender hash chain (`seq`, `prevHash`) |
| Server rewrites history after anchoring | Merkle roots on-chain; client verifies against the chain directly |
| Fake payment claims | Payment status derived only from on-chain receipts |
| Fake group membership | Server checks `balanceOf`, and every client re-checks it via RPC before encrypting to a member |
| Login replay | Single-use nonces with short TTL, expiry in the SIWE message |
| Stolen JWT | Short expiry, WSS/HTTPS only |
| Spam / abuse | Per-address rate limiting; gas drip limited to one per address |
| Smart contract bugs | OpenZeppelin base, Foundry tests, Slither scan, minimal custom logic |
| Merkle second-preimage attack | Double-hashed leaves (§6.7) |
| Lost device | Out of MVP scope (documented limitation; key backup is future work) |

### 8.3 Known MVP Limitations
- No forward secrecy (no double ratchet as in Signal); one static key pair per user.
- Metadata (who talks to whom, when) is visible to the server.
- Admin key is a single point of control for minting and anchoring. It cannot forge messages, but it can delay or skip anchoring.
- Dashboard admins can mint CHAT without limit over time (only each single action is capped), ban users and pause messaging; all of it is recorded in the audit log, but nothing on-chain restricts it.
- The server can withhold the most recent messages of a sender; this is only detected once a later message from the same sender arrives.
- Per-member key wrapping limits groups to about 20 members.
- A group invite link is a bearer secret: anyone who obtains it can join and read new messages (existing members see the join).
- Typing, presence and reactions are unauthenticated metadata visible to the server.
- Voice messages and images: the server sees that a message has an attachment and how large it is, though not its content or whether it is audio or a picture. Encrypted files are kept indefinitely; there is no deletion or expiry.

These are documented deliberately and discussed in the presentation as future improvements.

---

## 9. Real-Time Design
- A single SignalR hub with authenticated connections (JWT).
- Messages and live events (typing, presence, reactions, membership changes) are delivered per wallet address to the conversation's current members; membership is checked on every send.
- Presence is tracked in memory from hub connections (online while at least one connection is open) and is only shared with users who have a conversation in common.
- Single API instance for the MVP; no backplane required.
- Offline delivery: undelivered messages are stored and flushed on reconnect.
- Chain-driven events (payment confirmed, membership revoked) are pushed to clients through the same hub.
- Sending is rate-limited per wallet on the hub (30 messages per 10 seconds by default); the HTTP rate limits are per client IP.
- **In-app notifications.** While the app is open it shows a banner, and keeps an inbox for the session, for: a new 1:1 or group message, a CHAT payment in a chat, ETH or CHAT sent by an admin, a badge received, removal from a group, the account being blocked or unblocked, and admin announcements.
  - *Message notifications are built on the phone.* The app receives the encrypted message over the hub as usual, decrypts it with the sender's on-chain key and writes the banner itself; the server never learns what the banner says.
  - *Other notifications come from the server* as a `Notification` hub event (kind, title, text). They are hints: the facts behind them (balances, badges, membership) are read from the chain or the API afterwards.
  - Notifications are neither stored nor queued, and reach only connected apps. Notifying a closed app would need a push service (APNs / FCM); with end-to-end encryption such a push could only say *that* a message arrived, not what it says.

---

## 10. Blockchain Integration Reliability
- **Confirmations:** an event is treated as final after a small confirmation depth (configurable).
- **Reorg safety:** the indexer re-checks recent blocks before finalizing state.
- **Resumability:** the indexer stores the last processed block and resumes after a restart.
- **Idempotency:** each event is identified by tx hash + log index; anchoring never re-anchors a batch.
- **RPC resilience:** retries with exponential backoff and a fallback RPC endpoint.
- **Non-blocking UX:** chat never waits on the chain; on-chain actions show *pending → confirmed / failed* states.

---

## 11. Non-Functional Requirements Summary

| Category | Target |
|---|---|
| Message latency | < 500 ms (p95), both users online |
| Payment confirmation | < 10 s on Base Sepolia |
| Onboarding time | < 30 s, no external wallet |
| Capacity | 50 concurrent users (class demo), single API instance |
| Contract test coverage | ≥ 80% |
| Security scan | No high-severity Slither findings |
| Verifiability | Every on-chain action traceable to a public tx hash; all contracts source-verified |
| Portability | Android and iOS via Expo Go; target chain configurable |
| Setup | One command (Docker Compose) + seed script |

---

## 12. Testing Strategy

| Level | Tooling | Focus |
|---|---|---|
| Smart contracts | Foundry (unit, fuzz) | Access control, uniqueness, append-only anchoring, events, edge cases |
| Static analysis | Slither | Common vulnerabilities |
| Backend | xUnit + Testcontainers (PostgreSQL) + Anvil | SIWE verification, message signature and hash-chain validation, indexer, anchoring, Merkle proofs |
| Mobile | Jest | Crypto helpers, signature and chain verification, proof verification, state logic |
| End-to-end | Seed script on testnet | Full flows with synthetic users |

Merkle tree and `messageHash` implementations on the backend (C#) and mobile (TypeScript) are tested against **shared test vectors** to guarantee they produce identical hashes, roots and proofs. The vectors include odd-sized batches and single-leaf batches, and are also checked against OpenZeppelin's `MerkleProof.verify` in a Foundry test.

---

## 13. Environments & Deployment

| Environment | Runs on | Chain | Purpose |
|---|---|---|---|
| **Local** | Developer laptop, Docker Compose | Anvil | Development, automated tests |
| **Local (demo mode)** | Developer laptop, Docker Compose | Base Sepolia | Live class presentation: same local stack, pointed at the public testnet so every action is verifiable on the explorer |
| **Dev** | AWS, provisioned with Terraform | Base Sepolia | Cloud environment, provided as infrastructure-as-code; not required for the demo |

**Local environment (`infra/local/`)**
- Everything server-side runs in Docker Compose: PostgreSQL, Anvil, the API (built from `backend/Dockerfile`), and one-off jobs for contract deployment (`contracts/Dockerfile`) and seeding (`scripts/Dockerfile`).
- The chain is selected by configuration: Anvil by default, Base Sepolia in demo mode.
- The Expo dev server runs directly on the laptop (`npx expo start`), because it must show a QR code and serve phones on the local network. Phones run the app in **Expo Go** and reach the API at the laptop's LAN address. A development build is used only if a required native module is not available in Expo Go.

**Dev environment (`infra/terraform/envs/dev/`)**
- Minimal-cost AWS setup: VPC with public subnets only (no NAT gateway), ECS on a single EC2 instance, RDS PostgreSQL (`db.t4g.micro`, single-AZ), ALB with ACM certificate, Route 53, S3 (deployment artifacts and Terraform state) and ECR (images built from the same Dockerfiles).
- Created with `terraform apply` and fully removed with `terraform destroy`. It is not deployed for the class demo.

**Contracts:** deployed with Foundry scripts and verified on the explorer; addresses and ABIs are exported to `shared/deployments/` and consumed by both the app and the backend.

### 13.1 Test Data Strategy
All demo data is synthetic but **real on-chain**:
1. Fund one deployer wallet from a public faucet.
2. The seed script generates N test wallets and distributes test ETH and ChatToken.
3. The seed script registers usernames, mints class badges, and creates sample payments, all as real testnet transactions.
4. Sample conversations are created through the API with real encryption and real message signatures.
5. The gas drip wallet is funded separately with a fixed budget for live onboarding.

---

## 14. Demonstration & Provability Plan
1. **Verified contracts:** show source code on the explorer.
2. **Live onboarding:** the full stack runs on the presenter's laptop in demo mode; classmates on the same network scan the Expo QR code, receive test ETH from the drip, register, and the registration appears on the explorer.
3. **Live payment:** a token transfer in chat, confirmed on the explorer within seconds.
4. **Access control:** a user without the badge is denied; the badge is minted live; access is granted.
5. **Content-blind server:** show the database contains only ciphertext.
6. **Tamper detection**, three cases:
   - Edit a stored message's ciphertext → signature check fails ❌ (and decryption would fail).
   - Delete a message from the database → the recipient's app shows "a message from this sender is missing" (hash chain gap).
   - Simulate a sender key compromised *after* anchoring: edit an old message and re-sign it (and the rest of that sender's chain) with the stolen key → signatures and chain pass, but the Merkle proof no longer matches the on-chain root ❌. Only the anchor can catch this case.
7. **Activity screen:** every transaction hash from the session, each linking to the explorer.

---

## 15. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Faucet limits | Fund one wallet early; distribute via script and gas drip |
| Gas drip abuse during demo | One drip per address, per-client rate limit, small fixed budget |
| RPC outage during demo | Fallback RPC; pre-recorded backup video |
| Crypto library issues in React Native / Expo Go | Add polyfills at project start; test on physical iOS and Android devices in week 1 |
| Merkle or hash mismatch between C# and TypeScript | Shared test vectors, checked against OpenZeppelin `MerkleProof` |
| Scope creep | Strict MVP list; extras moved to future work |
| Testnet congestion | Base Sepolia chosen for speed; Anvil fallback for offline demo |
| Classroom Wi-Fi blocks phone-to-laptop traffic (client isolation) | Test the room's network beforehand; fall back to a laptop/phone hotspot, or Expo tunnel mode plus a tunnel (e.g. Cloudflare Tunnel) for the API |
| Laptop is a single point of failure during the demo | Rehearse the full startup; keep the pre-recorded backup video |

---

## 16. Future Work
- Gasless transactions and smart-contract wallets (ERC-4337 account abstraction with paymaster).
- Forward secrecy (Signal double-ratchet protocol).
- Shared group keys with rotation (e.g. MLS) for groups larger than 20 members.
- Redis for distributed caching, rate limiting and a SignalR backplane when running multiple API instances.
- Decentralized message storage (IPFS) and multi-device sync.
- Multisig or DAO-controlled admin role instead of a single owner key; allowing any user to anchor roots.
- Push notifications and media messages.
- Username NFTs (ENS-style transferable names).

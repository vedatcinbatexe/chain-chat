# ChainChat Contracts

Foundry project with the four ChainChat contracts (SDD §5.2). Dependencies are managed with Soldeer (no git submodules).

| Contract | Standard | Purpose |
|---|---|---|
| [`Registry`](src/Registry.sol) | Custom | username ↔ address ↔ X25519 encryption key; unique lowercase usernames; key rotation |
| [`ChatToken`](src/ChatToken.sol) | ERC-20 (CHAT) | Test currency for in-chat payments; faucet: 100 CHAT per address per day |
| [`SwapDesk`](src/SwapDesk.sol) | Escrow | Peer-to-peer swaps offered in chats: the maker's asset is locked in the contract, and whoever accepts pays the maker and receives it in the same transaction. Supports ETH and any ERC-20; no owner, no fee |
| [`TestToken`](src/TestToken.sol) | ERC-20 | A plain token with owner-only minting, deployed three times: **USD** and **TRY** (tokenized fiat, like USDT or BiLira's TRYB) and **BTC** |
| [`ClassBadge`](src/ClassBadge.sol) | ERC-721 (CCB) | Badges with types ("Student", "Instructor", …) that gate group chats: a group lists the types a wallet must hold (`holdsAll`). Admin creates types and mints; transferable (transfer = revoke access) |
| [`Anchor`](src/Anchor.sol) | Custom | Append-only Merkle roots of message batches; `verifyMessage` checks a proof on-chain |

Admin functions (`ChatToken.mint`, `ClassBadge.createBadgeType`, `ClassBadge.mint`, `Anchor.anchorRoot`) are `onlyOwner`; the owner is the deployer.

The deploy script creates three badge types (Student, Assistant, Instructor). An existing deployment is kept: the script only deploys what is missing (the test tokens, the swap desk) or outdated (a ClassBadge without badge types), so users, balances and messages stay.

## Commands

```bash
forge soldeer install    # fetch dependencies (first time)
forge build
forge test               # unit, fuzz and shared Merkle vector tests
forge coverage --no-match-coverage "(test|script)"
slither .                # static analysis (config: slither.config.json)
```

Deploy to the local Anvil (also done automatically by `docker compose up` in `infra/local`):

```bash
DEPLOYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 ./deploy.sh
```

That key is Anvil's public development account #0 — **never use it on a real network**. The script writes `shared/deployments/anvil.json` and the ABIs, and skips deploying when the contracts in that file are already live (`FORCE_DEPLOY=true` to redeploy).

## Quality

- **Tests:** 37 (unit, fuzz with 1,000 runs, events, access control, shared Merkle vectors)
- **Coverage:** 100% lines, statements, branches and functions
- **Slither:** 0 findings; the only suppressed detectors are documented inline (`timestamp` false positives and the faucet's intended 1-day cooldown)

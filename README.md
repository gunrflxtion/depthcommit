# DepthCommit

A treasury that wants to move trades to a new Uniswap v4 pool needs a way to know that liquidity will still be there when the trades arrive. DepthCommit lets the treasury pay a liquidity provider (LP) to lock a position for a set period, then start routing trades under a volume cap.

## How it works

1. The treasury funds an auction and sets the pool, tick range, minimum liquidity, bond, and lock period.
2. LPs bid the fee they want for locking a position. The lowest bidder gets the first chance to deliver. If they miss the deadline, their bond is forfeited and the next eligible bidder can take over.
3. The winner deposits their Uniswap v4 position NFT in the vault. The vault checks the position's pool, range, and liquidity. The LP can reclaim the NFT when the lock ends.
4. The treasury opens the route with a small volume cap. Before each swap, the router checks the trader's permit, the lock, the current tick, and active liquidity. If the treasury pauses the route, the old permits stop working. A swap can use the configured fallback if its own checks pass.

The dashboard shows finalized bids, locked positions, route health, swaps, and notification deliveries. Treasury operators can prepare an unsigned policy transaction. Traders can simulate a quote and compare it with an executed swap.

## Agent modes

**ADVISE** keeps the transaction with the operator. The helper uses an OpenAI-compatible API key for four fixed tasks: guidance, data lookup, bid assessment, and auction review. The operator builds, signs, and submits transactions independently.

**AUTHORIZE** starts through MCP. An external agent reads state and prepares a transaction. The agent app asks the user to review it, then hands the approved transaction to the connected wallet for signing and submission. Run `npm run agent` to open the reference agent app at `http://127.0.0.1:8790`.

The LP bid screen checks the auction deadline, budget, bond, lock period, and the position's owner, pool, tick range, and liquidity. The Notifications screen lets an authorized operator change or disable the signed webhook and check recent deliveries.

## Repository structure

```text
depthcommit/
├── apps/
│   ├── dashboard/src/features/   # Migrations, auctions, swap results, and notifications
│   ├── api/src/routes/           # Policy plans, auction data, routing decisions, and webhook status
│   ├── workers/src/               # LP risk assessment, chain indexer, and notifications
│   ├── mcp/                       # AUTHORIZE tools and confirmation requests
│   └── agent/                     # Separate review app and wallet handoff
├── contracts/
│   ├── src/                       # Registry, auction, vault, guard, router, and v4 executor
│   ├── script/                    # Foundry deployment and demo scripts
│   └── test/                      # Unit, fork, and invariant tests
├── packages/
│   ├── protocol/                  # On-chain event decoding
│   ├── uniswap-v4/                # Pool state, position, and quote clients
│   ├── sdk/                       # RPC and transaction helpers
│   └── storage/                   # Indexer checkpoints and notification outbox
├── deployments/sepolia.json       # Published addresses and deployment transactions
├── script/                        # Demo, service launchers, and test commands
├── tests/e2e/                     # API, worker, routing, and notification tests
├── docs/                          # Architecture, integration, operations, and threat model
├── .env.example                   # Example configuration for local services
└── pnpm-workspace.yaml            # Workspace package layout
```

## Run DepthCommit locally

Install Node.js 22 or later and Foundry (`forge`, `anvil`, and `cast`). Start the local demo from the repository root:

```sh
npm run demo
```

Open the dashboard URL printed in the terminal. The demo starts a local Anvil chain, locks an LP position, and runs a swap under the canary cap. In the quote panel, click **Load latest swap** to fill in the details for a quote and receipt comparison.

Run `npm run demo -- --rollback` to see the primary route paused and a swap settle on the fallback pool. Run `npm run demo -- --check` to check the flows and exit. The demo needs network access to download the pinned Uniswap v4 artifacts.

Anvil supplies funded local accounts. The demo and Sepolia fork tests run without a wallet, faucet, API key, or `.env` file. For a real Sepolia transaction, use a test wallet you control and fund it with Sepolia ETH.

## Hosted demo

- [AUTHORIZE app](https://depthcommit.my.id/) uses the `operator` login.
- [MCP endpoint](https://depthcommit.my.id/mcp) uses Streamable HTTP and a bearer token. The skill resource URI is `depthcommit://skills/depthcommit`.
- [DepthCommit Telegram bot](https://t.me/DepthCommittest_bot) accepts `/start`. Support replies and alerts use the configured private chat.

The operator can share hosted access details with reviewers directly. Use `.env.example` for local configuration. Leave provider and bot credentials blank to run the local demo without those integrations.

To browse Sepolia data in the dashboard, run `npm run start:sepolia` and open `http://127.0.0.1:8787`. The deployment manifest supplies the public RPC and contract addresses. To try chat or alerts on your own instance, copy `.env.example` to `.env`, fill in the services you want, and run `node --env-file=.env script/sepolia-dashboard.js`. The AI helper needs an OpenAI-compatible endpoint, API key, and model. Telegram needs a bot token and chat ID. The webhook settings use an operator token and a signing secret. See the [integration guide](docs/integration-guide.md) for the API, worker, and environment settings.

For an interactive AUTHORIZE review, start `npm run agent` and open `http://127.0.0.1:8790`. Connect a Sepolia browser wallet or select **Terminal wallet (Foundry)** and enter its public address. Choose an action and click **Prepare review**. Read the proposed transaction, then confirm in the agent app and sign in your wallet. The hosted agent and MCP endpoint use operator credentials. For an independent MCP setup, run `npm run mcp` over stdio. The MCP client needs form elicitation to review a transaction. Fetch the DepthCommit skill with `resources/read` and URI `depthcommit://skills/depthcommit`.

## Public Sepolia demo

Auction #1 ran on a dedicated test pool. The winning position NFT #42788 went into the vault, the router settled one swap, and the treasury paused the route. A subsequent simulation with the original permit reverted. The test fixture keeps its NFT in the vault. NFT release is covered by the fork suite.

- [Open the auction](https://sepolia.etherscan.io/tx/0xcdb5954428792282fcddde2d13097bfe1cccaa75e5a674c962d544cb13405457)
- [Lock the position](https://sepolia.etherscan.io/tx/0xf76ff89bc7feba7bb8fcfa79a3c7b51e21f60f751c21455a384f96f734db4ee2)
- [Execute the swap](https://sepolia.etherscan.io/tx/0xbc8a51f864c626c5bba6fb011459039a0de3d0fae1dac5a1dde8278b7f2aeb39)
- [Pause the route](https://sepolia.etherscan.io/tx/0x31fa0fcb37feb2ac3ecb18aae95ea494842f66e4afb5fbf1975f391cb6b0983d)

Run `npm run start:sepolia -- --check-smoke --browser` to replay the audit log and check the transaction links in Chrome. The [smoke test record](deployments/sepolia-smoke.json) contains all 11 transactions.

## Test and verify

The full local suite needs Foundry, Node.js 22 or later, and Chrome. Set `DEPTHCOMMIT_CHROME` if your Chrome executable has a different name.

```sh
npm run test:all         # Contracts, worker, API, and dashboard
npm run test:sepolia     # Auction and swap lifecycle on a local fork of Sepolia
npm run verify:sepolia   # Public deployment receipts, contract wiring, and finality
npm run start:sepolia    # Local dashboard and indexer connected to Sepolia
```

The Sepolia fork tests run without a funded signer. Set `DEPTHCOMMIT_SEPOLIA_FORK_RPC` to use a different Sepolia endpoint. The dashboard and indexer use RPC directly.

- [Integration guide](docs/integration-guide.md)
- [Architecture](docs/architecture.md)
- [Threat model](docs/threat-model.md)
- [Operations runbook](docs/migration-runbook.md)
- [Integration feedback](FEEDBACK.md)

---
name: depthcommit
description: Work on DepthCommit's Uniswap v4 liquidity procurement and guarded routing. Use for DepthCommit support questions, contract changes, Anvil and Sepolia verification, and treasury or LP workflows.
---

Use the DepthCommit workspace. Locate `foundry.toml` and `deployments/sepolia.json` before running commands.

- Read `docs/integration-guide.md` for contract and service setup. Read `docs/migration-runbook.md` for canary, rollback, and notification recovery.
- Run the smallest relevant Foundry or Node suite for changes. Run `npm run test:all` for full local verification and `npm run test:sepolia` for the public Sepolia fork. Fork transactions execute in a local EVM.
- Use `npm run verify:sepolia` to check the public deployment against its manifest. Report mined receipts and finality separately. Use ADVISE for predefined guidance, data lookup, bid assessment, and auction review through the OpenAI-compatible API. The operator builds, signs, and submits. AUTHORIZE enters through MCP. The agent app must request human confirmation before the approved transaction reaches the connected wallet. The wallet handles signing and submission. Keep wallet keys and signing out of agent tools. Treat public smoke scripts as operator-only tools.
- Route policy versions advance on pause and configuration changes. Reissue permits for the current version before a ramp. Check that the alternate route has the same directed asset pair and its own valid permit. Check the active lock and live pool state before activating a commitment-backed route.
- The current executor uses a hookless ERC-20 v4 pool and an immutable direction. Quotes simulate that executor using the RPC. The worker indexes finalized events and the dashboard can compare quoted output with a swap receipt.


## Support chats

Help users understand the dashboard, the Sepolia demo, how bids and bonds work, what NFT locks represent, why routes pause, and how Telegram notifications are delivered. Answer in the user's language. Use the project's integration guide and current public state for factual answers, and distinguish finalized events from pending transactions.

The support chat is read-only in both the dashboard and Telegram. Explain the workflow without collecting credentials, preparing calldata, or claiming a transaction was sent. For transaction authorization, direct the user to the separate agent app, where the operator reviews the MCP plan before their wallet signs and submits. When a question is outside DepthCommit, redirect to the project topics.

# Integration guide

## Contracts

1. On a local or authorized test network, set `TREASURY_ADDRESS` and `POSITION_MANAGER_ADDRESS`. Simulate `forge script contracts/script/Deploy.s.sol:Deploy --rpc-url "$RPC_URL"`. Supply a deployment signer and broadcast only in the intended environment.
2. Deploy one `V4RouteExecutor` per directed pool route. Supply the matching PoolManager and StateView, deployed router, canonical sorted token addresses, fee and tick spacing, zero hook address, and direction. Register the executor's `routeId()`.
3. Open the auction with the executor's full `poolId()`. Bid prices, treasury budget and bond use native wei. Winning LPs approve the auction's vault as NFT spender, then call `activate(id, tokenId)`.
4. `configure` starts the route paused. Once the NFT is locked, bind it through `configureRouting` using the auction address and ID. The auction's tick upper bound is exclusive and must exceed the route's inclusive upper tick. Optionally provide an input volume cap and existing fallback route for the same directed token pair. The registry checks the pair when it binds the fallback, and the router checks it again before fallback execution. A zero cap is unlimited. Activate and issue permits using the latest policy version.
5. Traders approve the executor as input-token spender. Call `swap` with the route ID, permit version, exact input, minimum output and deadline. For `swapWithFallback`, obtain approvals and permits for both routes and supply both versions. A fallback has its own pool, permit and policy checks.
6. At lock expiry use `complete(id)` to create payment credits. Winners use `vault.release(tokenId)` for custody return. Losers use `reclaimBond(id)` before withdrawing their bond credit. Treasury and LPs withdraw credited funds to a recipient they provide.

## Services

| Variable | Value |
| --- | --- |
| `RPC_URL` | RPC with support for finalized blocks, logs and historical calls |
| `REGISTRY_ADDRESS`, `ROUTER_ADDRESS`, `AUCTION_ADDRESS`, `VAULT_ADDRESS` | Deployed contracts. The worker requires the registry and watches each supplied address. |
| `START_BLOCK` | Earliest deployed contract block, used for an empty checkpoint |
| `ROUTE_IDS` | Comma-separated route IDs for pool health monitoring |
| `STATE_PATH` | Shared worker/API file path. Default is `.depthcommit/state.json`. |
| `WEBHOOK_URL`, `WEBHOOK_SECRET` | Optional generic signed webhook |
| `WEBHOOK_ADMIN_TOKEN`, `WEBHOOK_ALLOWED_HOSTS` | Enable generic webhook management in the dashboard. Use a random admin token and a comma-separated list of trusted HTTPS hostnames. |
| `POSITION_MANAGER_ADDRESS`, `V4_STATE_VIEW_ADDRESS` | NFT and pool checks for LP bid assessment |
| `DISCORD_WEBHOOK_URL` | Optional Discord channel webhook |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional Telegram destination |
| `ADVISE_BASE_URL`, `ADVISE_API_KEY`, `ADVISE_MODEL` | OpenAI-compatible Chat Completions provider for the four ADVISE actions. |
| `HOST`, `PORT` | API listener. Defaults to `127.0.0.1` and `8787`. |

Run one worker with `npm run worker` and launch the API/dashboard with `npm start`. Use separate state files for separate deployments.

- `GET /api/state` returns the latest monitor results, audit events, cursor and pending notification count.
- `GET /api/quote` takes `route`, `trader`, `version`, `amountIn`, `minOut` and an optional `deadline` that defaults to two minutes after the simulated block timestamp. Simulation requires the same approvals, balance and permit as a swap.
- `GET /api/benchmark` takes `tx`, `route` and `quoted` and compares the supplied quote with matching router receipt events.
- `POST /api/advise` accepts the predefined `action` values `suggestion`, `lookup`, `bid`, and `auction`. Bid assessment reads `id`, `bidder`, `cost`, `marginBps`, `tokenId`, `maxBond`, and `maxLockSeconds`. It reports bond, lock, NFT and pool risks. Auction review accepts an `id`. The model selects from approved guidance. Results contain facts and advice.
- `GET /api/migrations` lists indexed route health. `GET /api/migrations/plan` reviews `route`, `executor`, `minTick`, `maxTick`, and `minLiquidity`.
- `GET /api/auctions` summarizes auctions from the retained event history, including bids, selections, defaults and locked positions.
- `GET /api/routing` takes the quote parameters and optional `fallbackRoute` and `fallbackVersion`. It returns `ALLOW`, `FALLBACK`, or `HOLD` with a reason from same-block simulations.
- `GET /api/webhooks` shows channel status and recent attempts. To change the signed webhook, enter the admin token in the Notifications screen or send `PUT /api/webhooks` with that token as a bearer credential. Settings persist beside the worker checkpoint. The worker reloads them without a restart. A newly connected Telegram chat receives the most recent finalized alert once, then receives new alerts as they finalize.

Use the StateView, PositionManager, and Quoter clients in `packages/uniswap-v4/index.js` for pool reads, NFT checks, and pool quotes. [Uniswap v4 periphery interfaces](https://github.com/Uniswap/v4-periphery/tree/main/src/interfaces)

Use decimal strings for integer API values. Native and token amounts use their respective base units. Deadlines use Unix seconds.

## Agent modes and MCP

ADVISE uses an OpenAI-compatible provider for the four dashboard tasks. Set `ADVISE_BASE_URL`, `ADVISE_API_KEY`, and `ADVISE_MODEL` in the service environment. The Sepolia launcher also reads these values from the ignored file `.depthcommit/advice.env`. The operator constructs the transaction, signs it in their wallet, and submits it. The advisor has no access to MCP tools or wallet credentials.

If Telegram is active, the worker sends each ADVISE result to the configured chat. Delivery and retry status appear under Notifications. The right-side AI Support panel answers open-ended questions about DepthCommit and keeps its transcript in the current browser page. The same support is available by messaging the configured Telegram bot in its authorized private chat. Support replies stay in the channel where the question was asked.

Start the separate app with `npm run agent`, then open `http://127.0.0.1:8790` in the browser that has your Sepolia wallet. Connect the wallet, choose a bid or an existing auction action, and request a review. The app asks for confirmation, then opens the wallet to sign and send. The wallet shows the final transaction and fees before submission. With a Foundry wallet, choose **Terminal wallet (Foundry)** and enter its public address. The app releases the unsigned payload after confirmation for you to sign and submit in your terminal. **Check auction status** reads the stage and selection window through MCP.

The hosted AUTHORIZE app at `https://depthcommit.my.id/` requires an operator login. For a hosted instance, set `AGENT_PUBLIC_ORIGIN` to the exact HTTPS origin. The proxy authenticates operator requests and forwards the original `Origin` and the backend's loopback `Host`. The `/mcp` endpoint uses its own bearer token.

An external agent can launch the MCP server with `node /path/to/depthcommit/apps/mcp/server.js`. It exposes indexed status, bid authorization, and auction actions for NFT approval, selection, lock, settlement, release, and withdrawal. The client must support form elicitation. A declined or expired review yields no wallet transaction. After approval, MCP simulates the transaction again and returns it only if it matches the reviewed draft. The host app passes it to the connected wallet. [MCP form elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)

Remote clients can connect to `https://depthcommit.my.id/mcp` over Streamable HTTP. Set the `Authorization` header to `Bearer <token>` in the agent's MCP configuration and enable form elicitation for AUTHORIZE. For self-hosting, set `MCP_TOKEN` and `MCP_ORIGIN`, run `node apps/mcp/http.js`, and route `/mcp` through your HTTPS proxy to `127.0.0.1:8791` with streaming enabled.

Use `resources/list` to discover the DepthCommit skill and `resources/read` with `{"uri":"depthcommit://skills/depthcommit"}` to load its Markdown into the agent's context. The resource reads the repository's `.agents/skills/depthcommit/SKILL.md`. Include that file when deploying the MCP server.

For indexed status on a separate service account, run `node script/publish-mcp-state.js <indexer-state> <mcp-snapshot>` from a timer and set the MCP service's `STATE_PATH` to that snapshot. The publisher writes the Sepolia cursor, route snapshots, and up to 25 finalized on-chain events. The DepthCommit VPS refreshes the snapshot every 10 seconds.

## Public Sepolia deployment

The [deployment manifest](../deployments/sepolia.json) records the treasury, contract addresses and transaction hashes. Run `npm run verify:sepolia` to check bytecode presence, successful receipts, contract wiring and finality. Run `npm run start:sepolia` to start the worker and dashboard using the manifest. The worker discovers routes from finalized registry events. Use `npm run start:sepolia -- --check` to verify indexing and the dashboard with a temporary checkpoint. The RPC is used for v4 reads, indexer logs and quote simulations.

## Human-signed bid acceptance test

Run `node script/prepare-sepolia-bid.js` to find a bidding auction on the demo pool or prepare a fresh one. The script simulates the unsigned auction transaction against Sepolia. Review the sender, contract, ETH value, and deadline before signing in the treasury wallet.

Use an LP wallet that owns a v4 position for the demo pool. The position must cover ticks −120 through 120 and hold at least `1000000000000000000` liquidity. Use the dashboard for ADVISE. To use AUTHORIZE, open the separate agent app, approve the review in that app, and confirm signing and submission in your LP wallet. The dashboard will show the finalized `BidPlaced` event, and a configured webhook will receive that event with the standard HMAC headers.

Replay a submitted bid with `node script/check-sepolia-bid.js BID_TX --wait --browser`. The check uses a temporary indexer and a local receiver to verify the HMAC signature and delivery count. It prints the bid, its finalized block, and the verification results.

## Public Sepolia smoke test

The smoke test uses a dedicated ERC-20 pool and a fixture that acts as the LP and trader. The deployment treasury opens the auction, binds the locked position to the route, issues the permit, and pauses the route after one swap. The script records its transactions in `deployments/sepolia-smoke.json`. The demo fixture leaves its test NFT in the vault. The general NFT release flow is covered by the fork suite.

Run the Sepolia fork suite before broadcasting. The treasury operator can run `node script/smoke-sepolia.js --broadcast`. To resume, use the existing record. If a submission is uncertain, check the recorded transaction and signer nonce before trying again.

After the pause transaction finalizes, use `npm run start:sepolia -- --check-smoke` to check the indexed auction, lock, swap, and paused route. The audit log links directly to the Sepolia transactions. Add `--browser` to check those links in Chrome.

## Testnet fork

`npm run test:sepolia` pins Sepolia block 12,257,937. It reads the initialized ERC-20 pool `0x6df11727d20fcfd66298b452efe7e98d473595e0b725a218b44107028a10457f` and runs the DepthCommit lifecycle against the Sepolia PoolManager, StateView, PositionManager and Permit2. The suite also forks block 12,258,118 and exercises the published DepthCommit registry, router, auction and vault on the same network. All writes run in the local fork. [Uniswap v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments)

For a different deployment, set `DEPTHCOMMIT_TESTNET_FORK_RPC` to an authorized testnet endpoint and pin `DEPTHCOMMIT_FORK_BLOCK` to a block after pool initialization. Set `DEPTHCOMMIT_FORK_MANAGER`, `DEPTHCOMMIT_FORK_STATE_VIEW`, `DEPTHCOMMIT_FORK_TOKEN0`, `DEPTHCOMMIT_FORK_TOKEN1`, `DEPTHCOMMIT_FORK_FEE` and `DEPTHCOMMIT_FORK_TICK_SPACING` for the initialized hookless pool. Then run `forge test --match-contract V4ForkTest`. The fork test skips when the RPC is absent.

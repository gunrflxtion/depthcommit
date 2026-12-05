# DepthCommit demo recording guide

Aim for five to six minutes. Read the voiceover in English and follow the screen cues. Allow extra time for setup before recording, especially for the mobile connector.

## Before recording

```bash
cd ~/DepthCommit
node --version
forge --version
anvil --version
```

Use Node.js 22 or later and Foundry. Open the DepthCommit agent app and sign in before capture. Open the configured Telegram chat on your phone. Set up Muse before recording if it asks for sign-in or credentials. Keep passwords, bearer tokens, API keys, and wallet recovery details off screen.

## 1. Run the local demo · 0:00–0:40

```bash
cd ~/DepthCommit
npm run demo
```

**Record:** Start the command, show the printed URL, and open it in the browser. Leave the terminal running.

**Say:** “A treasury can move its trades to a new pool, but liquidity can leave before those trades arrive. DepthCommit lets the treasury pay a provider to keep a Uniswap v4 position in the pool for an agreed period. I’ll start with a local demo on Anvil.”

## 2. Show the auction and guarded swap · 0:40–1:30

**Record:** Show **Route health**, **Prepare migration policy**, and **Auctions**. Point out the bid, selected LP, position NFT, and **Assess LP bid** form. In **Quote benchmark**, choose **Load latest swap**, then **Simulate quote** and **Compare with receipt**. Show the activation and swap in the audit log.

**Say:** “The treasury sets the pool, range, and minimum liquidity. Providers bid what they want to be paid. The winning provider deposits a position NFT in the vault. Before each swap, the router checks the permit, the lock, the current tick, and the available liquidity. Here’s the quote next to the executed swap.”

## 3. Pause the route and show fallback · 1:30–2:05

Stop the first demo with **Ctrl+C**, then run:

```bash
npm run demo -- --rollback
```

**Record:** Show the terminal result and open the latest dashboard URL. Show the paused primary route and fallback swap in the audit log.

**Say:** “When the treasury pauses the primary route, its old permits stop working. This swap used the fallback route after that route passed its own checks.”

## 4. Show the Sepolia dashboard and ADVISE · 2:05–2:55

In a separate terminal:

```bash
cd ~/DepthCommit
npm run start:sepolia
```

**Record:** Open `http://127.0.0.1:8787`. If the dashboard is already running, reuse it. Show auction #2 in **Auctions**. Under **ADVISE**, select **Review an auction**, enter `2`, and submit. In **AI Support**, ask “What is the LP bond used for in a DepthCommit auction?” Open **Notifications** and show the webhook controls if configured. Keep the token fields blank on camera.

**Say:** “This dashboard reads the Sepolia deployment. ADVISE can review an auction or help assess a bid. The support chat handles product questions. The operator still builds and signs their own transaction.”

## 5. Connect MCP from Muse on a phone · 2:55–3:40

Open the **Muse mobile app** and enter this prompt:

> Create a custom connector called DepthCommit for https://depthcommit.my.id/mcp using MCP Streamable HTTP. It requires an Authorization bearer token. Ask me to enter it through the secure credential setup. Start with read-only access.

Enter the MCP token in Muse’s secure credential setup if offered. After setup, ask:

> Use the DepthCommit connector to call depthcommit_auction_status for Sepolia auction ID 2. Show the current stage and whether winner selection is open.

**Record:** Show the connector name and the response with the auction stage. Use the following line only after Muse returns data from the connector.

**Say:** “This is Muse on my phone. It just read the live auction status from DepthCommit over MCP.”

The mobile connection has yet to be verified. If Muse cannot add the endpoint or complete authentication, describe the phone segment as a setup attempt and use the terminal check below for the verified MCP demo. [Meta custom connector guide](https://www.meta.com/help/superintelligence/1687253048996149/)

```bash
cd ~/DepthCommit
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"demo","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"depthcommit://skills/depthcommit"}}' \
  | npm run --silent mcp
```

The command uses local stdio and displays the tool list and the DepthCommit skill. The phone segment uses the hosted endpoint.

## 6. Review a transaction in AUTHORIZE · 3:40–4:30

**Record:** Open [DepthCommit Agent](https://depthcommit.my.id/). Select **Terminal wallet (Foundry)** and enter your public Sepolia wallet address. Choose **Approve vault**, enter auction `2` and position NFT `42822`, then click **Prepare review**. Show the action, contract, and fingerprint. Click **Decline** to end the demo without sending a transaction.

Use **Select winner** only if live auction status shows that selection is open. Keep AUTHORIZE review in the DepthCommit Agent app for this recording.

**Say:** “The agent asks MCP to simulate and prepare a draft. I review the details here. I’m declining this one for the demo. If I confirm a real transaction, signing and submission still happen in my wallet.”

## 7. Open the Telegram notification · 4:30–5:05

**Record:** Open the real chat with [@DepthCommittest_bot](https://t.me/DepthCommittest_bot) on your phone. Find an auction alert or the ADVISE result you triggered. If the alert includes NFT holdings or a value estimate, point those out. Return to **Notifications** in the dashboard and show the corresponding `delivered` entry.

**Say:** “The bot sends auction updates to the operator’s Telegram chat. The dashboard shows whether the alert was delivered and how many attempts it took.”

## 8. End with verification · 5:05–5:40

```bash
cd ~/DepthCommit
npm run verify:sepolia
node --test tests/e2e/mcp.test.js tests/e2e/agent-wallet.test.js \
  tests/e2e/reorg.test.js tests/e2e/advice-telegram.test.js
```

**Record:** Show the Sepolia verification and the test summary. End on the dashboard.

**Say:** “These checks verify the Sepolia deployment and cover MCP confirmation, wallet handoff, indexer recovery after a reorg, and Telegram delivery handling.”

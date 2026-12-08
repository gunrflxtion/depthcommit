# Uniswap developer feedback

Project: DepthCommit (ETHGlobal Agentic Markets, Dec 2026)
Repo: https://github.com/gunrflxtion/depthcommit
Stack used: Uniswap v4 on Sepolia (pools, PositionManager, concentrated liquidity), plus the Uniswap API for quotes and pool data.

## What we built

DepthCommit moves a Uniswap v4 LP position from one pool to another with guardrails: an auction picks a replacement LP, a vault locks the v4 position NFT plus a bond, and a guard checks permissions and pool conditions before any swap goes through.

## Feedback

### 1. v4 hooks: the pieces are documented, the full flow is not

The natural place for our guard is a v4 hook (beforeSwap), not a separate router. We ended up with a separate router because putting the hook, PositionManager, and the router together in one working flow took the longest time of the whole build. Each piece has docs, but the combined flow is scattered across pages. One end to end example, hook plus PositionManager plus router in a single repo, would have saved us a lot of trial and error.

### 2. Concentrated liquidity: the math needs a worked example

Tick ranges, price bounds, and liquidity math are explained as if you already know them. We had to work out the numbers ourselves when moving a position between two pools with different fee tiers. A worked example that moves a real position from one pool to another, with the tick math shown step by step, would help builders a lot.

### 3. Uniswap API: straightforward, 8/10

Quotes and pool data through the API were easy to use and the responses matched what we saw on chain. Nothing blocked us there. Rating 8 out of 10 for ease of use.

## What would help most

A single guide that takes one realistic feature, ours would be moving an LP position between v4 pools, from pool discovery through hook, PositionManager calls, and settlement, with the tick math included. That one guide would cover almost everything we had to piece together ourselves.

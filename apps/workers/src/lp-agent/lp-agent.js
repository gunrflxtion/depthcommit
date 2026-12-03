import { agentMode } from "../../../../packages/protocol/agent-mode.js";
import { words } from "../../../../packages/protocol/events.js";
import { address, bidPrice, bidTransaction, uint, word } from "../../../../packages/sdk/index.js";
import { readPool, readPosition } from "../../../../packages/uniswap-v4/index.js";

const ZERO = "0x" + "0".repeat(40);
const signedTick = (value) => Number(BigInt.asIntN(24, BigInt(value)));

export async function assessBid(rpc, auction, positions, input, stateView) {
  const { id, cost, marginBps, tokenId, maxBond, maxLockSeconds } = input;
  let mode, bidder, price, bondLimit, lockLimit, idWord;
  try {
    mode = agentMode(input.mode);
    bidder = address(input.bidder);
    price = bidPrice(cost, marginBps);
    bondLimit = maxBond == null ? null : uint(maxBond, 128);
    lockLimit = maxLockSeconds == null ? null : uint(maxLockSeconds, 64);
    if (tokenId != null) uint(tokenId);
    idWord = word(id);
  } catch (error) {
    error.status = 400;
    throw error;
  }
  const latest = await rpc("eth_getBlockByNumber", ["latest", false]);
  const read = async (data) => words(await rpc("eth_call", [{ to: auction, data }, latest.number]));
  const terms = await read("0x78bd7935" + idWord);
  const [poolId, lower, upper, liquidity, bidEnd, activationWindow, , lockDuration, bond, stage, budget, head] = terms;
  const remaining = BigInt(bidEnd) - BigInt(latest.timestamp);
  const blockers = [];
  const cautions = [];
  if (BigInt(stage) !== 1n || remaining <= 0n) blockers.push("bidding_closed");
  if (remaining > 0n && remaining < 60n) cautions.push("bid_deadline_near");
  if (BigInt(activationWindow) < 60n) cautions.push("short_activation_window");
  if (price > BigInt(budget)) blockers.push("price_exceeds_budget");
  if (bondLimit === null) blockers.push("bond_limit_required");
  else if (BigInt(bond) > bondLimit) blockers.push("bond_exceeds_limit");
  if (lockLimit === null) blockers.push("lock_limit_required");
  else if (BigInt(lockDuration) > lockLimit) blockers.push("lock_exceeds_limit");

  let pool;
  if (BigInt(stage) === 1n && remaining > 0n) {
    const balance = BigInt(await rpc("eth_getBalance", [bidder, latest.number]));
    if (balance <= BigInt(bond)) blockers.push("balance_does_not_cover_bond_and_gas");
    const priorBid = await read("0x3f1ffcec" + idWord + bidder.slice(2).padStart(64, "0"));
    if (BigInt(priorBid[2]) > 0n) blockers.push("bidder_already_entered");

    if (stateView) {
      pool = await readPool(rpc, stateView, poolId, latest.number);
      if (pool.sqrtPriceX96 === "0") blockers.push("pool_not_initialized");
      if (pool.tick < signedTick(lower) || pool.tick >= signedTick(upper)) cautions.push("pool_tick_outside_commitment_range");
    } else {
      cautions.push("live_pool_state_unchecked");
    }
    if (tokenId == null || !positions) blockers.push("position_required");
    else {
      try {
        const position = await readPosition(rpc, positions, tokenId, latest.number);
        if (position.owner !== bidder) blockers.push("position_owner_mismatch");
        if (position.poolIdPrefix !== poolId.slice(0, 52).toLowerCase()) blockers.push("position_pool_mismatch");
        if (position.tickLower > signedTick(lower) || position.tickUpper < signedTick(upper)) {
          blockers.push("position_range_mismatch");
        }
        if (BigInt(position.liquidity) < BigInt(liquidity)) blockers.push("position_liquidity_too_low");
      } catch (error) {
        if (!error.reverted) throw error;
        blockers.push("position_unavailable");
      }
    }
  }

  let previous = ZERO;
  let candidate = "0x" + head.slice(-40);
  let lowestBid;
  for (let scanned = 0; !blockers.length && candidate !== ZERO; scanned += 1) {
    if (scanned >= 250) {
      blockers.push("bid_book_scan_limit");
      break;
    }
    const [existing, next] = await read("0x3f1ffcec" + idWord + candidate.slice(2).padStart(64, "0"));
    lowestBid ??= BigInt(existing).toString();
    if (BigInt(existing) > price) break;
    previous = candidate;
    candidate = "0x" + next.slice(-40);
  }
  if (previous !== ZERO) cautions.push("bid_would_not_lead");

  const assessment = {
    mode, block: Number(latest.number), recommendation: blockers.length ? "HOLD" : "BID",
    price: price.toString(), budget: BigInt(budget).toString(), bondAtRisk: BigInt(bond).toString(),
    lockSeconds: BigInt(lockDuration).toString(), bidEnd: BigInt(bidEnd).toString(), lowestBid, pool, blockers, cautions,
  };
  if (mode === "AUTHORIZE" && !blockers.length) {
    const { price: bid, ...transaction } = bidTransaction(auction, {
      id, cost, marginBps, budget: BigInt(budget), bond: BigInt(bond), previous,
    });
    try {
      await rpc("eth_call", [{ from: bidder, ...transaction }, latest.number]);
      return { ...assessment, transaction: { from: bidder, ...transaction } };
    } catch (error) {
      if (!error.reverted) throw error;
      blockers.push("bid_simulation_reverted");
      assessment.recommendation = "HOLD";
    }
  }
  return assessment;
}

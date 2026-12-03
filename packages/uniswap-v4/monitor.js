import { words } from "../protocol/events.js";
import { hash } from "../sdk/index.js";

export async function readRoute(rpc, registry, route, block, router) {
  const key = hash(route).slice(2);
  const policy = words(await rpc("eth_call", [{ to: registry, data: "0xa3f685f9" + key }, block]));
  const [executor, version, minTick, maxTick, minLiquidity, active] = policy.map(BigInt);
  if (executor === 0n || active !== 1n) return { route, status: "paused", version: version.toString(), suggestedAction: "hold" };

  const [tick, liquidity] = words(await rpc("eth_call", [{
    to: "0x" + executor.toString(16).padStart(40, "0"), data: "0xe0b01bac" + key,
  }, block])).map(BigInt);
  const current = BigInt.asIntN(24, tick);
  const supported = current >= BigInt.asIntN(24, minTick) && current <= BigInt.asIntN(24, maxTick)
    && liquidity >= minLiquidity;
  let commitment = true;
  if (router) {
    const [guard] = words(await rpc("eth_call", [{ to: router, data: "0x7ceab3b1" }, block]));
    const [available] = words(await rpc("eth_call", [{
      to: "0x" + guard.slice(-40), data: "0xa23b5fb5" + key,
    }, block]));
    commitment = BigInt(available) === 1n;
  }
  const status = commitment
    ? (supported ? "within-pool-policy" : "outside-pool-policy")
    : "commitment-unavailable";
  return {
    route, status, version: version.toString(), suggestedAction: status === "within-pool-policy" ? "observe" : "pause",
    tick: Number(current), liquidity: liquidity.toString(),
  };
}

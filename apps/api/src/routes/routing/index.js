import { address, hash, swapData, uint, word } from "../../../../../packages/sdk/index.js";
import { agentMode } from "../../../../../packages/protocol/agent-mode.js";
import { decodeEvent, words } from "../../../../../packages/protocol/events.js";

export async function quote(rpc, router, url, parameters) {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const call = parameters(url, (get) => ({
    from: address(get("trader")),
    to: router,
    data: swapData({
      route: get("route"), version: get("version"), amountIn: get("amountIn"), minOut: get("minOut"),
      deadline: get("deadline") ?? (BigInt(block.timestamp) + 120n).toString(),
    }),
  }));
  const [output] = words(await rpc("eth_call", [call, block.number]));
  return { block: Number(block.number), amountOut: BigInt(output).toString() };
}

export async function benchmark(rpc, router, url, parameters) {
  const { tx, route, quoted } = parameters(url, (get) => ({
    tx: hash(get("tx")), route: hash(get("route")), quoted: uint(get("quoted")),
  }));
  const [receipt, chain] = await Promise.all([rpc("eth_getTransactionReceipt", [tx]), rpc("eth_chainId")]);
  if (receipt?.status !== "0x1") return null;

  const swaps = receipt.logs.filter((log) => log.address.toLowerCase() === router)
    .map((log) => decodeEvent(log, chain))
    .filter((event) => event?.type === "SwapExecuted" && event.details.route === route);
  return swaps.map((event) => ({
    ...event,
    quoted: quoted.toString(),
    difference: (BigInt(event.details.amountOut) - quoted).toString(),
  }));
}

const reverts = new Map([
  ["0xb0814d5e", "route_inactive"],
  ["0xddafbaef", "invalid_permit"],
  ["0xc741ba8f", "pool_outside_policy"],
  ["0xf6f8d8e6", "commitment_unavailable"],
  ["0xdd27bab5", "volume_limit_exceeded"],
  ["0xbb2875c3", "insufficient_output"],
  ["0x11157667", "invalid_swap"],
]);

export async function decide(rpc, router, url, parameters) {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const { from, primary, fallback, mode } = parameters(url, (get) => {
    const route = get("route");
    const version = get("version");
    const amountIn = get("amountIn");
    const minOut = get("minOut");
    const deadline = get("deadline") ?? (BigInt(block.timestamp) + 120n).toString();
    const primary = swapData({ route, version, amountIn, minOut, deadline });
    const alternate = get("fallbackRoute");
    const fallback = alternate === null ? null
      : "0x1a4eaa01" + hash(route).slice(2) + word(version, 64) + hash(alternate).slice(2)
        + word(get("fallbackVersion"), 64) + word(amountIn) + word(minOut) + word(deadline);
    const mode = agentMode(get("mode") ?? undefined);
    if (mode !== "ADVISE") throw new Error("Only ADVISE is available here");
    return { from: address(get("trader")), primary, fallback, mode };
  });
  const height = Number(block.number);
  let reason = "simulation_reverted";
  for (const [data, decision] of [[primary, "ALLOW"], [fallback, "FALLBACK"]]) {
    if (!data) break;
    try {
      const [value] = words(await rpc("eth_call", [{ from, to: router, data }, block.number]));
      const result = {
        mode, decision, block: height, amountOut: BigInt(value).toString(),
        reason: decision === "ALLOW" ? "simulation_succeeded" : reason,
      };
      return result;
    } catch (error) {
      if (!error.reverted) return { mode, decision: "HOLD", block: height, reason: "simulation_unavailable" };
      if (decision === "ALLOW" || reverts.has(error.selector)) reason = reverts.get(error.selector) ?? reason;
    }
  }
  return { mode, decision: "HOLD", block: height, reason };
}

import { agentMode } from "../../../../../packages/protocol/agent-mode.js";
import { address, hash, word } from "../../../../../packages/sdk/index.js";

function tick(value) {
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw new Error("Invalid tick");
  const n = BigInt(value);
  if (n < -887272n || n > 887272n) throw new Error("Tick out of range");
  return n;
}

export function planMigration(registry, get) {
  const mode = agentMode(get("mode") ?? undefined);
  if (mode !== "ADVISE") throw new Error("Only ADVISE is available here");
  const route = hash(get("route"));
  const executor = address(get("executor"));
  const lower = tick(get("minTick"));
  const upper = tick(get("maxTick"));
  const liquidity = word(get("minLiquidity"), 128);
  if (lower > upper || BigInt("0x" + liquidity) === 0n || BigInt(executor) === 0n) throw new Error("Invalid policy");
  const policy = { route, executor, minTick: Number(lower), maxTick: Number(upper), minLiquidity: BigInt("0x" + liquidity).toString() };
  return { mode, policy };
}

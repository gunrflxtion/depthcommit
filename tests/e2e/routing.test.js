import assert from "node:assert/strict";
import test from "node:test";
import { decide } from "../../apps/api/src/routes/routing/index.js";
import { word } from "../../packages/sdk/index.js";

test("routing uses the guarded fallback simulation only after a primary revert", async () => {
  const trader = "0x" + "12".repeat(20);
  const router = "0x" + "34".repeat(20);
  const url = new URL("http://localhost/api/routing");
  url.search = new URLSearchParams({
    route: "0x" + "ab".repeat(32), trader, version: "1", amountIn: "10", minOut: "9",
    fallbackRoute: "0x" + "cd".repeat(32), fallbackVersion: "2",
  });
  const calls = [];
  const rpc = async (method, params) => {
    if (method === "eth_getBlockByNumber") return { number: "0xa", timestamp: "0x10" };
    const [{ data, from, to }, block] = params;
    assert.equal(from, trader);
    assert.equal(to, router);
    assert.equal(block, "0xa");
    calls.push(data.slice(0, 10));
    if (calls.length === 1) throw Object.assign(new Error("Revert"), { reverted: true, selector: "0xb0814d5e" });
    return "0x" + word(9);
  };
  const parameters = (request, parse) => parse((key) => request.searchParams.get(key));
  assert.deepEqual(await decide(rpc, router, url, parameters), {
    mode: "ADVISE", decision: "FALLBACK", block: 10, amountOut: "9", reason: "route_inactive",
  });
  assert.deepEqual(calls, ["0x5a6dc011", "0x1a4eaa01"]);
  const unavailable = async (method) => {
    if (method === "eth_getBlockByNumber") return { number: "0xa", timestamp: "0x10" };
    throw new Error("Transport failure");
  };
  assert.deepEqual(await decide(unavailable, router, url, parameters), {
    mode: "ADVISE", decision: "HOLD", block: 10, reason: "simulation_unavailable",
  });
});

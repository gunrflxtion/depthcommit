import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { words } from "../packages/protocol/events.js";
import { createRpc } from "../packages/sdk/index.js";
import { readPool } from "../packages/uniswap-v4/index.js";

const load = async (name) => JSON.parse(await readFile(new URL("../deployments/" + name, import.meta.url), "utf8"));
const [deployment, smoke] = await Promise.all([load("sepolia.json"), load("sepolia-smoke.json")]);
const rpc = createRpc(process.env.RPC_URL ?? deployment.rpc);
assert.equal(Number(await rpc("eth_chainId")), deployment.chainId);
const auction = deployment.contracts.LiquidityAuction.address;
const from = deployment.treasury;
const block = await rpc("eth_getBlockByNumber", ["latest", false]);
const calldata = async (...args) => (await promisify(execFile)("cast", ["calldata", ...args])).stdout.trim();
const call = async (data, signer = from, value = "0x0") =>
  words(await rpc("eth_call", [{ from: signer, to: auction, data, value }, block.number]));
const [count] = await call(await calldata("count()"));
const now = BigInt(block.timestamp);
const [recent, pool] = await Promise.all([
  call(await calldata("getAuction(uint256)", BigInt(count).toString())),
  readPool(rpc, deployment.stateView, smoke.poolId, block.number),
]);
if (recent[0] === smoke.poolId && BigInt(recent[9]) === 1n && BigInt(recent[4]) > now) {
  console.log(JSON.stringify({ chainId: deployment.chainId, auctionId: BigInt(count).toString(), bidEnd: Number(recent[4]) }, null, 2));
  process.exit(0);
}
assert.ok(BigInt(pool.sqrtPriceX96) > 0n && pool.tick >= -120 && pool.tick < 120, "Demo pool is outside the acceptance range");
const bidEnd = now + 86_400n;
const terms = "((" + smoke.poolId + ",-120,120,1000000000000000000)," + [bidEnd, 3600, bidEnd + 7200n, 900, 10].join(",") + ")";
const data = await calldata("open(((bytes32,int24,int24,uint128),uint64,uint64,uint64,uint64,uint128))", terms);
const transaction = { from, to: auction, value: "0x64", data };
const [nextId] = await call(data, from, transaction.value);
assert.equal(BigInt(nextId), BigInt(count) + 1n);
console.log(JSON.stringify({
  mode: "AUTHORIZE", chainId: deployment.chainId, simulatedBlock: Number(block.number),
  expectedAuctionId: BigInt(nextId).toString(), poolId: smoke.poolId, bidEnd: Number(bidEnd),
  minimumLiquidity: "1000000000000000000", tickLower: -120, tickUpper: 120, budgetWei: "100",
  bondWei: "10", lockSeconds: 900, transaction,
}, null, 2));

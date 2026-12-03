import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { words } from "../packages/protocol/events.js";
import { address, createRpc, word } from "../packages/sdk/index.js";

const load = async (name) => JSON.parse(await readFile(new URL("../deployments/" + name, import.meta.url), "utf8"));
const [deployment, smoke] = await Promise.all([load("sepolia.json"), load("sepolia-smoke.json")]);
const auctionId = process.argv[2] ?? "2";
const from = address(process.argv[3] ?? deployment.treasury);
const rpc = createRpc(process.env.RPC_URL ?? deployment.rpc);
assert.equal(Number(await rpc("eth_chainId")), 11155111);
const block = await rpc("eth_getBlockByNumber", ["latest", false]);
const snapshot = words(await rpc("eth_call", [{
  to: deployment.contracts.LiquidityAuction.address, data: "0x78bd7935" + word(auctionId),
}, block.number]));
assert.equal(snapshot[0], smoke.poolId);
assert.ok(BigInt(snapshot[9]) === 1n && BigInt(snapshot[4]) > BigInt(block.timestamp), "Auction is no longer accepting bids");

const cli = async (command, args) => (await promisify(execFile)(command, args)).stdout.trim();
const bytecode = await cli("forge", ["inspect", "contracts/script/SepoliaLpPosition.s.sol:SepoliaLpPosition", "bytecode",
  "--optimize", "true"]);
const constructorArgs = await cli("cast", ["abi-encode", "f(address,address,address)", smoke.executor,
  deployment.positionManager, "0x000000000022d473030f116ddee9f6b43ac78ba3"]);
const transaction = { from, data: bytecode + constructorArgs.slice(2) };
const gasEstimate = await rpc("eth_estimateGas", [transaction, block.number]);
const code = await rpc("eth_call", [{ ...transaction, gas: "0xffffff" }, block.number]);
assert.ok(/^0x[\da-f]{64,}$/i.test(code));
console.log(JSON.stringify({
  mode: "AUTHORIZE", chainId: 11155111, auctionId, simulatedBlock: Number(block.number),
  gasEstimate: Number(gasEstimate), transaction,
}, null, 2));

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createRpc } from "../packages/sdk/index.js";
import { decodeEvent, words } from "../packages/protocol/events.js";

if (!process.argv.includes("--broadcast")) throw new Error("Use --broadcast to run the public Sepolia smoke test");

const exec = promisify(execFile);
const deployment = JSON.parse(await readFile(new URL("../deployments/sepolia.json", import.meta.url), "utf8"));
const recordFile = new URL("../deployments/sepolia-smoke.json", import.meta.url);
const rpcUrl = process.env.RPC_URL ?? deployment.rpc;
const rpc = createRpc(rpcUrl);
const from = deployment.treasury;
const registry = deployment.contracts.MigrationRegistry.address;
const router = deployment.contracts.DepthCommitRouter.address;
const auction = deployment.contracts.LiquidityAuction.address;
const vault = deployment.contracts.CommitmentVault.address;
const manager = "0xe03a1074c86cfedd5c142c4f04f1a1536e203543";
const stateView = "0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c";
const permit2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const zero = "0x" + "00".repeat(32);
const account = "depthcommit-sepolia";
const passwordFile = join(homedir(), ".config", "depthcommit", "sepolia-keystore-password");

let record;
try {
  record = JSON.parse(await readFile(recordFile, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  record = { chainId: deployment.chainId, treasury: from, transactions: {} };
}
assert.equal(Number(await rpc("eth_chainId")), 11155111);
assert.equal(record.chainId, deployment.chainId);
assert.equal(record.treasury, from);

const cli = async (binary, ...args) => (await exec(binary, args, { maxBuffer: 2_000_000 })).stdout.trim();
const cast = (...args) => cli("cast", ...args);
const abi = (...args) => cast("calldata", ...args);
async function call(to, ...args) {
  const data = await abi(...args);
  for (let i = 0; i < 12; i += 1) {
    const result = words(await rpc("eth_call", [{ from, to, data }, "latest"]));
    if (result.length) return result;
    await delay(1000);
  }
  throw new Error("Empty RPC result for " + args[0]);
}
const hex = (value) => "0x" + value.toString(16);
const latest = () => rpc("eth_getBlockByNumber", ["latest", false]);

async function save() {
  const temp = new URL(recordFile.href + "." + process.pid + ".tmp");
  await writeFile(temp, JSON.stringify(record, null, 2) + "\n");
  await rename(temp, recordFile);
}

async function estimateGas(request) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await rpc("eth_estimateGas", [request, "latest"]);
    } catch (error) {
      if (attempt >= 4) throw error;
      await delay(2500);
    }
  }
}

async function step(name, prepare) {
  let planned = record.transactions[name];
  if (!planned) {
    const request = await prepare();
    const [estimate, pending, block] = await Promise.all([
      estimateGas(request), rpc("eth_getTransactionCount", [from, "pending"]), latest(),
    ]);
    const gas = BigInt(estimate) * 110n / 100n;
    const tip = 1000n;
    const fee = 2n * BigInt(block.baseFeePerGas) + tip;
    if (gas > 16_777_216n || gas * fee + BigInt(request.value ?? 0) > 1_000_000_000_000_000n) {
      throw new Error("Gas limit or fee budget exceeded for " + name);
    }

    const args = request.to ? [request.to, request.data] : ["--create", request.data];
    const raw = await cast("mktx", "--rpc-url", rpcUrl, "--chain", "11155111", "--from", from, "--account", account,
      "--password-file", passwordFile, "--nonce", String(BigInt(pending)), "--gas-limit", String(gas),
      "--gas-price", String(fee), "--priority-gas-price", String(tip), "--value", request.value ?? "0", ...args);
    assert.match(raw, /^0x[\da-f]+$/i);
    const hash = await cast("keccak", raw);
    planned = { hash, nonce: Number(pending) };
    record.transactions[name] = planned;
    await save();
    assert.equal(await rpc("eth_sendRawTransaction", [raw]), hash);
    console.log(name, hash);
  }

  for (let i = 0; i < 90; i += 1) {
    const receipt = await rpc("eth_getTransactionReceipt", [planned.hash]);
    if (receipt) {
      assert.equal(receipt.status, "0x1", name + " reverted: " + planned.hash);
      Object.assign(planned, { block: Number(receipt.blockNumber), ...(receipt.contractAddress && { address: receipt.contractAddress }) });
      await save();
      return receipt;
    }
    await delay(2000);
  }
  throw new Error("Receipt pending for " + name + ": " + planned.hash);
}

const write = (name, to, signature, args = [], value) =>
  step(name, async () => ({ from, to, value, data: await abi(signature, ...args) }));
const deploy = (name, contract, signature, args) => step(name, async () => {
  const bytecode = await cli("forge", "inspect", contract, "bytecode", "--optimize", "true");
  const ctor = await cast("abi-encode", signature, ...args);
  assert.match(bytecode, /^0x[\da-f]+$/i);
  return { from, data: bytecode + ctor.slice(2) };
});

const fixture = (await deploy("fixture", "contracts/script/SepoliaSmoke.s.sol:SepoliaSmoke", "f(address,address,address)",
  [manager, deployment.positionManager, permit2])).contractAddress;
const key = await call(fixture, "poolKey()");
const keyTuple = "(" + ["0x" + key[0].slice(-40), "0x" + key[1].slice(-40), String(BigInt(key[2])),
  String(BigInt(key[3])), "0x" + key[4].slice(-40)].join(",") + ")";
const executor = (await deploy("executor", "contracts/src/V4RouteExecutor.sol:V4RouteExecutor",
  "f(address,address,address,(address,address,uint24,int24,address),bool)",
  [manager, stateView, router, keyTuple, "true"])).contractAddress;
const [[route], [poolId], [token]] = await Promise.all([
  call(executor, "routeId()"), call(executor, "poolId()"), call(fixture, "tokenId()"),
]);
Object.assign(record, { fixture, executor, route, poolId, tokenId: BigInt(token).toString() });
await save();

await write("configure", registry, "configure(bytes32,address,int24,int24,uint128)",
  [route, executor, "-120", "119", "1000000000000000000"]);
const opened = await step("open", async () => {
  record.bidEnd = Number((await latest()).timestamp) + 120;
  await save();
  const terms = "((" + poolId + ",-120,120,1000000000000000000)," + record.bidEnd + ",120," + (record.bidEnd + 600) + ",900,10)";
  return { from, to: auction, value: "0x64", data: await abi(
    "open(((bytes32,int24,int24,uint128),uint64,uint64,uint64,uint64,uint128))", terms,
  ) };
});
const { details: { id } } = opened.logs.map((log) => decodeEvent(log, hex(BigInt(deployment.chainId))))
  .find((event) => event?.type === "Opened" && event.address === auction);
record.auctionId = id;
await save();
await write("bid", fixture, "bid(address,uint256)", [auction, id], "0xa");
if (!record.transactions.lock) {
  while (Number((await latest()).timestamp) < record.bidEnd) await delay(5000);
}
const locked = await write("lock", fixture, "lock(address,uint256)", [auction, id]);
const [owner] = words(await rpc("eth_call", [{
  to: deployment.positionManager, data: await abi("ownerOf(uint256)", record.tokenId),
}, locked.blockNumber]));
assert.equal("0x" + owner.slice(-40), vault);
await write("bind", registry, "configureRouting(bytes32,(address,uint256,uint256,bytes32))",
  [route, "(" + [auction, id, "2000000000000", zero].join(",") + ")"]);
await write("enable", registry, "setActive(bytes32,bool)", [route, "true"]);
await step("permit", async () => ({
  from, to: registry, data: await abi("issuePermit(bytes32,address,uint64)", route, fixture,
    String(Number((await latest()).timestamp) + 600)),
}));
const swap = await write("swap", fixture, "swap(address,address,uint64)", [router, executor, "2"]);
const executed = swap.logs.map((log) => decodeEvent(log, hex(BigInt(deployment.chainId))))
  .find((event) => event?.type === "SwapExecuted" && event.details.route === route);
assert.equal(executed.details.trader, fixture);
assert.equal(executed.details.amountIn, "1000000000000");
assert.ok(BigInt(executed.details.amountOut) >= 900000000000n);
record.amountOut = executed.details.amountOut;
await save();

const pause = await write("pause", registry, "setActive(bytes32,bool)", [route, "false"]);
const staleCall = { from, to: fixture, data: await abi("swap(address,address,uint64)", router, executor, "2") };
await assert.rejects(rpc("eth_call", [staleCall, hex(BigInt(pause.blockNumber))]),
  (error) => error.selector === "0xb0814d5e");
const policy = words(await rpc("eth_call", [{
  to: registry, data: await abi("getPolicy(bytes32)", route),
}, pause.blockNumber]));
assert.equal(BigInt(policy[1]), 3n);
assert.equal(BigInt(policy[5]), 0n);
record.oldPermitRejected = true;
await save();
console.log("Swap", record.amountOut, "base units. Route paused and old permit rejected at block", Number(pause.blockNumber));

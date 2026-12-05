import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRpc } from "../packages/sdk/index.js";

const deployment = JSON.parse(await readFile(new URL("../deployments/sepolia.json", import.meta.url), "utf8"));
const override = process.env.DEPTHCOMMIT_SEPOLIA_FORK_RPC;
const rpc = createRpc(override ?? deployment.rpc);
assert.equal(Number(await rpc("eth_chainId")), deployment.chainId);

const receiptRpc = createRpc("https://sepolia.gateway.tenderly.co");
let receiptChain;
async function deploymentReceipt(transaction) {
  const receipt = await rpc("eth_getTransactionReceipt", [transaction]);
  if (receipt || override) return receipt;
  receiptChain ??= receiptRpc("eth_chainId").then((chainId) => {
    assert.equal(Number(chainId), deployment.chainId, "Receipt fallback is on the wrong chain");
  });
  await receiptChain;
  return receiptRpc("eth_getTransactionReceipt", [transaction]);
}

const { MigrationRegistry, MigrationGuard, DepthCommitRouter, LiquidityAuction, CommitmentVault } = deployment.contracts;
const expectedLinks = [
  [MigrationRegistry, "0x61d027b3", deployment.treasury],
  [MigrationGuard, "0x7b103999", MigrationRegistry.address],
  [DepthCommitRouter, "0x7ceab3b1", MigrationGuard.address],
  [LiquidityAuction, "0x61d027b3", deployment.treasury],
  [LiquidityAuction, "0xfbfa77cf", CommitmentVault.address],
  [CommitmentVault, "0xba5b7982", deployment.positionManager],
  [CommitmentVault, "0x7d9f6db5", LiquidityAuction.address],
];

const [receipts, finalized] = await Promise.all([
  Promise.all(Object.values(deployment.contracts).filter(({ transaction }) => transaction).map(async ({ address, transaction }) => {
    const receipt = await deploymentReceipt(transaction);
    assert.ok(receipt, "Sepolia RPC could not find deployment receipt " + transaction + " for " + address);
    assert.equal(receipt.status, "0x1", "Deployment receipt failed for " + address);
    assert.equal(receipt.contractAddress.toLowerCase(), address);
    return receipt;
  })),
  rpc("eth_getBlockByNumber", ["finalized", false]),
]);

const lastDeployment = Math.max(...receipts.map(({ blockNumber }) => Number(blockNumber)));
const verificationBlock = "0x" + Math.max(lastDeployment, Number(finalized.number)).toString(16);
await Promise.all([
  Promise.all(Object.values(deployment.contracts).map(async ({ address }) => {
    assert.notEqual(await rpc("eth_getCode", [address, verificationBlock]), "0x", "Missing contract code at " + address);
  })),
  Promise.all(expectedLinks.map(async ([{ address }, data, expected]) => {
    const result = await rpc("eth_call", [{ to: address, data }, verificationBlock]);
    assert.equal("0x" + result.slice(-40), expected, "Unexpected contract link " + address + " " + data);
  })),
]);

console.log("Verified", Object.keys(deployment.contracts).length, "contracts on Sepolia through block", lastDeployment);
console.log(Number(finalized.number) >= lastDeployment ? "Deployment finalized" : "Finality pending", Number(finalized.number));

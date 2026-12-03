import assert from "node:assert/strict";
import test from "node:test";
import { indexFinalized } from "../../apps/workers/src/chain-indexer/index.js";
import { emptyState } from "../../packages/storage/index.js";
import { word } from "../../packages/sdk/index.js";

const registry = "0x" + "11".repeat(20);
const hash = (byte) => "0x" + byte.repeat(32);
const policyTopic = "0xf8178fd09779e8646e584430487d14ecee047ab8091dacde3ec1a00b35b3dee9";
const log = (block, tx, route) => ({
  address: registry, blockNumber: "0x" + block.toString(16), transactionHash: tx,
  logIndex: "0x0", topics: [policyTopic, route], data: "0x" + word(1) + word(1),
});

test("rewinds replaced finalized blocks, removes orphaned jobs, and replays canonical events", async () => {
  const state = { ...emptyState(), chainId: "0x1", nextBlock: 10 };
  const routes = [hash("ab"), hash("cd"), hash("ef")];
  const blocks = new Map([[10, hash("10")], [11, hash("11")]]);
  const logs = new Map([[10, log(10, hash("a0"), routes[0])], [11, log(11, hash("a1"), routes[1])]]);
  const rpc = async (method, [filter]) => method === "eth_getBlockByNumber"
    ? { number: filter, hash: blocks.get(Number(filter)) }
    : [...logs].filter(([n]) => n >= Number(filter.fromBlock) && n <= Number(filter.toBlock)).map(([n, entry]) => ({ ...entry, blockHash: blocks.get(n) }));
  let persisted;
  const context = { rpc, state, registry, contracts: [registry], targets: [{ id: "webhook" }], start: 10,
    persist: async () => { persisted = structuredClone(state); } };
  await indexFinalized(context, 10);
  await indexFinalized(context, 11);
  const orphan = state.pending.at(-1);
  state.deliveries.push({ id: orphan.id, block: 11, status: "delivered" });
  blocks.set(11, hash("99"));
  logs.set(11, log(11, hash("a2"), routes[2]));

  await indexFinalized(context, 11);
  assert.equal(persisted.nextBlock, 12);
  assert.equal(persisted.checkpoints.at(-1).hash, hash("99"));
  assert.deepEqual(persisted.events.map(({ details }) => details.route), [routes[0], routes[2]]);
  assert.deepEqual(persisted.pending.map(({ event }) => event.details.route), [routes[0], routes[2]]);
  assert.equal(persisted.routes[routes[1]], undefined);
  assert.equal(persisted.deliveries[0].reorgAffected, true);
  assert.equal(await indexFinalized(context, 10), false);
});

test("skips a batch whose anchor changes during the log read", async () => {
  const state = { ...emptyState(), chainId: "0x1", nextBlock: 10 };
  let reads = 0;
  const rpc = async (method) => method === "eth_getLogs" ? [] : { number: "0xa", hash: hash(++reads === 1 ? "10" : "20") };
  await assert.rejects(indexFinalized({ rpc, state, contracts: [], start: 10,
    persist: async () => assert.fail("must not persist") }, 10), /Canonical block changed/);
  assert.equal(state.nextBlock, 10);
});

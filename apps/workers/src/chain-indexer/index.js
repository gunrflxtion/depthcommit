import { decodeEvent } from "../../../../packages/protocol/events.js";
import { enqueue, isIndexedAlert } from "../notifications/index.js";

const hex = (number) => "0x" + number.toString(16);

export function rememberRoute(state, registry, { type, address, details, block }) {
  if (type === "PolicyUpdated" && address === registry) {
    const snapshot = state.routes[details.route] ??= { route: details.route, status: "pending" };
    snapshot.discoveredAt ??= block;
  }
}

async function blockHash(rpc, number) {
  const block = await rpc("eth_getBlockByNumber", [hex(number), false]);
  if (Number(block?.number) !== number || !/^0x[0-9a-f]{64}$/i.test(block?.hash)) {
    throw new Error("Block identity unavailable at " + number);
  }
  return block.hash.toLowerCase();
}

async function reconcile({ rpc, state, start, persist }, finalized) {
  const tip = state.checkpoints.at(-1);
  if (!tip) return true;
  if (tip.block > finalized) return false;
  if (await blockHash(rpc, tip.block) === tip.hash) return true;

  let keep = state.checkpoints.length - 2;
  while (keep >= 0) {
    const checkpoint = state.checkpoints[keep];
    if (await blockHash(rpc, checkpoint.block) === checkpoint.hash) break;
    keep -= 1;
  }
  const ancestor = keep >= 0 ? state.checkpoints[keep].block : start - 1;
  state.checkpoints = state.checkpoints.slice(0, keep + 1);
  state.events = state.events.filter(({ block }) => block <= ancestor);
  state.pending = state.pending.filter(({ event }) => event.type === "Advice" || event.block <= ancestor);
  for (const delivery of state.deliveries) {
    if (delivery.block > ancestor) delivery.reorgAffected = true;
  }
  state.routes = Object.fromEntries(Object.values(state.routes)
    .filter(({ discoveredAt }) => discoveredAt <= ancestor)
    .map(({ route, discoveredAt }) => [route, { route, discoveredAt, status: "pending" }]));
  state.nextBlock = ancestor + 1;
  await persist();
  return true;
}

export async function indexFinalized(context, finalized) {
  if (!await reconcile(context, finalized)) return false;
  const { rpc, state, registry, contracts, targets, persist } = context;
  const from = state.nextBlock;
  const to = Math.min(from + 499, finalized);
  if (from > to) return;
  const anchor = await blockHash(rpc, to);
  const logs = await rpc("eth_getLogs", [{ address: contracts, fromBlock: hex(from), toBlock: hex(to) }]);
  if (await blockHash(rpc, to) !== anchor || logs.some(({ removed, blockNumber }) => (
    removed || Number(blockNumber) < from || Number(blockNumber) > to
  ))) throw new Error("Canonical block changed while reading logs");
  for (const [number, expected] of new Map(logs.map(({ blockNumber, blockHash }) => [Number(blockNumber), blockHash]))) {
    const canonical = number === to ? anchor : await blockHash(rpc, number);
    if (canonical !== expected?.toLowerCase() || logs.some((entry) => (
      Number(entry.blockNumber) === number && entry.blockHash?.toLowerCase() !== canonical
    ))) throw new Error("Log belongs to a replaced block");
  }
  logs.sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex));
  const seen = new Set(state.events.map(({ id }) => id));
  for (const log of logs) {
    const event = decodeEvent(log, state.chainId);
    if (!event || seen.has(event.id)) continue;
    seen.add(event.id);
    state.events.push(event);
    rememberRoute(state, registry, event);
    if (isIndexedAlert(event)) {
      enqueue(state, event, targets);
    }
  }
  state.events = state.events.slice(-1000);
  state.checkpoints.push({ block: to, hash: anchor });
  state.checkpoints = state.checkpoints.slice(-32);
  state.nextBlock = to + 1;
  await persist();
}

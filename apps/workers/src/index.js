import { setTimeout as delay } from "node:timers/promises";
import { address, createRpc, hash } from "../../../packages/sdk/index.js";
import { readState, saveState } from "../../../packages/storage/index.js";
import { readWebhook, webhookPath } from "../../../packages/storage/webhook.js";
import { flush, importTelegramAdvice, notificationTargets, syncTelegram } from "./notifications/index.js";

import { indexFinalized } from "./chain-indexer/index.js";
import { monitorRoutes } from "./risk-monitor/index.js";

const env = process.env;
const rpc = createRpc(env.RPC_URL);
const path = env.STATE_PATH ?? ".depthcommit/state.json";
const registry = address(env.REGISTRY_ADDRESS);
const router = env.ROUTER_ADDRESS && address(env.ROUTER_ADDRESS);
const contracts = [registry, router, env.AUCTION_ADDRESS, env.VAULT_ADDRESS].filter(Boolean).map(address);
const routes = (env.ROUTE_IDS ?? "").split(",").filter(Boolean).map(hash);
const start = Number(env.START_BLOCK ?? 0);
if (!Number.isSafeInteger(start) || start < 0) throw new Error("Invalid START_BLOCK");

const state = await readState(path);
const chainId = await rpc("eth_chainId");
if (state.chainId && state.chainId !== chainId) throw new Error("State belongs to another chain");
state.chainId = chainId;
state.nextBlock ??= start;

const persist = () => saveState(path, state);
const context = { rpc, state, registry, router, contracts, routes, persist, start };
const telegramContext = {
  rpc, positions: env.POSITION_MANAGER_ADDRESS, stateView: env.V4_STATE_VIEW_ADDRESS,
  tokenMetadata: env.V4_TOKEN_METADATA ? JSON.parse(env.V4_TOKEN_METADATA) : {},
};

for (;;) {
  let interval = 3000;
  try {
    const targets = notificationTargets(env, await readWebhook(webhookPath(path)));
    const telegram = targets.find(({ id }) => id === "telegram");
    if (telegram) telegram.context = telegramContext;
    context.targets = targets;
    await importTelegramAdvice(path, state, telegram, persist);
    await flush(state, targets, persist, Date.now(), ({ event }) => event.type === "Advice");
    const block = await rpc("eth_getBlockByNumber", ["finalized", false]);
    if (!block) throw new Error("RPC finality unavailable");
    const finalized = Number(block.number);
    if (await indexFinalized(context, finalized) !== false && state.nextBlock > finalized) {
      await monitorRoutes(context, finalized);
      await syncTelegram(state, targets, persist);
      await flush(state, targets, persist);
    } else if (state.nextBlock <= finalized) {
      interval = 300;
    }
  } catch (error) {
    // Reload the last durable cursor so an interrupted write cannot skip a batch.
    Object.assign(state, await readState(path), { chainId });
    state.nextBlock ??= start;
    console.error(error.message);
  }
  await delay(interval);
}

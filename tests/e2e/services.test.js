import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { assessBid } from "../../apps/workers/src/lp-agent/lp-agent.js";
import { word } from "../../packages/sdk/index.js";

const registry = "0x" + "12".repeat(20);
const router = "0x" + "34".repeat(20);
const auction = "0x" + "56".repeat(20);
const route = "0x" + "ab".repeat(32);
const tx = "0x" + "cd".repeat(32);
const addressWord = (address) => address.slice(2).padStart(64, "0");
const words = (...values) => "0x" + values.map((value) => (
  typeof value === "string" ? addressWord(value) : word(value)
)).join("");

test("LP risk assessment separates advice from simulated unsigned calldata", async () => {
  let simulation;
  let positionLiquidity = 100;
  let poolPrice = 1n;
  const rpc = async (method, params) => {
    if (method === "eth_getBlockByNumber") return { number: "0x10", timestamp: "0x01" };
    if (method === "eth_getBalance") return "0x64";
    assert.equal(method, "eth_call");
    const [call, block] = params;
    assert.equal(block, "0x10");
    if (call.data.startsWith("0x78bd7935")) {
      return words(route, 0, 10, 100, 90, 120, 250, 10, 5, 1, 100, router, 0);
    }
    if (call.data.startsWith("0x3f1ffcec")) {
      return call.data.endsWith(addressWord(registry)) ? words(0, 0, 0) : words(40, 0, 5);
    }
    if (call.data.startsWith("0xc815641c")) return words(poolPrice, 3, 0, 500);
    if (call.data.startsWith("0xfa6793d5")) return words(100);
    if (call.data.startsWith("0x6352211e")) return words(registry);
    if (call.data.startsWith("0x1efeed33")) return words(positionLiquidity);
    if (call.data.startsWith("0x7ba03aad")) return words(registry, router, 500, 10, 0, route.slice(0, 52) + "00000a00000000");
    simulation = call;
    return "0x";
  };
  const input = { bidder: registry, id: "1", cost: "50", marginBps: "1000", tokenId: "7", maxBond: "5", maxLockSeconds: "10" };
  const advice = await assessBid(rpc, registry, router, input, router);
  assert.equal(advice.price, "55");
  assert.equal(advice.lowestBid, "40");
  assert.equal(advice.recommendation, "BID");
  assert.equal(advice.pool.tick, 3);
  assert.equal(advice.transaction, undefined);
  assert.equal(simulation, undefined);
  const authorized = await assessBid(rpc, registry, router, { ...input, mode: "AUTHORIZE" });
  assert.ok(authorized.transaction.data.endsWith(addressWord(router)));
  assert.deepEqual(simulation, { from: registry, ...authorized.transaction });
  positionLiquidity = 99;
  const held = await assessBid(rpc, registry, router, { ...input, maxBond: "4", mode: "AUTHORIZE" });
  assert.deepEqual(held.blockers, ["bond_exceeds_limit", "position_liquidity_too_low"]);
  assert.equal(held.transaction, undefined);
  poolPrice = 0n;
  const uninitialized = await assessBid(rpc, registry, router, { ...input, mode: "AUTHORIZE" }, router);
  assert.ok(uninitialized.blockers.includes("pool_not_initialized"));
  assert.equal(uninitialized.transaction, undefined);
});

test("worker persists finalized events, retries signed webhooks and serves dashboard state", { timeout: 18_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "depthcommit-"));
  const children = [];
  const notifications = [];
  const policyLog = {
    address: registry, blockNumber: "0xa", blockHash: route, transactionHash: tx, logIndex: "0x0",
    topics: ["0xf8178fd09779e8646e584430487d14ecee047ab8091dacde3ec1a00b35b3dee9", route],
    data: words(1, 1),
  };
  const swapLog = {
    address: router, blockNumber: "0xa", blockHash: route, transactionHash: tx, logIndex: "0x1",
    topics: ["0x67054d8dde28341129dd15e2a934951dbab84356c01d50e85cbba07615a13cd8", route, "0x" + addressWord(registry)],
    data: words(10, 12),
  };

  const bidLog = {
    address: auction, blockNumber: "0xa", blockHash: route, transactionHash: tx, logIndex: "0x2",
    topics: ["0x0e54eff26401bf69b81b26f60bd85ef47f5d85275c1d268d84f68d6897431c47",
      "0x" + word(1), "0x" + addressWord(registry)],
    data: words(50),
  };

  const upstream = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/webhook") {
      notifications.push({ headers: request.headers, body });
      response.writeHead(notifications.length === 1 ? 503 : 204).end();
      return;
    }
    if (request.url === "/v1/chat/completions") {
      const input = JSON.parse(body);
      if (request.headers.authorization !== "Bearer advice-test-key" || input.model !== "test-model") {
        response.writeHead(400).end();
        return;
      }
      const requestFacts = JSON.parse(input.messages[1].content);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: requestFacts.allowed[0] } }],
      }));
      return;
    }
    const { id, method, params } = JSON.parse(body);
    let result;
    if (method === "eth_chainId") result = "0x7a69";
    if (method === "eth_getBlockByNumber") result = { number: "0xa", hash: route };
    if (method === "eth_getLogs") result = [policyLog, policyLog, swapLog, bidLog];
    if (method === "eth_getTransactionReceipt") result = { status: "0x1", logs: [swapLog] };
    if (method === "eth_call") {
      const selector = params[0].data.slice(0, 10);
      if (selector === "0x5a6dc011") result = words(14);
      if (selector === "0xa3f685f9") result = words(router, 1, BigInt.asUintN(256, -10n), 10, 100, 1);
      if (selector === "0xe0b01bac") result = words(0, 100);
      if (selector === "0x7ceab3b1") result = words(registry);
      if (selector === "0xa23b5fb5") result = words(0);
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id, jsonrpc: "2.0", result }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const base = "http://127.0.0.1:" + upstream.address().port;
  const env = {
    ...process.env, RPC_URL: base, STATE_PATH: join(directory, "state.json"), REGISTRY_ADDRESS: registry,
    ADVISE_BASE_URL: base + "/v1", ADVISE_API_KEY: "advice-test-key", ADVISE_MODEL: "test-model",
    ROUTER_ADDRESS: router, AUCTION_ADDRESS: auction, ROUTE_IDS: "", START_BLOCK: "10", WEBHOOK_URL: base + "/webhook",
    WEBHOOK_SECRET: "test-secret", WEBHOOK_ADMIN_TOKEN: "local-admin", WEBHOOK_ALLOWED_HOSTS: "alerts.example.test", DISCORD_WEBHOOK_URL: "", TELEGRAM_BOT_TOKEN: "", HOST: "127.0.0.1", PORT: "0",
  };
  const start = (file) => {
    const child = spawn(process.execPath, [file], { env, stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    return child;
  };
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill();
      await once(child, "exit");
    }
    upstream.closeAllConnections();
    await new Promise((done) => upstream.close(done));
    await rm(directory, { recursive: true });
  });

  const [line] = await once(start("apps/api/server.js").stdout, "data");
  const api = "http://127.0.0.1:" + /port: (\d+)/.exec(String(line))[1];
  start("apps/workers/src/index.js");
  let state;
  for (let attempt = 0; attempt < 70; attempt += 1) {
    state = await (await fetch(api + "/api/state")).json();
    if (notifications.length === 4 && state.pendingNotifications === 0) break;
    await delay(100);
  }
  assert.equal(state.nextBlock, 11);
  assert.deepEqual(state.events.map(({ type }) => type), ["PolicyUpdated", "SwapExecuted", "BidPlaced"]);
  assert.equal(state.routes[route].status, "commitment-unavailable");
  assert.equal(state.pendingNotifications, 0);
  assert.equal(notifications.length, 4);
  const ids = notifications.map(({ headers }) => headers["idempotency-key"]);
  assert.deepEqual(ids, [state.events[0].id, state.events[2].id, "0x7a69:" + route + ":10:risk", state.events[0].id]);

  for (const { headers, body } of notifications) {
    assert.equal(headers["idempotency-key"], JSON.parse(body).id);
    const digest = createHmac("sha256", env.WEBHOOK_SECRET)
      .update(headers["x-depthcommit-timestamp"] + "." + body).digest("hex");
    assert.equal(headers["x-depthcommit-signature"], "sha256=" + digest);
  }

  const quote = await (await fetch(api + "/api/quote?" + new URLSearchParams({
    route, trader: registry, version: "1", amountIn: "10", minOut: "10", deadline: "100",
  }))).json();
  assert.deepEqual(quote, { block: 10, amountOut: "14" });
  const routing = await (await fetch(api + "/api/routing?" + new URLSearchParams({
    route, trader: registry, version: "1", amountIn: "10", minOut: "10", deadline: "100",
  }))).json();
  assert.deepEqual(routing, { mode: "ADVISE", decision: "ALLOW", block: 10, amountOut: "14", reason: "simulation_succeeded" });
  const auctions = await (await fetch(api + "/api/auctions")).json();
  assert.deepEqual(auctions[0].bids, [{ bidder: registry, price: "50" }]);
  assert.equal(JSON.parse(notifications[1].body).type, "BidPlaced");
  const deliveries = await (await fetch(api + "/api/webhooks")).json();
  assert.equal(deliveries.channels.webhook, true);
  assert.deepEqual(deliveries.deliveries.map(({ status }) => status), ["delivered", "delivered", "delivered", "retrying"]);
  const denied = await fetch(api + "/api/migrations/plan?" + new URLSearchParams({
    route, executor: router, minTick: "-10", maxTick: "10", minLiquidity: "100", mode: "AUTHORIZE",
  }));
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).data, undefined);
  const advice = await (await fetch(api + "/api/migrations/plan?" + new URLSearchParams({
    route, executor: router, minTick: "-10", maxTick: "10", minLiquidity: "100",
  }))).json();
  assert.equal(advice.mode, "ADVISE");
  assert.equal(advice.data, undefined);

  const advise = (input) => fetch(api + "/api/advise", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  const helper = await (await advise({ action: "lookup" })).json();
  assert.equal(helper.mode, "ADVISE");
  assert.equal(helper.action, "lookup");
  assert.equal(helper.facts.chainId, "0x7a69");
  assert.equal(helper.data, undefined);
  assert.equal((await advise({ action: "send" })).status, 400);
  assert.equal((await advise({ action: "lookup", mode: "AUTHORIZE" })).status, 400);

  const edit = (body, token) => fetch(api + "/api/webhooks", {
    method: "PUT", headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
  const managed = { enabled: true, url: "https://alerts.example.test/callback?key=private", secret: "a-long-test-secret" };
  assert.equal((await edit(managed, "wrong")).status, 401);
  assert.equal((await edit({ ...managed, url: "https://127.0.0.1/" }, "local-admin")).status, 400);
  assert.equal((await edit(managed, "local-admin")).status, 200);
  const publicSettings = await (await fetch(api + "/api/webhooks")).text();
  assert.equal(JSON.parse(publicSettings).hostname, "alerts.example.test");
  assert.doesNotMatch(publicSettings, /callback|private|a-long-test-secret/);
  assert.equal((await edit({ enabled: false }, "local-admin")).status, 200);
  assert.equal(JSON.parse(await (await fetch(api + "/api/webhooks")).text()).channels.webhook, false);

  const [comparison] = await (await fetch(api + "/api/benchmark?" + new URLSearchParams({
    tx, route, quoted: quote.amountOut,
  }))).json();
  assert.equal(comparison.difference, "-2");
  assert.match(await (await fetch(api)).text(), /Route health/);
});

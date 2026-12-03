import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decodeEvent } from "../packages/protocol/events.js";
import { createRpc, hash } from "../packages/sdk/index.js";
import { checkDashboard } from "./check-dashboard.js";

const tx = hash(process.argv[2]);
const manifest = JSON.parse(await readFile(new URL("../deployments/sepolia.json", import.meta.url), "utf8"));
const rpcUrl = process.env.RPC_URL ?? manifest.rpc;
const rpc = createRpc(rpcUrl);
const chain = await rpc("eth_chainId");
assert.equal(Number(chain), manifest.chainId);
const receipt = await rpc("eth_getTransactionReceipt", [tx]);
assert.equal(receipt?.status, "0x1");
const auction = manifest.contracts.LiquidityAuction.address;
const bid = receipt.logs.map((log) => decodeEvent(log, chain))
  .find((event) => event?.type === "BidPlaced" && event.address === auction);
assert.ok(bid, "BidPlaced missing from auction receipt");

const awaitFinality = process.argv.includes("--wait");
const deadline = Date.now() + 25 * 60_000;
let finalized;
do {
  finalized = Number((await rpc("eth_getBlockByNumber", ["finalized", false])).number);
  if (finalized >= bid.block) break;
  if (!awaitFinality || Date.now() >= deadline) throw new Error("Bid is waiting for finality at block " + bid.block);
  await delay(24_000);
} while (true);
console.log("Bid finalized at Sepolia block", finalized);

const folder = await mkdtemp(join(tmpdir(), "depthcommit-bid-"));
const secret = randomBytes(32).toString("hex");
const received = [];
const callback = createServer(async (request, response) => {
  try {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/webhook");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const stamp = request.headers["x-depthcommit-timestamp"];
    assert.ok(/^\d+$/.test(stamp));
    assert.ok(Math.abs(Date.now() / 1000 - Number(stamp)) < 120);
    const signature = request.headers["x-depthcommit-signature"] ?? "";
    assert.match(signature, /^sha256=[a-f0-9]{64}$/);
    const digest = createHmac("sha256", secret).update(stamp + ".").update(body).digest();
    assert.ok(timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex")));
    const event = JSON.parse(body);
    assert.equal(request.headers["idempotency-key"], event.id);
    received.push(event);
    response.writeHead(204).end();
  } catch {
    response.writeHead(400).end();
  }
});
const children = [];

try {
  callback.listen(0, "127.0.0.1");
  await once(callback, "listening");
  const env = {
    ...process.env, RPC_URL: rpcUrl, HOST: "127.0.0.1", PORT: "0", START_BLOCK: String(bid.block),
    STATE_PATH: join(folder, "state.json"), REGISTRY_ADDRESS: manifest.contracts.MigrationRegistry.address,
    ROUTER_ADDRESS: manifest.contracts.DepthCommitRouter.address, AUCTION_ADDRESS: auction, ROUTE_IDS: "",
    WEBHOOK_URL: "http://127.0.0.1:" + callback.address().port + "/webhook", WEBHOOK_SECRET: secret,
    DISCORD_WEBHOOK_URL: "", TELEGRAM_BOT_TOKEN: "", WEBHOOK_ADMIN_TOKEN: "",
  };
  function launch(entry) {
    const child = spawn(process.execPath, [entry], { env, cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    return child;
  }
  const api = launch("apps/api/server.js");
  const listening = new Promise((resolve, reject) => {
    api.stdout.on("data", (chunk) => {
      const match = /port: (\d+)/.exec(String(chunk));
      if (match) resolve("http://127.0.0.1:" + match[1]);
    });
    api.once("exit", (code) => reject(new Error("Dashboard stopped with exit " + code)));
  });
  const base = await Promise.race([listening, delay(5000, null, { ref: false }).then(() => {
    throw new Error("Dashboard did not start");
  })]);
  launch("apps/workers/src/index.js");
  let evidence;
  for (let attempt = 0; attempt < 75; attempt += 1) {
    const [state, auctions, notifications] = await Promise.all(["state", "auctions", "webhooks"].map(async (endpoint) => {
      const result = await fetch(base + "/api/" + endpoint, { signal: AbortSignal.timeout(2000) });
      assert.ok(result.ok);
      return result.json();
    }));
    const indexed = state.events.find(({ id }) => id === bid.id);
    const summary = auctions.find(({ id }) => id === bid.details.id);
    const delivery = notifications.deliveries.find(({ id, status }) => id === "webhook:" + bid.id && status === "delivered");
    if (indexed && delivery) {
      assert.deepEqual(indexed, bid);
      assert.ok(summary?.bids.some(({ bidder, price }) => bidder === bid.details.bidder && price === bid.details.price));
      assert.deepEqual(received.filter(({ id }) => id === bid.id), [bid]);
      evidence = { transaction: tx, block: bid.block, finalizedBlock: finalized, ...bid.details,
        indexed: true, webhook: { receiver: "loopback", hmacVerified: true, deliveries: 1 } };
      break;
    }
    await delay(400);
  }
  assert.ok(evidence, "Bid or signed webhook not observed");
  if (process.argv.includes("--browser")) {
    await checkDashboard(base, join(folder, "chrome"), [tx]);
    evidence.browserVerified = true;
  }
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await Promise.all(children.map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, "exit");
  }));
  callback.closeAllConnections();
  await new Promise((resolve) => callback.close(resolve));
  await rm(folder, { recursive: true });
}

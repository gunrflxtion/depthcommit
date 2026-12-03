import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { word } from "../../packages/sdk/index.js";

test("MCP hosts AUTHORIZE and requires app confirmation capability", async () => {
  const child = spawn(process.execPath, ["apps/mcp/server.js"], { stdio: ["pipe", "pipe", "inherit"] });
  const output = [];
  const uri = "depthcommit://skills/depthcommit";
  child.stdout.on("data", (chunk) => output.push(chunk.toString()));
  const messages = [
    ["initialize", { protocolVersion: "2025-11-25" }],
    ["tools/list", {}],
    ["tools/call", { name: "depthcommit_status" }],
    ["tools/call", { name: "depthcommit_authorize_bid", arguments: {} }],
    ["tools/call", { name: "eth_sendRawTransaction" }],
    ["resources/list", {}],
    ["resources/read", { uri }],
    ["resources/read", { uri: "file:///etc/passwd" }],
  ];
  child.stdin.end(messages.map(([method, params], id) => JSON.stringify({ jsonrpc: "2.0", id, method, params })).join("\n") + "\n");
  assert.equal((await once(child, "close"))[0], 0);
  const results = new Map(output.join("").trim().split("\n").map((line) => {
    const { id, result, error } = JSON.parse(line);
    return [id, result ?? error];
  }));
  assert.equal(results.get(0).protocolVersion, "2025-11-25");
  assert.deepEqual(results.get(1).tools.map(({ name }) => name), [
    "depthcommit_status", "depthcommit_auction_status", "depthcommit_authorize_bid", "depthcommit_authorize_auction",
  ]);
  assert.equal(JSON.parse(results.get(2).content[0].text).mode, "AUTHORIZE");
  assert.match(results.get(3).content[0].text, /human confirmation/);
  assert.equal(results.get(4).isError, true);
  assert.deepEqual(results.get(0).capabilities.resources, {});
  assert.deepEqual(results.get(5).resources.map((resource) => resource.uri), [uri]);
  const text = await readFile(new URL("../../.agents/skills/depthcommit/SKILL.md", import.meta.url), "utf8");
  assert.deepEqual(results.get(6).contents, [{ uri, mimeType: "text/markdown", text }]);
  assert.equal(results.get(7).code, -32002);
});

test("external agent app withholds the wallet transaction until human confirmation", { timeout: 10_000 }, async (t) => {
  const sender = "0x" + "12".repeat(20);
  const methods = [];
  const rpc = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { method, id, params } = JSON.parse(Buffer.concat(chunks));
    methods.push(method);
    let result;
    if (method === "eth_chainId") result = "0xaa36a7";
    if (method === "eth_getBlockByNumber") result = { number: "0x10", timestamp: "0x10" };
    if (method === "eth_call") result = params[0].data.startsWith("0x78bd7935")
      ? "0x" + Array.from({ length: 13 }, (_, index) => word(index === 9 ? 1 : 0)).join("") : "0x";
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  rpc.listen(0, "127.0.0.1");
  await once(rpc, "listening");
  const app = spawn(process.execPath, ["apps/agent/server.js"], {
    env: { ...process.env, AGENT_PORT: "0", RPC_URL: "http://127.0.0.1:" + rpc.address().port },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      app.kill();
      await once(app, "exit");
    }
    rpc.closeAllConnections();
    await new Promise((done) => rpc.close(done));
  });
  const [line] = await once(app.stdout, "data");
  const base = /http:\/\/127\.0\.0\.1:\d+/.exec(String(line))[0];
  const read = async () => (await fetch(base + "/api/review")).json();
  const post = (path, body, origin = base) => fetch(base + "/api/" + path, {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body),
  });
  const until = async (predicate) => {
    for (let i = 0; i < 50; i += 1) {
      const result = await read();
      if (predicate(result)) return result;
      await delay(50);
    }
    assert.fail("Agent state timed out");
  };
  await until(({ ready }) => ready);
  const page = await fetch(base + "/?id=2&tokenId=42822&operation=advance&sender=" + sender);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /DepthCommit Agent/);
  const wallet = await fetch(base + "/wallet.js?v=2");
  assert.equal(wallet.status, 200);
  assert.equal(wallet.headers.get("cache-control"), "no-store");
  const snapshot = await (await fetch(base + "/api/auction-status?id=2")).json();
  assert.equal(snapshot.auctionId, "2");
  assert.equal(snapshot.stage, "bidding");
  const request = {
    tool: "depthcommit_authorize_auction", fields: { id: "2", tokenId: "42822", bidder: sender, operation: "approve" },
  };
  assert.equal((await post("plan", request, "http://foreign.example")).status, 403);
  assert.equal((await post("plan", request)).status, 202);
  const pending = await until(({ review }) => review);
  assert.match(pending.review.message, /Transaction fingerprint/);
  assert.equal(pending.result, undefined);
  assert.equal((await post("confirm", { id: "wrong", confirm: true })).status, 409);
  assert.equal((await post("confirm", { id: pending.review.id, confirm: false })).status, 202);
  const declined = await until(({ error }) => error);
  assert.equal(declined.result, undefined);
  assert.match(declined.error, /declined/);
  assert.equal((await post("plan", request)).status, 202);
  const second = await until(({ review }) => review);
  assert.equal((await post("confirm", { id: second.review.id, confirm: true })).status, 202);
  const approved = await until(({ result }) => result);
  assert.equal(approved.result.confirmed, true);
  assert.equal(approved.result.transaction.from, sender);
  assert.ok(approved.result.transaction.data.startsWith("0x095ea7b3"));
  assert.ok(methods.every((method) => ["eth_chainId", "eth_getBlockByNumber", "eth_call"].includes(method)));
});

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { address, createRpc } from "../../packages/sdk/index.js";
import { formatAdvice } from "../../packages/protocol/advice-summary.js";
import { queueTelegramAdvice, telegramDestination } from "../../packages/storage/telegram-outbox.js";
import { readState } from "../../packages/storage/index.js";

import { planMigration } from "./src/routes/migrations/index.js";
import { listAuctions } from "./src/routes/auctions/index.js";
import { quote, benchmark, decide } from "./src/routes/routing/index.js";
import { webhookPath } from "../../packages/storage/webhook.js";
import { webhookStatus, updateWebhook } from "./src/routes/webhooks/index.js";

import { supportReply } from "./src/routes/advice/support.js";
import { advise } from "./src/routes/advice/index.js";

const env = process.env;
const statePath = env.STATE_PATH ?? ".depthcommit/state.json";
const rpc = env.RPC_URL && createRpc(env.RPC_URL);
const registry = env.REGISTRY_ADDRESS && address(env.REGISTRY_ADDRESS);
const router = env.ROUTER_ADDRESS && address(env.ROUTER_ADDRESS);
const auction = env.AUCTION_ADDRESS && address(env.AUCTION_ADDRESS);
const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/dashboard.js", ["dashboard.js", "text/javascript; charset=utf-8"]],
  ["/dashboard.css", ["dashboard.css", "text/css; charset=utf-8"]],
]);
for (const path of ["table.js", "features/migrations/index.js", "features/auctions/index.js",
  "features/execution/index.js", "features/notifications/index.js",
  "features/advice-chat/index.js", "features/advice-chat/request.js"]) {
  files.set("/src/" + path, ["src/" + path, "text/javascript; charset=utf-8"]);
}

function send(response, status, data) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(data));
}

function parameters(url, parse) {
  try {
    return parse((field) => url.searchParams.get(field));
  } catch (error) {
    error.status = 400;
    throw error;
  }
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    if (request.method === "POST" && ["/api/advise", "/api/support"].includes(url.pathname)) {
      if (request.headers["content-type"] !== "application/json") return send(response, 415, { error: "JSON required" });
      const origin = request.headers.origin;
      if (origin && origin !== "http://" + request.headers.host && origin !== "https://" + request.headers.host) {
        return send(response, 403, { error: "Origin mismatch" });
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 4096) return send(response, 413, { error: "Request too large" });
        chunks.push(chunk);
      }
      const input = parameters(url, () => JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (!input || typeof input !== "object" || Object.hasOwn(input, "mode")) {
        return send(response, 400, { error: "Use a predefined ADVISE action" });
      }
      if (url.pathname === "/api/support") {
        const message = await supportReply(input, { env, readState: () => readState(statePath) });
        return send(response, 200, { mode: "ADVISE", message });
      }
      const fields = ["bidder", "id", "cost", "marginBps", "tokenId", "maxBond", "maxLockSeconds"];
      const values = Object.fromEntries(fields.map((field) => [field, input[field]]));
      const result = await advise(input.action, values, { env, rpc, auction, readState: () => readState(statePath) });
      const summary = formatAdvice(result);
      let telegram = "disabled";
      if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
        try {
          await queueTelegramAdvice(statePath, telegramDestination(env.TELEGRAM_CHAT_ID), { action: result.action, summary });
          telegram = "queued";
        } catch {
          telegram = "queue_unavailable";
        }
      }
      return send(response, 200, { ...result, summary, telegram });
    }
    if (request.method === "PUT" && url.pathname === "/api/webhooks") {
      const [status, result] = await updateWebhook(request, env, webhookPath(statePath));
      return send(response, status, result);
    }
    if (url.searchParams.has("mode") && url.searchParams.get("mode") !== "ADVISE") {
      return send(response, 403, { error: "AUTHORIZE is available through the external agent app over MCP" });
    }
    if (request.method !== "GET") return send(response, 405, { error: "GET required" });
    const file = files.get(url.pathname);
    if (file) {
      const [name, type] = file;
      const contents = await readFile(new URL("../dashboard/" + name, import.meta.url));
      response.writeHead(200, {
        "content-type": type,
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        "x-content-type-options": "nosniff",
      });
      return response.end(contents);
    }
    if (url.pathname === "/api/state") {
      const { chainId, nextBlock, events, routes, pending } = await readState(statePath);
      return send(response, 200, { chainId, nextBlock, events, routes, pendingNotifications: pending.length });
    }
    if (url.pathname === "/api/quote" && rpc && router) return send(response, 200, await quote(rpc, router, url, parameters));
    if (url.pathname === "/api/benchmark" && rpc && router) {
      const results = await benchmark(rpc, router, url, parameters);
      return results?.length ? send(response, 200, results) : send(response, 404, { error: "Swap receipt unavailable" });
    }
    if (url.pathname === "/api/migrations") {
      return send(response, 200, Object.values((await readState(statePath)).routes));
    }
    if (url.pathname === "/api/migrations/plan" && registry) {
      return send(response, 200, parameters(url, (get) => planMigration(registry, get)));
    }
    if (url.pathname === "/api/auctions" && auction) {
      return send(response, 200, listAuctions((await readState(statePath)).events, auction));
    }
    if (url.pathname === "/api/routing" && rpc && router) {
      return send(response, 200, await decide(rpc, router, url, parameters));
    }
    if (url.pathname === "/api/webhooks") {
      return send(response, 200, await webhookStatus(await readState(statePath), env, webhookPath(statePath)));
    }
    return send(response, 404, { error: "Endpoint unavailable" });
  } catch (error) {
    return send(response, error.status ?? 502, { error: error.status ? error.message : "Data unavailable" });
  }
});

server.listen(Number(env.PORT ?? 8787), env.HOST ?? "127.0.0.1", () => {
  console.log("DepthCommit listening on", server.address());
});

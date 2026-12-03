import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const child = spawn(process.execPath, ["apps/mcp/server.js"], {
  cwd: new URL("../../", import.meta.url), stdio: ["pipe", "pipe", "inherit"],
});
let ready = false;
let sequence = 1;
let job;
let review;
const reads = new Map();
const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
send({ id: sequence, method: "initialize", params: {
  protocolVersion: "2025-11-25", capabilities: { elicitation: { form: {} } },
  clientInfo: { name: "DepthCommit agent app", version: "1.0.0" },
} });
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === 1 && message.result) {
    ready = true;
    send({ method: "notifications/initialized" });
  } else if (reads.has(message.id)) {
    reads.get(message.id)(message.result);
  } else if (job && message.method === "elicitation/create") {
    review = { id: message.id, message: message.params.message };
  } else if (job && message.id === job.id) {
    review = null;
    const text = message.result?.content?.[0]?.text;
    if (message.error || message.result?.isError || !text) job.error = text ?? "MCP request failed";
    else job.result = JSON.parse(text);
  }
});
child.on("exit", () => {
  ready = false;
  review = null;
  if (job && !job.result) job.error = "MCP server stopped";
});

function json(response, status, value) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

async function body(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function auctionStatus(id) {
  const requestId = ++sequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reads.delete(requestId);
      reject(new Error("Auction status timed out"));
    }, 10_000);
    reads.set(requestId, (response) => {
      clearTimeout(timeout);
      reads.delete(requestId);
      if (!response || response.isError) {
        reject(new Error(response?.content?.[0]?.text ?? "Auction status unavailable"));
        return;
      }
      try {
        resolve(JSON.parse(response.content[0].text));
      } catch (error) {
        reject(error);
      }
    });
    send({ id: requestId, method: "tools/call", params: { name: "depthcommit_auction_status", arguments: { id } } });
  });
}

const server = createServer(async (request, response) => {
  const host = "127.0.0.1:" + server.address().port;
  const origin = "http://" + host;
  const allowedOrigin = process.env.AGENT_PUBLIC_ORIGIN ?? origin;
  if (request.headers.host !== host) return json(response, 403, { error: "Use " + origin });
  try {
    const assetPath = request.url.split("?", 1)[0];
    if (request.method === "GET" && (assetPath === "/" || assetPath === "/wallet.js")) {
      const script = assetPath === "/wallet.js";
      const file = await readFile(new URL(script ? "wallet.js" : "index.html", import.meta.url));
      response.writeHead(200, {
        "content-type": script ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        "x-content-type-options": "nosniff",
      });
      return response.end(file);
    }
    const statusPath = /^\/api\/auction-status\?id=(\d{1,30})$/.exec(request.url);
    if (request.method === "GET" && statusPath) {
      if (!ready) return json(response, 503, { error: "MCP is not ready" });
      return json(response, 200, await auctionStatus(statusPath[1]));
    }
    if (request.method === "GET" && request.url === "/api/review") {
      return json(response, 200, { ready, jobId: job?.id, review, result: job?.result, error: job?.error });
    }
    if (request.method !== "POST" || request.headers.origin !== allowedOrigin
        || request.headers["content-type"] !== "application/json") {
      return json(response, 403, { error: "Use the local agent app" });
    }
    const input = await body(request);
    if (request.url === "/api/plan") {
      if (!ready || (job && !job.result && !job.error)) return json(response, 409, { error: "Agent is busy" });
      if (!["depthcommit_authorize_bid", "depthcommit_authorize_auction"].includes(input.tool)) {
        return json(response, 400, { error: "Unknown action" });
      }
      job = { id: ++sequence };
      review = null;
      send({ id: job.id, method: "tools/call", params: { name: input.tool, arguments: input.fields } });
      return json(response, 202, { jobId: job.id });
    }
    if (request.url === "/api/confirm" && review && input.id === review.id && typeof input.confirm === "boolean") {
      send({ id: review.id, result: input.confirm ? { action: "accept", content: { confirm: true } } : { action: "decline" } });
      review = null;
      return json(response, 202, {});
    }
    return json(response, 409, { error: "Review expired or already handled" });
  } catch (error) {
    if (request.method === "GET") return json(response, 502, { error: error.message });
    return json(response, 400, { error: "Invalid agent request" });
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  child.kill();
  server.close();
});
server.listen(Number(process.env.AGENT_PORT ?? 8790), "127.0.0.1", () => {
  console.log("DepthCommit agent app http://127.0.0.1:" + server.address().port);
});

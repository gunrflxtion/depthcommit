import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createSession } from "./server.js";

const token = process.env.MCP_TOKEN;
if (!token || token.length < 32) throw new Error("Set MCP_TOKEN");
const credential = Buffer.from("Bearer " + token);
const sessions = new Map();
const versions = new Set(["2025-06-18", "2025-11-25"]);

function reply(response, status, message, headers = {}) {
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json", ...headers });
  response.end(message ? JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }) : undefined);
}

function openSession() {
  const id = randomUUID();
  const streams = new Map();
  const session = createSession((message, relatedId) => {
    const response = streams.get(relatedId ?? message.id);
    if (!response?.writable) return;
    if (response.getHeader("content-type") === "application/json") {
      response.end(JSON.stringify({ jsonrpc: "2.0", ...message }));
    } else {
      response.write("event: message\ndata: " + JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n\n");
      if (relatedId === undefined) response.end();
    }
  });
  const dispose = () => {
    sessions.delete(id);
    clearTimeout(expiry);
    for (const response of streams.values()) response.end();
    void session.close();
  };
  const expiry = setTimeout(dispose, 30 * 60_000).unref();
  const entry = { id, streams, session, dispose, touch: () => expiry.refresh() };
  sessions.set(id, entry);
  return entry;
}

async function body(request) {
  let input = "";
  for await (const chunk of request.setEncoding("utf8")) {
    input += chunk;
    if (Buffer.byteLength(input) > 16384) throw new Error("Request too large");
  }
  return JSON.parse(input);
}

const server = createServer(async (request, response) => {
  if (request.url !== "/mcp") return reply(response, 404, "Unknown path");
  const { origin, authorization = "", "mcp-session-id": sessionId, "mcp-protocol-version": version } = request.headers;
  if (origin !== undefined && origin !== process.env.MCP_ORIGIN) return reply(response, 403, "Origin denied");
  const presented = Buffer.from(authorization);
  if (presented.length !== credential.length || !timingSafeEqual(presented, credential)) {
    return reply(response, 401, "Bearer token required", { "www-authenticate": "Bearer" });
  }
  if (version !== undefined && !versions.has(version)) return reply(response, 400, "Unsupported MCP version");
  if (sessionId && !sessions.has(sessionId)) return reply(response, 404, "Session expired");
  let entry = sessions.get(sessionId);
  if (request.method === "DELETE" && entry) {
    entry.dispose();
    return reply(response, 204);
  }
  if (request.method !== "POST") return reply(response, 405, "Method not allowed", { allow: "POST, DELETE" });
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    return reply(response, 415, "Expected application/json");
  }
  let message;
  try {
    message = await body(request);
  } catch {
    return reply(response, 400, "Invalid JSON");
  }
  if (message?.jsonrpc !== "2.0" || Array.isArray(message)
      || (message.id !== undefined && typeof message.id !== "number" && typeof message.id !== "string")) {
    return reply(response, 400, "Invalid JSON-RPC message");
  }
  const initialize = message.method === "initialize" && message.id !== undefined;
  if (initialize) {
    if (entry) return reply(response, 400, "Session already initialized");
    if (sessions.size >= 64) return reply(response, 503, "Session limit reached");
    entry = openSession();
  }
  if (!entry) return reply(response, 400, "Initialize first");
  entry.touch();
  if (message.id === undefined || message.method === undefined) {
    entry.session.handle(message);
    return reply(response, 202);
  }
  if (entry.streams.has(message.id)) return reply(response, 409, "Request already pending");
  if (entry.streams.size >= 16) return reply(response, 429, "Too many pending requests");
  const stream = message.method === "tools/call";
  response.setHeader("content-type", stream ? "text/event-stream" : "application/json");
  response.setHeader("cache-control", "no-store");
  if (initialize) response.setHeader("mcp-session-id", entry.id);
  entry.streams.set(message.id, response);
  response.on("close", () => {
    if (response.writableFinished) entry.streams.delete(message.id);
    else entry.dispose();
  });
  if (stream) response.flushHeaders();
  entry.session.handle(message);
});

server.listen(Number(process.env.MCP_PORT ?? 8791), "127.0.0.1");

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { address, createRpc, word } from "../../packages/sdk/index.js";
import { words } from "../../packages/protocol/events.js";
import { readState } from "../../packages/storage/index.js";
import { assessBid } from "../workers/src/lp-agent/lp-agent.js";

const env = process.env;
const manifest = JSON.parse(await readFile(new URL("../../deployments/sepolia.json", import.meta.url), "utf8"));
const rpc = createRpc(env.RPC_URL ?? manifest.rpc);
const auction = address(env.AUCTION_ADDRESS ?? manifest.contracts.LiquidityAuction.address);
const vault = address(env.VAULT_ADDRESS ?? manifest.contracts.CommitmentVault.address);
const positions = address(env.POSITION_MANAGER_ADDRESS ?? manifest.positionManager);
const stateView = address(env.V4_STATE_VIEW_ADDRESS ?? manifest.stateView);
const statePath = env.STATE_PATH ?? fileURLToPath(new URL("../../.depthcommit/sepolia.json", import.meta.url));
const bidFields = ["id", "bidder", "cost", "marginBps", "tokenId", "maxBond", "maxLockSeconds"];
const auctionFields = ["operation", "id", "bidder", "tokenId"];
const operations = ["approve", "advance", "activate", "complete", "release", "withdraw"];
const schema = (fields) => ({
  type: "object", properties: Object.fromEntries(fields.map((key) => [key, { type: "string" }])),
  required: fields, additionalProperties: false,
});
const tools = [
  {
    name: "depthcommit_status", description: "Read indexed DepthCommit routes and events in AUTHORIZE mode",
    inputSchema: schema([]), annotations: { readOnlyHint: true },
  },
  {
    name: "depthcommit_auction_status", description: "Read the auction stage and selection window directly from Sepolia",
    inputSchema: schema(["id"]), annotations: { readOnlyHint: true },
  },
  {
    name: "depthcommit_authorize_bid", description: "Simulate a bid and require confirmation in the agent app before returning the wallet transaction",
    inputSchema: schema(bidFields),
  },
  {
    name: "depthcommit_authorize_auction", description: "Review an existing auction action and confirm it in the agent app",
    inputSchema: { ...schema(auctionFields), properties: { ...schema(auctionFields).properties,
      operation: { type: "string", enum: operations } } },
  },
];

const revisions = new Set(["2025-06-18", "2025-11-25"]);
const skill = {
  uri: "depthcommit://skills/depthcommit",
  name: "depthcommit",
  title: "DepthCommit Skill",
  description: "Guidance for DepthCommit support, Sepolia verification, and transaction authorization.",
  mimeType: "text/markdown",
};
const skillPath = new URL("../../.agents/skills/depthcommit/SKILL.md", import.meta.url);
function validate(input, fields) {
  if (!input || Object.keys(input).length !== fields.length
      || !fields.every((key) => Object.hasOwn(input, key) && typeof input[key] === "string")) {
    throw new Error("Invalid tool arguments");
  }
}

async function auctionPlan(input) {
  const from = address(input.bidder);
  const id = word(input.id);
  const token = word(input.tokenId);
  const { operation } = input;
  if (!operations.includes(operation)) throw new Error("Unknown auction action");
  const head = await rpc("eth_getBlockByNumber", ["latest", false]);
  const read = (to, data) => rpc("eth_call", [{ to, data }, head.number]);
  const terms = words(await read(auction, "0x78bd7935" + id));
  const stage = Number(terms[9]);
  const bidder = "0x" + terms[11].slice(-40);
  if (operation === "advance" && (stage !== 1 || bidder !== from
      || BigInt(head.timestamp) < BigInt(terms[4]) || BigInt(head.timestamp) + BigInt(terms[5]) > BigInt(terms[6]))) {
    throw new Error("Auction is outside the winning bidder selection window");
  }
  if (operation === "activate" && (stage !== 2 || bidder !== from)) throw new Error("Sender is not the selected LP");
  if (operation === "complete" && stage !== 3) throw new Error("Auction has no active lock");
  if (operation === "release") {
    const [owner] = words(await read(vault, "0xf4dadc61" + token));
    if ("0x" + owner.slice(-40) !== from) throw new Error("Position is not locked for this sender");
  }
  if (operation === "withdraw") {
    const [credit] = words(await read(auction, "0xd5d44d80" + from.slice(2).padStart(64, "0")));
    if (!credit || BigInt(credit) === 0n) throw new Error("Sender has no auction credit");
  }
  const [to, data] = {
    approve: [positions, "0x095ea7b3" + vault.slice(2).padStart(64, "0") + token],
    advance: [auction, "0x71d6ddd6" + id],
    activate: [auction, "0x8ea8f83c" + id + token],
    complete: [auction, "0x971d852f" + id],
    release: [vault, "0x37bdc99b" + token],
    withdraw: [auction, "0x51cff8d9" + from.slice(2).padStart(64, "0")],
  }[operation];
  const transaction = { from, to, data, value: "0x0" };
  await rpc("eth_call", [transaction, head.number]);
  return { transaction, block: Number(head.number), summary: operation + " · auction #" + input.id + " · NFT #" + input.tokenId };
}

async function bidPlan(input) {
  const assessment = await assessBid(rpc, auction, positions, { ...input, mode: "AUTHORIZE" }, stateView);
  if (!assessment.transaction) throw new Error("Bid held: " + assessment.blockers.join(", "));
  return { ...assessment, summary: "Auction #" + input.id + " · bid " + assessment.price + " wei · bond "
    + assessment.bondAtRisk + " wei · NFT #" + input.tokenId };
}

function fingerprint(plan) {
  return createHash("sha256").update(JSON.stringify(plan.transaction)).digest("hex");
}

async function callTool({ name, arguments: input = {} }, confirm, formSupported) {
  if (name === "depthcommit_status") {
    validate(input, []);
    const { chainId, nextBlock, routes, events } = await readState(statePath);
    return { mode: "AUTHORIZE", chainId, nextBlock, routes, events: events.slice(-25) };
  }
  if (name === "depthcommit_auction_status") {
    validate(input, ["id"]);
    if (Number(await rpc("eth_chainId")) !== manifest.chainId) throw new Error("Expected Sepolia chain");
    const block = await rpc("eth_getBlockByNumber", ["latest", false]);
    const terms = words(await rpc("eth_call", [{ to: auction, data: "0x78bd7935" + word(input.id) }, block.number]));
    const stage = Number(terms[9]);
    const now = Number(block.timestamp);
    const bidEnd = Number(terms[4]);
    const latestSelectionTime = Number(terms[6]) - Number(terms[5]);
    return {
      mode: "AUTHORIZE", auctionId: input.id, block: Number(block.number), now, bidEnd, latestSelectionTime,
      stage: ["unknown", "bidding", "awaiting position", "locked", "closed"][stage], deadline: Number(terms[12]),
      candidate: "0x" + terms[11].slice(-40), selectionOpen: stage === 1 && now >= bidEnd && now <= latestSelectionTime,
    };
  }
  const plan = name === "depthcommit_authorize_bid" ? bidPlan
    : name === "depthcommit_authorize_auction" ? auctionPlan : null;
  if (!plan) throw new Error("Unknown AUTHORIZE tool");
  if (!formSupported) throw new Error("This agent app must support human confirmation through MCP form elicitation");
  validate(input, plan === bidPlan ? bidFields : auctionFields);
  if (Number(await rpc("eth_chainId")) !== manifest.chainId) throw new Error("Expected Sepolia chain");
  const draft = await plan(input);
  const { from, to, value } = draft.transaction;
  const digest = fingerprint(draft);
  const approved = await confirm([
    "DepthCommit · Sepolia (" + manifest.chainId + ")", draft.summary,
    "Sender: " + from, "Contract: " + to, "Value: " + BigInt(value).toString() + " wei",
    "Transaction fingerprint: " + digest,
  ].join("\n"));
  if (!approved) throw new Error("Transaction was declined, cancelled, or timed out");

  const refreshed = await plan(input);
  if (fingerprint(refreshed) !== digest) throw new Error("Transaction changed after review; request a new confirmation");
  return { ...refreshed, mode: "AUTHORIZE", chainId: manifest.chainId, confirmed: true, fingerprint: digest };
}

export function createSession(send) {
  const pending = new Map();
  const active = new Set();
  let revision;
  let formSupported = false;
  let inputClosed = false;

  function confirm(message, requestId) {
    if (inputClosed) return Promise.resolve(false);
    const id = "review-" + randomUUID();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        resolve(false);
      }, 90_000);
      pending.set(id, (response) => {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(response?.action === "accept" && response.content?.confirm === true);
      });
      send({ id, method: "elicitation/create", params: {
        ...(revision === "2025-11-25" && { mode: "form" }), message,
        requestedSchema: { type: "object", properties: { confirm: {
          type: "boolean", title: "Approve this transaction for wallet signing", default: false,
        } }, required: ["confirm"] },
      } }, requestId);
    });
  }

  function handle(request) {
    const { id, method, params } = request ?? {};
    if (request?.jsonrpc === "2.0" && id !== undefined && !method && pending.has(id)) {
      pending.get(id)(request.result);
      return;
    }
    if (request?.jsonrpc !== "2.0" || typeof method !== "string") {
      send({ id: id ?? null, error: { code: -32600, message: "Invalid request" } });
    } else if (id === undefined) {
      return;
    } else if (method === "server/discover") {
      send({ id, error: { code: -32601, message: "Method not found" } });
    } else if (method === "initialize") {
      revision = revisions.has(params?.protocolVersion) ? params.protocolVersion : "2025-11-25";
      const capability = params?.capabilities?.elicitation;
      formSupported = Boolean(capability && typeof capability === "object" && !Array.isArray(capability)
        && (Object.hasOwn(capability, "form") || Object.keys(capability).length === 0));
      send({ id, result: { protocolVersion: revision, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "depthcommit", version: "2.0.0" } } });
    } else if (!revision) {
      send({ id, error: { code: -32002, message: "Initialize first" } });
    } else if (method === "ping" || method === "tools/list") {
      send({ id, result: method === "ping" ? {} : { tools } });
    } else if (method === "resources/list") {
      send({ id, result: { resources: [skill] } });
    } else if (method === "resources/templates/list") {
      send({ id, result: { resourceTemplates: [] } });
    } else if (method === "resources/read") {
      if (params?.uri !== skill.uri) {
        send({ id, error: { code: -32002, message: "Resource not found" } });
        return;
      }
      const { uri, mimeType } = skill;
      const operation = readFile(skillPath, "utf8").then(
        (text) => send({ id, result: { contents: [{ uri, mimeType, text }] } }),
        () => send({ id, error: { code: -32603, message: "DepthCommit skill unavailable" } }),
      );
      active.add(operation);
      operation.finally(() => active.delete(operation));
    } else if (method === "tools/call") {
      const operation = callTool(params ?? {}, (message) => confirm(message, id), formSupported).then(
        (value) => send({ id, result: { content: [{ type: "text", text: JSON.stringify(value) }] } }),
        (error) => send({ id, result: { isError: true, content: [{ type: "text", text: error.message }] } }),
      );
      active.add(operation);
      operation.finally(() => active.delete(operation));
    } else {
      send({ id, error: { code: -32601, message: "Method not found" } });
    }
  }

  return {
    handle,
    get revision() { return revision; },
    close() {
      inputClosed = true;
      for (const resolve of pending.values()) resolve(null);
      return Promise.allSettled(active);
    },
  };
}

async function runStdio() {
  const send = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n");
  const session = createSession(send);
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error" } });
      continue;
    }
    session.handle(request);
  }
  await session.close();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runStdio();

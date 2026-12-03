import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("agent UI hands the approved transaction to the connected Sepolia wallet", async () => {
  const source = await readFile(new URL("../../apps/agent/wallet.js", import.meta.url), "utf8");
  const sender = "0x" + "12".repeat(20);
  const transaction = { from: sender, to: "0x" + "34".repeat(20), data: "0x095ea7b3", value: "0x0" };
  const requests = [];
  const fields = new Map();
  const timers = [];
  let confirmed = false;
  let chain = "0xaa36a7";
  let plans = 0;
  let review = { id: "review-1", message: "Review transaction" };

  function node(selector) {
    if (!fields.has(selector)) {
      fields.set(selector, {
        handlers: {}, value: selector === "#operation" ? "approve" : "",
        addEventListener(event, handler) { this.handlers[event] = handler; },
        querySelector() { return node("submit"); },
      });
    }
    return fields.get(selector);
  }

  runInNewContext(source, {
    document: { querySelector: node },
    FormData: class {
      *[Symbol.iterator]() { yield ["id", "2"]; yield ["tokenId", "42822"]; }
    },
    setTimeout: (callback) => { timers.push(callback); },
    fetch: async (path, options) => {
      if (path === "/api/plan") {
        plans += 1;
        return { ok: true, json: async () => ({ jobId: 2 }) };
      }
      if (path === "/api/auction-status?id=2") return { ok: true, json: async () => ({
        auctionId: "2", stage: "bidding", now: 1796289420, bidEnd: 1796365776,
        latestSelectionTime: 1796369376, selectionOpen: false,
      }) };
      if (path === "/api/confirm") {
        assert.deepEqual(JSON.parse(options.body), { id: review.id, confirm: true });
        confirmed = true;
        review = null;
        return { ok: true, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ jobId: 2, review,
        result: confirmed ? { transaction, confirmed, chainId: 11155111 } : undefined }) };
    },
    window: { ethereum: { request: async ({ method, params }) => {
      requests.push(method);
      if (method === "eth_chainId") return chain;
      if (method === "eth_sendTransaction") {
        assert.ok(confirmed);
        assert.equal(params[0], transaction);
        return "0x" + "56".repeat(32);
      }
      return [sender];
    } } },
  });

  await node("#connect").handlers.click();
  await node("#plan").handlers.submit({ preventDefault() {} });
  await timers.shift()();
  assert.equal(requests.includes("eth_sendTransaction"), false);
  chain = "0x1";
  await node("#confirm").handlers.click();
  assert.equal(requests.includes("eth_sendTransaction"), false);
  assert.equal(confirmed, false);
  chain = "0xaa36a7";
  await node("#confirm").handlers.click();
  assert.equal(requests.filter((method) => method === "eth_sendTransaction").length, 1);
  assert.match(node("#status").textContent, /^Submitted: 0x/);

  review = { id: "review-2", message: "Review terminal transaction" };
  confirmed = false;
  node("#wallet-method").value = "terminal";
  node("#terminal-address").value = sender;
  await node("#plan").handlers.submit({ preventDefault() {} });
  await timers.shift()();
  const previousRequests = requests.length;
  await node("#confirm").handlers.click();
  assert.equal(requests.length, previousRequests);
  assert.equal(node("#terminal-handoff").hidden, false);
  assert.deepEqual(JSON.parse(node("#terminal-transaction").textContent), { chainId: 11155111, ...transaction });

  node("#operation").value = "advance";
  await node("#plan").handlers.submit({ preventDefault() {} });
  assert.match(node("#status").textContent, /Winner selection opens .* · Closes /);
  assert.equal(plans, 2);
  assert.equal(node("#prepare").disabled, false);
});

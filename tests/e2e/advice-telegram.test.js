import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chatRequest } from "../../apps/dashboard/src/features/advice-chat/request.js";
import { deliver, importTelegramAdvice, notificationTargets } from "../../apps/workers/src/notifications/index.js";
import { formatAdvice } from "../../packages/protocol/advice-summary.js";
import { emptyState } from "../../packages/storage/index.js";
import { queueTelegramAdvice } from "../../packages/storage/telegram-outbox.js";

test("optional chat maps only the four predefined actions", () => {
  assert.deepEqual(chatRequest("saran", {}), { action: "suggestion" });
  assert.deepEqual(chatRequest("Status", {}), { action: "lookup" });
  assert.deepEqual(chatRequest("review auction #2", {}), { action: "auction", id: "2" });
  const bid = Object.fromEntries(["id", "bidder", "cost", "marginBps", "tokenId", "maxBond", "maxLockSeconds"]
    .map((key) => [key, "1"]));
  assert.deepEqual(chatRequest("assess bid", { ...bid, mode: "AUTHORIZE" }), { action: "bid", ...bid });
  assert.throws(() => chatRequest("submit a transaction", {}), /Try guidance/);
  assert.throws(() => chatRequest("assess bid", {}), /Fill in/);
});

test("each ADVISE result enters the Telegram outbox and is imported once", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "depthcommit-advice-"));
  t.after(() => rm(folder, { recursive: true }));
  const path = join(folder, "state.json");
  const state = emptyState();
  const [target] = notificationTargets({ TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "42" });
  const facts = { chainId: "0xaa36a7", nextBlock: 42, routes: [{ status: "paused" }] };
  const inputs = {
    suggestion: facts, lookup: facts,
    bid: { recommendation: "BID", price: "50", bondAtRisk: "10", lockSeconds: "900", blockers: [], cautions: [] },
    auction: { id: "2", stage: 1, budgetWei: "100", bondWei: "10" },
  };
  for (const [action, data] of Object.entries(inputs)) {
    const summary = formatAdvice({ action, facts: data, guidance: "Review the current facts." });
    await queueTelegramAdvice(path, target.destination, { action, summary });
  }
  let persistence = 0;
  const persist = async () => { persistence += 1; };
  await importTelegramAdvice(path, state, { ...target, destination: "other" }, persist);
  assert.equal(state.pending.length, 0);
  await importTelegramAdvice(path, state, target, persist);
  await importTelegramAdvice(path, state, target, persist);
  assert.equal(persistence, 1);
  assert.deepEqual(state.pending.map((job) => job.event.details.action).sort(), ["auction", "bid", "lookup", "suggestion"]);
  const sent = [];
  for (const { event } of state.pending) {
    await deliver(target, event, 0, async (url, { body }) => {
      sent.push(JSON.parse(body));
      return { ok: true, json: async () => ({ ok: true }) };
    });
  }
  assert.ok(sent.every(({ chat_id, text }) => chat_id === "42" && text.startsWith("DepthCommit · ADVISE\n")));
  assert.ok(sent.some(({ text }) => text.includes("Proposed fee: 50 wei")));
  assert.ok(sent.some(({ text }) => text.includes("Auction #2 · Bidding")));
});

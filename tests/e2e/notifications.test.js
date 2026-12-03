import assert from "node:assert/strict";
import test from "node:test";
import { isPublicAddress } from "../../apps/workers/src/notifications/managed-fetch.js";
import { deliver, enqueue, notificationTargets, syncTelegram } from "../../apps/workers/src/notifications/index.js";

test("Discord and Telegram format alerts for the configured destinations", async () => {
  const targets = notificationTargets({
    DISCORD_WEBHOOK_URL: "https://discord.example.test/webhook",
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_CHAT_ID: "42",
  });
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, ...options, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const event = { id: "alert-1", type: "RouteRisk", details: { status: "outside-pool-policy" } };

  for (const target of targets) await deliver(target, event, 0, fakeFetch);

  const text = 'DepthCommit RouteRisk {"status":"outside-pool-policy"}';
  assert.deepEqual(calls.map(({ url, body }) => ({ url, body })), [
    { url: "https://discord.example.test/webhook", body: { content: text, allowed_mentions: { parse: [] } } },
    { url: "https://api.telegram.org/bottest-token/sendMessage", body: { chat_id: "42", text: "Route needs attention\nRoute: —\nStatus: outside pool policy" } },
  ]);
  assert.ok(calls.every(({ method, redirect }) => method === "POST" && redirect === "error"));
});


test("dashboard-managed webhook requests reject private and mapped addresses", () => {
  assert.equal(isPublicAddress({ address: "127.0.0.1", family: 4 }), false);
  assert.equal(isPublicAddress({ address: "169.254.169.254", family: 4 }), false);
  assert.equal(isPublicAddress({ address: "::ffff:127.0.0.1", family: 6 }), false);
  assert.equal(isPublicAddress({ address: "fd00::1", family: 6 }), false);
  assert.equal(isPublicAddress({ address: "1.1.1.1", family: 4 }), true);
});


test("Telegram sync queues the latest finalized alert once for a newly connected chat", async () => {
  const targets = notificationTargets({ TELEGRAM_BOT_TOKEN: "abc", TELEGRAM_CHAT_ID: "42" });
  const state = { events: [{ id: "old", type: "Opened" }, { id: "bid", type: "BidPlaced", details: { id: "2", price: "50" } },
    { id: "swap", type: "SwapExecuted" }], deliveries: [], pending: [], telegramSyncedDestination: null };
  let saves = 0;
  const persist = async () => { saves += 1; };
  await syncTelegram(state, targets, persist);
  await syncTelegram(JSON.parse(JSON.stringify(state)), targets, persist);
  assert.equal(saves, 1);
  assert.deepEqual(state.pending.map(({ event }) => event.id), ["bid"]);
  enqueue(state, { id: "new", type: "BidPlaced" }, targets);
  assert.deepEqual(state.pending.map(({ event }) => event.id), ["bid", "new"]);
  await assert.rejects(deliver(targets[0], state.events[1], 0, async () => ({
    ok: true, json: async () => ({ ok: false }),
  })), /Telegram did not accept/);
});

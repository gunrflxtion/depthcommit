import { createHmac } from "node:crypto";
import { telegramDestination, telegramOutbox } from "../../../../packages/storage/telegram-outbox.js";
import { activeWebhook } from "../../../../packages/storage/webhook.js";
import { formatTelegram } from "./telegram-text.js";
import { managedFetch } from "./managed-fetch.js";

const alertTypes = new Set(["BidPlaced", "Selected", "Defaulted", "Activated", "Closed", "PolicyUpdated"]);

export const isIndexedAlert = ({ type }) => alertTypes.has(type);

export function notificationTargets(env, managed = null) {
  const targets = [];
  const configured = activeWebhook(managed, env.WEBHOOK_ALLOWED_HOSTS);
  if (configured) targets.push({ id: "webhook", ...configured, managed: true });
  if (!managed && env.WEBHOOK_URL) {
    if (!env.WEBHOOK_SECRET) throw new Error("WEBHOOK_SECRET is required");
    targets.push({ id: "webhook", url: env.WEBHOOK_URL, secret: env.WEBHOOK_SECRET });
  }
  if (env.DISCORD_WEBHOOK_URL) targets.push({ id: "discord", url: env.DISCORD_WEBHOOK_URL });
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    targets.push({
      id: "telegram", url: "https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage",
      chatId: env.TELEGRAM_CHAT_ID,
      destination: telegramDestination(env.TELEGRAM_CHAT_ID),
    });
  }
  return targets;
}

export function enqueue(state, event, targets) {
  for (const target of targets) {
    const id = [target.id, target.destination, event.id].filter(Boolean).join(":");
    const alreadyDelivered = state.deliveries.some((job) => job.id === id && job.status === "delivered");
    if (!alreadyDelivered && !state.pending.some((job) => job.id === id)) {
      state.pending.push({ id, target: target.id, destination: target.destination, event, attempts: 0, due: 0 });
    }
  }
}

export async function syncTelegram(state, targets, persist) {
  const target = targets.find(({ id }) => id === "telegram");
  if (!target || state.telegramSyncedDestination === target.destination) return;
  const latest = state.events.findLast(isIndexedAlert);
  if (!latest) return;

  state.pending = state.pending.filter((job) => job.target !== "telegram" || job.destination === target.destination);
  enqueue(state, latest, [target]);
  state.telegramSyncedDestination = target.destination;
  await persist();
}

export async function importTelegramAdvice(statePath, state, target, persist) {
  if (!target) return;
  const entries = (await telegramOutbox(statePath, target.destination)).filter(({ destination }) => destination === target.destination);
  if (!entries.length) return;
  for (const { event } of entries) enqueue(state, event, [target]);
  await persist();
  await Promise.all(entries.map(({ remove }) => remove()));
}

export async function deliver(target, event, now = Date.now(), fetcher = target.managed ? managedFetch : fetch) {
  const headers = { "content-type": "application/json" };
  const text = "DepthCommit " + event.type + " " + JSON.stringify(event.details);
  let body;
  if (target.id === "webhook") {
    body = JSON.stringify(event);
    const timestamp = String(Math.floor(now / 1000));
    headers["idempotency-key"] = event.id;
    headers["x-depthcommit-timestamp"] = timestamp;
    headers["x-depthcommit-signature"] = "sha256=" + createHmac("sha256", target.secret)
      .update(timestamp + "." + body).digest("hex");
  } else if (target.id === "discord") {
    body = JSON.stringify({ content: text.slice(0, 2000), allowed_mentions: { parse: [] } });
  } else {
    body = JSON.stringify({ chat_id: target.chatId, text: (await formatTelegram(event, target.context)).slice(0, 4096) });
  }
  const response = await fetcher(target.url, {
    method: "POST", headers, body, signal: AbortSignal.timeout(8_000), redirect: "error",
  });
  if (!response.ok) throw new Error("Notification HTTP " + response.status);
  if (target.id === "telegram" && (await response.json()).ok !== true) {
    throw new Error("Telegram did not accept the message");
  }
}

export async function flush(state, targets, persist, now = Date.now(), accept = () => true) {
  const available = new Map(targets.map((target) => [target.id, target]));
  const due = state.pending.filter((job) => {
    const target = available.get(job.target);
    return target && target.destination === job.destination && job.due <= now && accept(job);
  }).slice(0, 20);
  for (const job of due) {
    const target = available.get(job.target);
    let status = "delivered";
    job.attempts += 1;
    try {
      await deliver(target, job.event, now);
      state.pending = state.pending.filter(({ id }) => id !== job.id);
    } catch {
      status = "retrying";
      job.due = now + Math.min(3_600_000, 1000 * 2 ** Math.min(job.attempts, 12));
    }
    state.deliveries.push({ id: job.id, target: job.target, event: job.event.type === "Advice" ? "ADVISE · " + job.event.details.action : job.event.type, block: job.event.block, status, attempt: job.attempts, at: now });
    state.deliveries = state.deliveries.slice(-100);
    await persist();
  }
}

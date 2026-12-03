import { createHash, timingSafeEqual } from "node:crypto";
import { activeWebhook, readWebhook, saveWebhook } from "../../../../../packages/storage/webhook.js";

function digest(value) {
  return createHash("sha256").update(value).digest();
}

export async function webhookStatus(state, env, configPath) {
  const managed = await readWebhook(configPath);
  const enabled = managed ? Boolean(activeWebhook(managed, env.WEBHOOK_ALLOWED_HOSTS)) : Boolean(env.WEBHOOK_URL && env.WEBHOOK_SECRET);
  return {
    channels: {
      webhook: enabled,
      discord: Boolean(env.DISCORD_WEBHOOK_URL),
      telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
    },
    editable: Boolean(env.WEBHOOK_ADMIN_TOKEN && env.WEBHOOK_ALLOWED_HOSTS),
    hostname: managed?.url ? new URL(managed.url).hostname : null,
    pending: state.pending.map(({ id, target, attempts, due }) => ({ id, target, attempts, due })),
    deliveries: state.deliveries.slice().reverse(),
  };
}

let writes = Promise.resolve();

export async function updateWebhook(request, env, path) {
  const token = env.WEBHOOK_ADMIN_TOKEN;
  if (!token || !env.WEBHOOK_ALLOWED_HOSTS) return [403, { error: "Webhook management disabled" }];
  const provided = request.headers.authorization ?? "";
  if (!timingSafeEqual(digest(provided), digest("Bearer " + token))) return [401, { error: "Invalid admin token" }];
  if (request.headers.origin && request.headers.origin !== "http://" + request.headers.host
      && request.headers.origin !== "https://" + request.headers.host) {
    return [403, { error: "Origin mismatch" }];
  }
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return [415, { error: "JSON required" }];
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 4096) return [413, { error: "Request too large" }];
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!input || typeof input !== "object") throw new Error("Invalid request");
    if ((input.url !== undefined && typeof input.url !== "string")
        || (input.secret !== undefined && typeof input.secret !== "string")) throw new Error("Invalid webhook fields");
    const update = writes.then(() => saveWebhook(path, input, env.WEBHOOK_ALLOWED_HOSTS));
    writes = update.catch(() => {});
    const { enabled, url } = await update;
    return [200, { enabled, hostname: url ? new URL(url).hostname : null }];
  } catch (error) {
    return [400, { error: error.code ? "Could not save webhook settings" : error.message }];
  }
}

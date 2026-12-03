import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { saveState } from "./index.js";

export const webhookPath = (statePath) => statePath + ".webhook.json";

export async function readWebhook(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function endpoint(value, allowedHosts) {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  const allowed = new Set((allowedHosts ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port
      || isIP(hostname.replace(/^\[|\]$/g, "")) || !allowed.has(hostname)) {
    throw new Error("Use HTTPS on an allowed webhook hostname");
  }
  return url.href;
}

export function activeWebhook(settings, allowedHosts) {
  if (!settings?.enabled) return null;
  try {
    return { url: endpoint(settings.url, allowedHosts), secret: settings.secret };
  } catch {
    return null;
  }
}

export async function saveWebhook(path, input, allowedHosts) {
  if (typeof input.enabled !== "boolean") throw new Error("Invalid webhook status");
  const current = await readWebhook(path);
  if (!input.enabled) {
    const disabled = { ...current, enabled: false };
    await saveState(path, disabled);
    return disabled;
  }
  const url = endpoint(input.url || current?.url, allowedHosts);
  const secret = input.secret || current?.secret;
  if (typeof secret !== "string" || secret.length < 16 || secret.length > 512) {
    throw new Error("Use a signing secret between 16 and 512 characters");
  }
  const next = { enabled: true, url, secret };
  await saveState(path, next);
  return next;
}

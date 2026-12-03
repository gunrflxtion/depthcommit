import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { readState, saveState } from "../../../../packages/storage/index.js";
import { supportReply } from "../../../api/src/routes/advice/support.js";
import { handleTelegramUpdate } from "./updates.js";

const env = process.env;
const path = env.STATE_PATH ?? ".depthcommit/sepolia.json";
const chatId = env.TELEGRAM_CHAT_ID;
const token = env.TELEGRAM_BOT_TOKEN;
if (!token || !chatId || !env.ADVISE_API_KEY || !env.ADVISE_MODEL) throw new Error("Telegram support is not configured");

async function telegram(method, payload, timeout) {
  try {
    const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      redirect: "error", signal: AbortSignal.timeout(timeout),
    });
    const body = await response.json();
    if (response.ok && body.ok) return body.result;
    throw new Error("Telegram HTTP " + response.status);
  } catch (error) {
    if (/^Telegram HTTP \d+$/.test(error.message)) throw error;
    throw new Error("Telegram network request failed");
  }
}

const statePath = path + ".telegram-support.json";
let state;
try {
  state = JSON.parse(await readFile(statePath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const now = Math.floor(Date.now() / 1000);
if (!state || state.chatId !== chatId) state = { chatId, offset: undefined, earliest: now - 60, history: [] };
await saveState(statePath, state);

let announced = false;
for (;;) {
  try {
    const updates = await telegram("getUpdates", { offset: state.offset, timeout: 20, limit: 20, allowed_updates: ["message"] }, 25_000);
    if (!announced) {
      console.log("Telegram support polling is active");
      announced = true;
    }
    for (const update of updates) {
      const history = await handleTelegramUpdate(update, {
        chatId, earliest: state.earliest, history: state.history,
        reply: (input) => supportReply(input, { env, readState: () => readState(path) }),
        send: (text) => telegram("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } }, 8000),
      });
      const next = { ...state, offset: update.update_id + 1, history };
      await saveState(statePath, next);
      state = next;
    }
  } catch (error) {
    console.error(error.message);
    await delay(5000);
  }
}

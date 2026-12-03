import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { saveState } from "./index.js";

const directory = (statePath, destination) => join(statePath + ".telegram-outbox", destination);
export const telegramDestination = (chatId) => createHash("sha256").update(String(chatId)).digest("hex");

export async function queueTelegramAdvice(statePath, destination, { action, summary }) {
  const id = randomUUID();
  await saveState(join(directory(statePath, destination), id + ".json"), {
    destination, event: { id: "advice:" + id, type: "Advice", details: { action, summary } },
  });
}

export async function telegramOutbox(statePath, destination) {
  const path = directory(statePath, destination);
  let entries;
  try {
    entries = await readdir(path);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = entries.filter((name) => /^[a-f0-9-]{36}\.json$/.test(name)).sort().slice(0, 20);
  return Promise.all(files.map(async (name) => {
    const file = join(path, name);
    return {
      ...JSON.parse(await readFile(file, "utf8")),
      remove: () => unlink(file),
    };
  }));
}

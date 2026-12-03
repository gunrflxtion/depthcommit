import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

const [source, destination] = process.argv.slice(2);
if (!source || !destination || source === destination) {
  throw new Error("Usage: node script/publish-mcp-state.js <indexer state> <MCP snapshot>");
}

const { chainId, nextBlock, routes, events } = JSON.parse(await readFile(source, "utf8"));
if (Number(chainId) !== 11155111 || !Number.isSafeInteger(nextBlock) || nextBlock < 1 || !routes || !Array.isArray(events)) {
  throw new Error("Expected finalized Sepolia indexer state");
}
const indexedEvents = events.filter(({ id, block, tx, type }) =>
  type !== "Advice" && Number.isSafeInteger(block) && block < nextBlock
  && /^0x[\da-f]{64}$/i.test(tx) && id?.startsWith(chainId + ":" + tx + ":")
).slice(-25).map(({ id, type, address, block, tx, details }) => ({ id, type, address, block, tx, details }));

const temporary = destination + "." + randomUUID();
try {
  await writeFile(temporary, JSON.stringify({ chainId, nextBlock, routes, events: indexedEvents }), { flag: "wx", mode: 0o644 });
  await rename(temporary, destination);
} finally {
  await rm(temporary, { force: true });
}

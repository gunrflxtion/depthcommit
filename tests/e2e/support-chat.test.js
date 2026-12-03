import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { supportReply } from "../../apps/api/src/routes/advice/support.js";
import { handleTelegramUpdate } from "../../apps/workers/src/telegram-support/updates.js";
import { emptyState } from "../../packages/storage/index.js";

test("support sends only safe context to the provider and rejects calldata output", async (t) => {
  const requests = [];
  let reply = "Vault custody keeps an LP position locked until the deadline.";
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => {
    provider.closeAllConnections();
    return new Promise((resolve) => provider.close(resolve));
  });
  const context = {
    env: { ADVISE_API_KEY: "test", ADVISE_MODEL: "test", ADVISE_BASE_URL: "http://127.0.0.1:" + provider.address().port },
    readState: async () => emptyState(),
  };
  assert.match(await supportReply({ message: "Who won the football match?" }, context), /DepthCommit/);
  assert.equal(requests.length, 0);
  assert.match(await supportReply({ message: "DepthCommit key nvapi-test-example" }, context), /Hapus/);
  assert.equal(requests.length, 0);
  assert.equal(await supportReply({ message: "How does the DepthCommit vault work?", history: [null] }, context), reply);
  assert.ok(requests[0].messages[0].content.includes("## Support chats"));
  assert.equal(requests[0].tools, undefined);
  reply = "Use cast send with this calldata";
  assert.match(await supportReply({ message: "How does an auction work?" }, context), /AUTHORIZE/);
});

test("Telegram support responds only to its configured private chat and keeps safe context", async () => {
  const answers = [];
  const settings = {
    chatId: "42", earliest: 10, history: [],
    reply: async ({ message }) => "Reply to " + message,
    send: async (answer) => answers.push(answer),
  };
  const update = (id, text, date = 11) => ({ message: { chat: { type: "private", id }, date, text } });
  await handleTelegramUpdate(update(17, "DepthCommit"), settings);
  await handleTelegramUpdate(update(42, "Old question", 9), settings);
  assert.equal(answers.length, 0);
  assert.deepEqual(await handleTelegramUpdate(update(42, "DepthCommit nvapi-example"), settings), []);
  assert.match(answers[0], /Hapus/);
  const history = await handleTelegramUpdate(update(42, "Apa itu vault?"), settings);
  assert.equal(answers[1], "Reply to Apa itu vault?");
  assert.deepEqual(history, [
    { role: "user", content: "Apa itu vault?" },
    { role: "assistant", content: "Reply to Apa itu vault?" },
  ]);
});

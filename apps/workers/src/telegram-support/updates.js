import { containsSensitiveText } from "../../../api/src/routes/advice/support.js";

export async function handleTelegramUpdate(update, settings) {
  const { chatId, history, reply, send, earliest } = settings;
  const message = update.message;
  if (message?.chat?.type !== "private" || String(message.chat.id) !== chatId
      || typeof message.text !== "string" || message.date < earliest) return history;
  const question = message.text.trim().slice(0, 600);
  if (!question) return history;
  if (containsSensitiveText(question)) {
    await send("Hapus token, API key, atau data rahasia dari pertanyaan sebelum mengirim ulang.");
    return history;
  }
  const greeting = /^\/(?:start|help)(?:@\w+)?(?:\s|$)/i.test(question);
  let answer;
  try {
    answer = greeting
      ? "Halo! Tanya soal DepthCommit di sini. Contoh: Apa bedanya ADVISE dan AUTHORIZE?"
      : await reply({ message: question, history });
  } catch {
    answer = "Support DepthCommit sedang tidak bisa diakses. Coba lagi sebentar.";
  }
  await send(answer);
  if (greeting) return history;
  return [...history, { role: "user", content: question }, { role: "assistant", content: answer.slice(0, 1000) }].slice(-6);
}

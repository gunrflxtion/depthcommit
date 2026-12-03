import { chatRequest } from "./request.js";

const form = document.querySelector("#chat-form");
const input = form.elements.namedItem("message");
const button = form.querySelector("button");
const history = document.querySelector("#chat-history");

const panel = document.querySelector("#advice-chat");
const toggle = document.querySelector("#chat-toggle");
const transcript = [];

function setChatOpen(open) {
  panel.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  if (open) input.focus();
  else toggle.focus();
}

toggle.addEventListener("click", () => setChatOpen(panel.hidden));
document.querySelector("#chat-close").addEventListener("click", () => setChatOpen(false));
panel.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setChatOpen(false);
});

function append(author, text) {
  const message = document.createElement("p");
  message.textContent = author + "\n" + text;
  history.append(message);
  while (history.childElementCount > 20) history.firstElementChild.remove();
  history.scrollTop = history.scrollHeight;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message || button.disabled) return;
  append("You", message);
  input.value = "";
  button.disabled = true;
  try {
    const bid = Object.fromEntries(new FormData(document.querySelector("#bid-form")));
    let request;
    try {
      request = chatRequest(message, bid);
    } catch (error) {
      if (error.message.startsWith("Fill in")) throw error;
    }
    const response = await fetch(request ? "/api/advise" : "/api/support", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(request ?? { message, history: transcript.slice(-4) }),
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    const status = result.telegram === "queued" ? "\nTelegram delivery queued."
      : result.telegram === "queue_unavailable" ? "\nTelegram queue unavailable." : "";
    const answer = result.summary ?? result.message;
    append("DepthCommit Support", answer + status);
    transcript.push({ role: "user", content: message.slice(0, 500) },
      { role: "assistant", content: answer.slice(0, 500) });
    if (transcript.length > 6) transcript.splice(0, transcript.length - 6);
  } catch (error) {
    append("ADVISE", error.message);
  } finally {
    button.disabled = false;
  }
});

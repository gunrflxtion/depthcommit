import { render } from "../../table.js";

const table = document.querySelector("#notifications");
const channels = document.querySelector("#notification-channels");
const form = document.querySelector("#webhook-form");
const output = document.querySelector("#webhook-result");

export async function showNotifications() {
  try {
    const response = await fetch("/api/webhooks", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Notifications unavailable");
    const result = await response.json();
    form.hidden = !result.editable;
    channels.textContent = Object.entries(result.channels).map(([name, enabled]) => (
      name + " " + (enabled ? "enabled" : "disabled")
    )).join(" · ") + (result.hostname ? " · " + result.hostname : "");
    render(table, result.deliveries.map(({ target, event, status, attempt, reorgAffected }) => [target, event, reorgAffected ? status + " · reorg affected" : status, attempt]),
      "No delivery attempts", 4);
  } catch {
    channels.textContent = "Notifications unavailable";
  }
}


form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = new FormData(form);
  output.textContent = "Saving settings…";
  try {
    const response = await fetch("/api/webhooks", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer " + fields.get("token") },
      body: JSON.stringify({
        enabled: event.submitter.value === "enable", url: fields.get("url"), secret: fields.get("secret"),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    form.reset();
    output.textContent = result.enabled ? "Webhook enabled" : "Webhook disabled";
    await showNotifications();
  } catch (error) {
    output.textContent = error.message;
  }
});

import "./src/features/advice-chat/index.js";
import { render } from "./src/table.js";
import { showMigrations } from "./src/features/migrations/index.js";
import { showAuctions } from "./src/features/auctions/index.js";
import { showLatestSwap } from "./src/features/execution/index.js";
import { showNotifications } from "./src/features/notifications/index.js";

const status = document.querySelector("#status");
const events = document.querySelector("#events");

function transactionLink(chainId, tx) {
  if (Number(chainId) !== 11155111 || !/^0x[0-9a-f]{64}$/i.test(tx)) return tx;
  const link = document.createElement("a");
  link.href = "https://sepolia.etherscan.io/tx/" + tx;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = tx;
  return link;
}

async function refresh() {
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error();
    const state = await response.json();
    const prefix = state.chainId
      ? "Chain " + Number(state.chainId) + " · Next block " + state.nextBlock
      : "Waiting for the indexer";
    const summary = prefix + " · Pending notifications " + state.pendingNotifications;
    if (status.textContent !== summary) status.textContent = summary;
    showMigrations(state.routes);
    showLatestSwap(state);
    await Promise.allSettled([showAuctions(), showNotifications()]);
    render(events, state.events.slice(-50).reverse().map(({ block, type, details, tx }) => (
      [block, type, Object.entries(details).map(([key, value]) => key + " " + value).join(" · "), transactionLink(state.chainId, tx)]
    )), "No indexed events", 4);
  } catch {
    status.textContent = "Indexer state unavailable";
  } finally {
    setTimeout(refresh, 4000);
  }
}

const adviceForm = document.querySelector("#advice-form");
const adviceResult = document.querySelector("#advice-result");
adviceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  adviceResult.textContent = "Checking…";
  try {
    const response = await fetch("/api/advise", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(adviceForm))),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    const facts = result.facts;
    const summary = result.action === "auction"
      ? "Auction #" + facts.id + " · Budget " + facts.budgetWei + " wei · Bond " + facts.bondWei + " wei"
      : "Chain " + (facts.chainId ? Number(facts.chainId) : "unavailable") + " · Next block " + (facts.nextBlock ?? "—");
    adviceResult.textContent = result.guidance + " " + summary;
  } catch (error) {
    adviceResult.textContent = error.message;
  }
});

refresh();

import { render } from "../../table.js";

const table = document.querySelector("#auctions");

export async function showAuctions() {
  try {
    const response = await fetch("/api/auctions", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Auctions unavailable");
    const auctions = await response.json();
    render(table, auctions.map(({ id, stage, budget, bids, winner, bidder, tokenId }) => [
      id, stage, budget, bids.slice().sort((a, b) => BigInt(a.price) < BigInt(b.price) ? -1
        : BigInt(a.price) > BigInt(b.price) ? 1 : 0).map(({ bidder, price }) => bidder + " · " + price).join(" | "),
      winner ?? bidder, tokenId,
    ]), "No indexed auctions", 6);
  } catch {
    render(table, [], "Auctions unavailable", 6);
  }
}

const bidForm = document.querySelector("#bid-form");
const bidResult = document.querySelector("#bid-result");

bidForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  bidResult.textContent = "Checking auction and position…";
  try {
    const response = await fetch("/api/advise", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "bid", ...Object.fromEntries(new FormData(bidForm)) }),
      signal: AbortSignal.timeout(30_000),
    });
    const advice = await response.json();
    if (!response.ok) throw new Error(advice.error);
    const bid = advice.facts;
    const lines = [
      advice.guidance,
      bid.recommendation + " · Bid " + bid.price + " wei · Bond at risk " + bid.bondAtRisk + " wei",
      ...bid.blockers.map((reason) => "Blocked: " + reason.replaceAll("_", " ")),
      ...bid.cautions.map((reason) => reason.replaceAll("_", " ")),
    ];
    bidResult.textContent = lines.join("\n");
  } catch (error) {
    bidResult.textContent = error.message;
  }
});

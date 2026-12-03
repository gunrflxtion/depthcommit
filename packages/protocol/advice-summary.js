const stages = ["Unknown", "Bidding", "Awaiting position", "Locked", "Closed"];
export const adviceTitles = {
  suggestion: "Risk guidance", lookup: "Chain status", bid: "LP bid assessment", auction: "Auction review",
};

export function formatAdvice({ action, guidance, facts }) {
  const lines = [adviceTitles[action], guidance];
  if (action === "bid") {
    lines.push("Recommendation: " + facts.recommendation, "Proposed fee: " + facts.price + " wei",
      "Bond at risk: " + facts.bondAtRisk + " wei", "Lock period: " + facts.lockSeconds + " seconds");
    if (facts.lowestBid) lines.push("Current lowest bid: " + facts.lowestBid + " wei");
    if (facts.blockers.length) lines.push("Blockers: " + facts.blockers.map((item) => item.replaceAll("_", " ")).join(", "));
    if (facts.cautions.length) lines.push("Cautions: " + facts.cautions.map((item) => item.replaceAll("_", " ")).join(", "));
  } else if (action === "auction") {
    lines.push("Auction #" + facts.id + " · " + (stages[facts.stage] ?? "Unknown"),
      "Budget: " + facts.budgetWei + " wei · Bond: " + facts.bondWei + " wei");
    if (facts.bidEnd) lines.push("Bid deadline: " + new Date(facts.bidEnd * 1000).toISOString());
  } else {
    lines.push("Chain: " + (facts.chainId ? Number(facts.chainId) : "unavailable") + " · Indexer cursor: " + (facts.nextBlock ?? "—"));
    const counts = new Map();
    for (const { status } of facts.routes) counts.set(status, (counts.get(status) ?? 0) + 1);
    if (counts.size) lines.push("Route health: " + [...counts].map(([status, count]) => count + " " + status.replaceAll("-", " ")).join(", "));
  }
  return lines.join("\n");
}

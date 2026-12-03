export function chatRequest(text, bid) {
  const input = text.trim().toLowerCase();
  if (/^(saran|guidance|risks?|review risks)$/.test(input)) return { action: "suggestion" };
  if (/^(status|lookup|chain status|cari data)$/.test(input)) return { action: "lookup" };
  const auction = /^(?:review )?(?:auction|lelang)\s+#?(\d+)$/.exec(input);
  if (auction) return { action: "auction", id: auction[1] };
  if (/^(bid|assess bid|nilai bid)$/.test(input)) {
    const fields = ["id", "bidder", "cost", "marginBps", "tokenId", "maxBond", "maxLockSeconds"];
    if (!fields.every((field) => bid[field]?.trim())) throw new Error("Fill in the LP bid form first.");
    return { action: "bid", ...Object.fromEntries(fields.map((field) => [field, bid[field]])) };
  }
  throw new Error("Try guidance, status, review auction #2, or assess bid.");
}

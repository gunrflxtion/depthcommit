export function listAuctions(events, contract) {
  const records = new Map();
  for (const { type, address, details } of events) {
    const { id, ...fields } = details;
    if (address !== contract || id === undefined) continue;
    if (!records.has(id)) records.set(id, { id, stage: "unknown", bids: [], defaults: [] });
    const auction = records.get(id);
    if (type === "Opened") Object.assign(auction, fields, { stage: "bidding" });
    if (type === "BidPlaced") auction.bids.push(fields);
    if (type === "Selected") Object.assign(auction, fields, { stage: "awaiting position" });
    if (type === "Defaulted") {
      auction.defaults.push(fields);
      auction.stage = "awaiting replacement";
    }
    if (type === "Activated") Object.assign(auction, fields, { stage: "locked" });
    if (type === "Closed") Object.assign(auction, fields, { stage: "closed" });
  }
  return Array.from(records.values()).reverse();
}

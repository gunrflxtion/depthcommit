const EVENTS = new Map([
  ["46b7d144390f83907dd302a30c4d2dc72f62585a888ab20e6e14ecb10892c691", ["PolicyConfigured", ["route", "executor"], ["minTick", "maxTick", "minLiquidity"]]],
  ["f3f402280ef0a7905e124aa621b65eaeb2725c343e8b36d398ed78c29daf285c", ["RefundClaimed", ["id", "bidder"], ["bond"]]],
  ["d1c19fbcd4551a5edfb66d43d2e337c04837afda3482b42bdf569a8fccdae5fb", ["Withdrawn", ["account", "recipient"], ["amount"]]],
  ["76f32340e2f299f705dfd5812338f5b6c218a1d6d02a01a4935339f6cced4cf8", ["Opened", ["id", "poolId"], ["budget"]]],
  ["0e54eff26401bf69b81b26f60bd85ef47f5d85275c1d268d84f68d6897431c47", ["BidPlaced", ["id", "bidder"], ["price"]]],
  ["86b4626a7a34eb18a438ad3759167bfa74a467b12e5b63ccbd8d0237cd4e5874", ["Selected", ["id", "bidder"], ["deadline"]]],
  ["c1ea160264346dd7a031cf9eca709877e63fdd15ca9826847402a9d35f7bc2ff", ["Defaulted", ["id", "bidder"], ["bond"]]],
  ["7f36057bb387c8c6a3c87b3e6996a30aaa7c6e1899ac6e7dfd87b5a0c0d2a76e", ["Activated", ["id", "bidder", "tokenId"], ["unlockAt"]]],
  ["2a2cdda665f8e5bf5781a3ce93a60cbf53dc48cb83e9470a4904de33c8fd275c", ["Closed", ["id", "winner"], ["reward"]]],
  ["f8178fd09779e8646e584430487d14ecee047ab8091dacde3ec1a00b35b3dee9", ["PolicyUpdated", ["route"], ["version", "active"]]],
  ["eb8b145e5994907aa8514127eadbc660a6e372cd8c30b63c0385ac9f421560a8", ["RoutingUpdated", ["route"], ["auctionId", "volumeLimit", "fallbackRoute"]]],
  ["01923127080e012a3d0efd95b6e06de5bacb019c525822d12bba418913b9b148", ["PermitIssued", ["route", "trader"], ["version", "expiresAt"]]],
  ["67054d8dde28341129dd15e2a934951dbab84356c01d50e85cbba07615a13cd8", ["SwapExecuted", ["route", "trader"], ["amountIn", "amountOut"]]],
  ["8055b038e955e6d865affa027e60ffa03e9938af00d78c483c7cca4f76063229", ["FallbackUsed", ["primaryRoute", "fallbackRoute", "trader"], []]],
  ["076021a55ef40445c9aa8e5455beb6f633f19f8b028e312ec6baca6209ec941b", ["Locked", ["tokenId", "owner"], ["unlockAt"]]],
  ["4d436de77f1139fda664b657c73ad6c3bde4a1984d3aabeab7c3998556b93b63", ["Released", ["tokenId", "owner"], []]],
]);

const addresses = new Set(["bidder", "winner", "trader", "owner", "executor", "account", "recipient"]);
const identifiers = new Set(["poolId", "route", "primaryRoute", "fallbackRoute"]);

export function words(data) {
  if (!/^0x(?:[a-f\d]{64})*$/i.test(data)) throw new Error("Invalid ABI words");
  return data.slice(2).match(/.{64}/g)?.map((word) => "0x" + word) ?? [];
}

export function decodeEvent(log, chainId) {
  const schema = EVENTS.get(log.topics[0]?.slice(2).toLowerCase());
  if (!schema) return null;
  const [type, indexed, values] = schema;
  const encoded = [...log.topics.slice(1), ...words(log.data)];
  const fields = [...indexed, ...values];
  if (encoded.length !== fields.length) throw new Error("Invalid event data");
  const details = Object.fromEntries(fields.map((field, i) => {
    const value = encoded[i].toLowerCase();
    if (identifiers.has(field)) return [field, value];
    if (addresses.has(field)) return [field, "0x" + value.slice(-40)];
    if (field === "minTick" || field === "maxTick") return [field, Number(BigInt.asIntN(24, BigInt(value)))];
    if (field === "active") return [field, BigInt(value) === 1n];
    return [field, BigInt(value).toString()];
  }));
  return {
    id: [chainId, log.transactionHash, log.logIndex].join(":"),
    type, address: log.address.toLowerCase(), block: Number(log.blockNumber), tx: log.transactionHash, details,
  };
}

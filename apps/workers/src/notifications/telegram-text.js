import { words } from "../../../../packages/protocol/events.js";
import { word } from "../../../../packages/sdk/index.js";
import { readPool, readPosition } from "../../../../packages/uniswap-v4/index.js";
import { positionValue } from "../../../../packages/uniswap-v4/position-value.js";

const short = (value) => value ? value.slice(0, 8) + "…" + value.slice(-4) : "—";

function decimal(amount, decimals) {
  const raw = BigInt(amount).toString().padStart(decimals + 1, "0");
  if (decimals === 0) return raw;
  const tail = raw.slice(-decimals).replace(/0+$/, "");
  return raw.slice(0, -decimals) + (tail ? "." + tail : "");
}

function eth(value) {
  return BigInt(value) < 1_000_000_000_000n ? value + " wei" : decimal(value, 18) + " ETH";
}

function utc(timestamp) {
  return new Date(Number(timestamp) * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function symbol(data) {
  const encoded = words(data);
  const bytes = encoded.length === 1 ? encoded[0].slice(2) : data.slice(130, 130 + Math.min(32, Number(encoded[1])) * 2);
  return Buffer.from(bytes, "hex").toString("utf8").replace(/[\x00-\x1f\x7f]/g, "").slice(0, 24);
}

async function tokenMeta(rpc, currency, block, known, index) {
  if (BigInt(currency) === 0n) return { name: "ETH", decimals: 18 };
  if (known[currency]) return known[currency];
  const read = (data) => rpc("eth_call", [{ to: currency, data }, block]);
  const [label, precision] = await Promise.allSettled([read("0x95d89b41").then(symbol),
    read("0x313ce567").then((data) => Number(words(data)[0]))]);
  return {
    name: label.status === "fulfilled" && label.value ? label.value : "Token " + (index + 1) + " (" + short(currency) + ")",
    decimals: precision.status === "fulfilled" && Number.isInteger(precision.value) && precision.value <= 36
      ? precision.value : null,
  };
}

function tokenAmount(amount, token) {
  return token.decimals === null
    ? BigInt(amount).toString() + " base units of " + token.name
    : decimal(amount, token.decimals) + " " + token.name;
}

async function positionLines(context, tokenId, poolId, block) {
  const { rpc, positions, stateView, tokenMetadata = {} } = context;
  const [position, pool] = await Promise.all([readPosition(rpc, positions, tokenId, block), readPool(rpc, stateView, poolId, block)]);
  const currencies = [position.poolKey.currency0, position.poolKey.currency1];
  const tokens = await Promise.all(currencies.map((currency, i) => tokenMeta(rpc, currency, block, tokenMetadata, i)));
  const value = positionValue(position, pool);
  return [
    "Position principal at lock:",
    "• " + tokenAmount(value.amount0, tokens[0]),
    "• " + tokenAmount(value.amount1, tokens[1]),
    "Estimated value at pool price: " + tokenAmount(value.spotValue1, tokens[1]),
    "Price range: ticks " + position.tickLower + " to " + position.tickUpper,
    "Fees are excluded.",
  ];
}

export async function formatTelegram(event, context) {
  const d = event.details;
  if (event.type === "Advice") return "DepthCommit · ADVISE\n" + d.summary;
  const auction = "Auction #" + d.id;
  const block = Number.isInteger(event.block) ? "0x" + event.block.toString(16) : "latest";
  let terms;
  if (context?.rpc && d.id && ["BidPlaced", "Activated"].includes(event.type)) {
    try {
      terms = words(await context.rpc("eth_call", [{ to: event.address, data: "0x78bd7935" + word(d.id) }, block]));
      if (terms.length < 13) terms = undefined;
    } catch {}
  }
  let lines;
  switch (event.type) {
    case "BidPlaced":
      lines = [auction + " · New LP bid", "Bid fee: " + eth(d.price), "Bidder: " + short(d.bidder)];
      if (terms) lines.push("Bond: " + eth(BigInt(terms[8]).toString()),
        "Auction budget: " + eth(BigInt(terms[10]).toString()), "Bidding closes: " + utc(BigInt(terms[4])));
      lines.push("Token amounts appear after the LP locks a position.");
      break;
    case "Selected":
      lines = [auction + " · LP selected", "LP: " + short(d.bidder), "Deposit by: " + utc(d.deadline)];
      break;
    case "Defaulted":
      lines = [auction + " · Deposit deadline missed", "LP: " + short(d.bidder), "Bond forfeited: " + eth(d.bond)];
      break;
    case "Activated":
      lines = [auction + " · NFT #" + d.tokenId + " locked", "LP: " + short(d.bidder), "Unlocks: " + utc(d.unlockAt)];
      try {
        if (!terms || !context?.positions || !context?.stateView) throw new Error("Position details unavailable");
        lines.push(...await positionLines(context, d.tokenId, terms[0], block));
      } catch {
        lines.push("Token amounts are unavailable from the current RPC.");
      }
      break;
    case "Closed":
      lines = [auction + " · Closed", "Winner: " + short(d.winner), "LP reward: " + eth(d.reward)];
      break;
    case "PolicyUpdated":
      lines = ["Route " + (d.active ? "active" : "paused"), "Route: " + short(d.route), "Policy version: " + d.version];
      break;
    case "RouteRisk":
      lines = ["Route needs attention", "Route: " + short(d.route), "Status: " + d.status.replaceAll("-", " ")];
      break;
    default:
      lines = ["DepthCommit · " + event.type];
  }
  if (event.id.startsWith("0xaa36a7:") && /^0x[\da-f]{64}$/i.test(event.tx)) {
    lines.push("Transaction: https://sepolia.etherscan.io/tx/" + event.tx);
  }
  return lines.join("\n");
}

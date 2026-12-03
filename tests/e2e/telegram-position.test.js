import assert from "node:assert/strict";
import test from "node:test";
import { formatTelegram } from "../../apps/workers/src/notifications/telegram-text.js";
import { word } from "../../packages/sdk/index.js";
import { positionValue } from "../../packages/uniswap-v4/position-value.js";

const account = "0x" + "ab".repeat(20);
const poolId = "0x" + "cd".repeat(32);
const coinA = "0x" + "11".repeat(20);
const coinB = "0x" + "22".repeat(20);
const event = { id: "0xaa36a7:one", address: account, block: 42, details: { id: "2", bidder: account, tokenId: "7",
  unlockAt: "1796372976", price: "50" } };
const result = (...values) => "0x" + values.map((value) => typeof value === "string"
  ? value.slice(2).padStart(64, "0") : word(value)).join("");
const sqrt = 1n << 96n;
const liquidity = 10n ** 18n;

test("position principal respects the price range and uses the pool spot value", () => {
  const position = { tickLower: -120, tickUpper: 120, liquidity };
  const center = positionValue(position, { sqrtPriceX96: sqrt });
  assert.ok(center.amount0 > 5_981_737_760_509_660n && center.amount0 < 5_981_737_760_509_664n);
  assert.equal(center.amount0, center.amount1);
  assert.equal(center.spotValue1, center.amount0 + center.amount1);
  assert.equal(positionValue(position, { sqrtPriceX96: sqrt / 2n }).amount1, 0n);
  assert.equal(positionValue(position, { sqrtPriceX96: sqrt * 2n }).amount0, 0n);
});

test("Telegram separates bid terms from locked position value", async () => {
  const rpc = async (method, [call, block]) => {
    assert.equal(method, "eth_call");
    assert.equal(block, "0x2a");
    switch (call.data.slice(0, 10)) {
      case "0x78bd7935": return result(poolId, 0, 120, liquidity, 1796372000, 0, 0, 900, 10, 1, 100, account, 0);
      case "0x6352211e": return result(account);
      case "0x1efeed33": return result(liquidity);
      case "0x7ba03aad": return result(coinA, coinB, 500, 10, 0, (120n << 32n) | (BigInt.asUintN(24, -120n) << 8n));
      case "0xc815641c": return result(sqrt, 0, 0, 500);
      case "0xfa6793d5": return result(liquidity);
      default: throw new Error("Unexpected read");
    }
  };
  const context = { rpc, positions: account, stateView: account,
    tokenMetadata: { [coinA]: { name: "TEST-A", decimals: 18 }, [coinB]: { name: "TEST-B", decimals: 18 } } };
  const bid = await formatTelegram({ ...event, type: "BidPlaced" }, context);
  assert.match(bid, /Bid fee: 50 wei\n.*\nBond: 10 wei/);
  assert.doesNotMatch(bid, /TEST-A/);
  const locked = await formatTelegram({ ...event, type: "Activated" }, context);
  assert.match(locked, /NFT #7 locked/);
  assert.match(locked, /0\.00598173776050966\d TEST-A/);
  assert.match(locked, /Estimated value at pool price: 0\.0119634755210193\d+ TEST-B/);
  assert.match(locked, /Fees are excluded/);
});

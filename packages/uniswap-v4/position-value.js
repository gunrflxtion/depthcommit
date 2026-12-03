const Q96 = 1n << 96n;
const precision = 1n << 256n;

function sqrt(value) {
  let current = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (current + value / current) >> 1n;
    if (next >= current) return current;
    current = next;
  }
}

function tickPrice(tick) {
  if (!Number.isInteger(tick) || Math.abs(tick) > 887272) throw new Error("Invalid position tick");
  let result = precision;
  let ratio = 10001n * precision / 10000n;
  for (let bits = Math.abs(tick); bits > 0; bits >>= 1) {
    if (bits & 1) result = result * ratio / precision;
    ratio = ratio * ratio / precision;
  }
  if (tick < 0) result = precision * precision / result;
  return sqrt(result >> 64n);
}

export function positionValue(position, pool) {
  const lower = tickPrice(position.tickLower);
  const upper = tickPrice(position.tickUpper);
  const price = BigInt(pool.sqrtPriceX96);
  if (price <= 0n || lower >= upper) throw new Error("Invalid pool price or position range");
  const liquidity = BigInt(position.liquidity);
  const clamped = price < lower ? lower : price > upper ? upper : price;
  const amount0 = liquidity * Q96 * (upper - clamped) / (upper * clamped);
  const amount1 = liquidity * (clamped - lower) / Q96;
  return { amount0, amount1, spotValue1: amount1 + amount0 * price * price / (Q96 * Q96) };
}

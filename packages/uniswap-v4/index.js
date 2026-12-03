import { words } from "../protocol/events.js";
import { address, hash, word } from "../sdk/index.js";

function addressWord(value) {
  return address(value).slice(2).padStart(64, "0");
}

function readAddress(value) {
  return address("0x" + value.slice(-40));
}

async function read(rpc, to, data, block) {
  return words(await rpc("eth_call", [{ to: address(to), data }, block]));
}

export async function readPool(rpc, stateView, poolId, block) {
  const key = hash(poolId).slice(2);
  const [[price, tick, protocolFee, lpFee], [liquidity]] = await Promise.all([
    read(rpc, stateView, "0xc815641c" + key, block),
    read(rpc, stateView, "0xfa6793d5" + key, block),
  ]);
  return {
    sqrtPriceX96: BigInt(price).toString(), tick: Number(BigInt.asIntN(24, BigInt(tick))),
    protocolFee: Number(protocolFee), lpFee: Number(lpFee), liquidity: BigInt(liquidity).toString(),
  };
}

export async function readPosition(rpc, manager, tokenId, block) {
  const id = word(tokenId);
  const [[owner], [liquidity], pool] = await Promise.all([
    read(rpc, manager, "0x6352211e" + id, block),
    read(rpc, manager, "0x1efeed33" + id, block),
    read(rpc, manager, "0x7ba03aad" + id, block),
  ]);
  const [currency0, currency1, fee, tickSpacing, hooks, packed] = pool;
  const info = BigInt(packed);
  return {
    owner: readAddress(owner),
    poolIdPrefix: packed.slice(0, 52).toLowerCase(),
    liquidity: BigInt(liquidity).toString(),
    tickLower: Number(BigInt.asIntN(24, info >> 8n)),
    tickUpper: Number(BigInt.asIntN(24, info >> 32n)),
    poolKey: {
      currency0: readAddress(currency0), currency1: readAddress(currency1), fee: Number(fee),
      tickSpacing: Number(BigInt.asIntN(24, BigInt(tickSpacing))), hooks: readAddress(hooks),
    },
  };
}

export async function quoteExactInput(rpc, quoter, { poolKey, zeroForOne, amountIn }, block) {
  const { currency0, currency1, fee, tickSpacing, hooks } = poolKey;
  if (typeof zeroForOne !== "boolean" || !Number.isSafeInteger(tickSpacing) || tickSpacing <= 0 || tickSpacing > 32767) {
    throw new Error("Invalid v4 quote parameters");
  }
  const data = "0xaa9d21cb" + word(32) + addressWord(currency0) + addressWord(currency1) + word(fee, 24)
    + word(tickSpacing, 24) + addressWord(hooks) + word(Number(zeroForOne)) + word(amountIn, 128)
    + word(256) + word(0);
  const [output, gas] = await read(rpc, quoter, data, block);
  return { amountOut: BigInt(output).toString(), gasEstimate: BigInt(gas).toString() };
}

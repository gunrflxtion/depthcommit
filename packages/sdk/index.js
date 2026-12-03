export function address(value) {
  if (typeof value !== "string" || !/^0x[\da-f]{40}$/i.test(value)) throw new Error("Invalid address");
  return value.toLowerCase();
}

export function hash(value) {
  if (typeof value !== "string" || !/^0x[\da-f]{64}$/i.test(value)) throw new Error("Invalid hash");
  return value.toLowerCase();
}

export function uint(value, bits = 256) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Unsafe integer");
  if (!["string", "number", "bigint"].includes(typeof value) || !/^\d+$/.test(String(value))) {
    throw new Error("Expected an unsigned decimal integer");
  }
  const n = BigInt(value);
  if (n >= 1n << BigInt(bits)) throw new Error("Integer out of range");
  return n;
}

export function word(value, bits) {
  return uint(value, bits).toString(16).padStart(64, "0");
}

export function swapData({ route, version, amountIn, minOut, deadline }) {
  return "0x5a6dc011" + hash(route).slice(2) + word(version, 64) + word(amountIn) + word(minOut) + word(deadline);
}

export function bidPrice(cost, marginBps) {
  const totalCost = uint(cost);
  const margin = uint(marginBps, 32);
  return totalCost + (totalCost * margin + 9999n) / 10000n;
}

export function bidTransaction(auction, { id, cost, marginBps, budget, bond, previous }) {
  const price = bidPrice(cost, marginBps);
  if (price > uint(budget)) return null;
  return {
    to: address(auction),
    value: "0x" + uint(bond, 128).toString(16),
    data: "0x742f0a90" + word(id) + word(price) + address(previous).slice(2).padStart(64, "0"),
    price: price.toString(),
  };
}

export function createRpc(url) {
  let id = 0;
  return async (method, params = []) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error("RPC HTTP " + response.status);
    const body = await response.json();
    if (body.error) {
      const error = new Error("RPC " + body.error.code + " for " + method);
      error.reverted = method === "eth_call" && (body.error.code === 3 || /execution reverted/i.test(body.error.message));
      if (error.reverted && typeof body.error.data === "string") error.selector = body.error.data.slice(0, 10);
      throw error;
    }
    return body.result;
  };
}

import { readRoute } from "../../../../packages/uniswap-v4/monitor.js";
import { rememberRoute } from "../chain-indexer/index.js";
import { enqueue } from "../notifications/index.js";

export async function monitorRoutes({ rpc, state, registry, router, routes, targets, persist }, finalized) {
  state.events.forEach((event) => rememberRoute(state, registry, event));
  for (const route of new Set([...routes, ...Object.keys(state.routes)])) {
    const discoveredAt = state.routes[route]?.discoveredAt;
    try {
      const snapshot = await readRoute(rpc, registry, route, "0x" + finalized.toString(16), router);
      const previous = state.routes[route];
      const atRisk = snapshot.status === "outside-pool-policy" || snapshot.status === "commitment-unavailable";
      if (atRisk && previous?.status !== snapshot.status) {
        enqueue(state, {
          id: [state.chainId, route, finalized, "risk"].join(":"), type: "RouteRisk", block: finalized, details: snapshot,
        }, targets);
      }
      state.routes[route] = { ...snapshot, discoveredAt, block: finalized };
    } catch {
      state.routes[route] = { route, status: "unavailable", discoveredAt, block: finalized };
    }
  }
  await persist();
}

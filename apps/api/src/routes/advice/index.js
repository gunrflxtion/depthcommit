import { assessBid } from "../../../../workers/src/lp-agent/lp-agent.js";
import { uint } from "../../../../../packages/sdk/index.js";
import { providerReply } from "./provider.js";
import { words } from "../../../../../packages/protocol/events.js";

const guidance = {
  review_bid: "Review the quoted fee, bond and NFT requirements before building your bid.",
  hold_bid: "Resolve the bid blockers before committing a bond.",
  review_auction: "Check the auction stage, deadline and position requirements.",
  inspect_status: "Review the finalized chain status and route health.",
  review_risk: "Review paused routes and unavailable commitments before proceeding.",
};

export async function advise(action, fields, context) {
  const { env, rpc, auction, readState } = context;
  if (!["suggestion", "lookup", "bid", "auction"].includes(action)) {
    throw Object.assign(new Error("Unknown advice action"), { status: 400 });
  }
  if (!env.ADVISE_API_KEY || !env.ADVISE_MODEL) {
    throw Object.assign(new Error("Configure the ADVISE provider first"), { status: 503 });
  }

  if ((action === "bid" || action === "auction") && (!rpc || !auction)) {
    throw Object.assign(new Error("Configure the chain and auction before requesting this advice"), { status: 503 });
  }
  let facts;
  let choices;
  if (action === "bid") {
    facts = await assessBid(rpc, auction, env.POSITION_MANAGER_ADDRESS, { ...fields, mode: "ADVISE" }, env.V4_STATE_VIEW_ADDRESS);
    choices = facts.recommendation === "HOLD" ? ["hold_bid"] : ["review_bid"];
  } else if (action === "auction") {
    let id;
    try { id = uint(fields.id); } catch (error) { error.status = 400; throw error; }
    const data = "0x78bd7935" + id.toString(16).padStart(64, "0");
    const terms = words(await rpc("eth_call", [{ to: auction, data }, "latest"]));
    facts = {
      id: id.toString(), stage: Number(terms[9]), bidEnd: Number(terms[4]),
      budgetWei: BigInt(terms[10]).toString(), bondWei: BigInt(terms[8]).toString(),
    };
    choices = ["review_auction"];
  } else {
    const state = await readState();
    facts = { chainId: state.chainId, nextBlock: state.nextBlock, routes: Object.values(state.routes).slice(0, 25) };
    choices = action === "lookup" ? ["inspect_status"]
      : ["inspect_status", "review_risk"];
  }

  const code = await providerReply(env, [
    { role: "system", content: "Return one exact guidance code from the supplied list. Do not return prose, calldata, or tools." },
    { role: "user", content: JSON.stringify({ action, facts, allowed: choices }) },
  ]);
  if (!choices.includes(code)) throw new Error("ADVISE provider returned an invalid guidance code");
  return { mode: "ADVISE", action, guidance: guidance[code], facts };
}

import { address, createRpc } from "../../../../packages/sdk/index.js";
import { advise } from "../../../api/src/routes/advice/index.js";
import { readState } from "../../../../packages/storage/index.js";

const [id, cost, marginBps, tokenId, maxBond, maxLockSeconds, mode = "ADVISE"] = process.argv.slice(2);
if (mode !== "ADVISE") throw new Error("AUTHORIZE requires an external MCP client");
const { RPC_URL, AUCTION_ADDRESS, BIDDER_ADDRESS } = process.env;
const assessment = await advise("bid", { bidder: BIDDER_ADDRESS, id, cost, marginBps, tokenId, maxBond, maxLockSeconds }, {
  env: process.env, rpc: createRpc(RPC_URL), auction: address(AUCTION_ADDRESS),
  readState: () => readState(process.env.STATE_PATH ?? ".depthcommit/state.json"),
});
console.log(JSON.stringify(assessment));

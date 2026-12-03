import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { words } from "../packages/protocol/events.js";
import { address, createRpc, uint } from "../packages/sdk/index.js";

const manifest = JSON.parse(await readFile(new URL("../deployments/sepolia.json", import.meta.url), "utf8"));
const id = uint(process.argv[2] ?? "2").toString();
const token = uint(process.argv[3] ?? "42822").toString();
const bidder = address(process.argv[4] ?? manifest.treasury);
const rpc = createRpc(process.env.RPC_URL ?? manifest.rpc);
assert.equal(Number(await rpc("eth_chainId")), manifest.chainId);
const auction = manifest.contracts.LiquidityAuction.address;
const vault = manifest.contracts.CommitmentVault.address;
const positions = manifest.positionManager;
const block = await rpc("eth_getBlockByNumber", ["latest", false]);
const now = Number(block.timestamp);
const cast = promisify(execFile);
const encode = async (signature, ...args) => (await cast("cast", ["calldata", signature, ...args])).stdout.trim();
const call = async (to, signature, ...args) => words(await rpc("eth_call", [{
  to, data: await encode(signature, ...args),
}, block.number]));
const [terms, [owner], [approved], [credit]] = await Promise.all([
  call(auction, "getAuction(uint256)", id),
  call(positions, "ownerOf(uint256)", token),
  call(positions, "getApproved(uint256)", token),
  call(auction, "credit(address)", bidder),
]);
const stage = Number(terms[9]);
const bidEnd = Number(terms[4]);
const activationWindow = Number(terms[5]);
const recruitmentEnd = Number(terms[6]);
const deadline = Number(terms[12]);
const selected = "0x" + terms[11].slice(-40);
const ownsToken = bidder === "0x" + owner.slice(-40);
const inVault = vault === "0x" + owner.slice(-40);
const transactions = [];

async function propose(step, to, signature, args) {
  const transaction = { from: bidder, to, data: await encode(signature, ...args) };
  await rpc("eth_call", [transaction, block.number]);
  transactions.push({ step, transaction });
}

if (stage === 1) {
  if (now < bidEnd && selected === bidder && ownsToken && "0x" + approved.slice(-40) !== vault) {
    await propose("Approve the vault for NFT #" + token, positions, "approve(address,uint256)", [vault, token]);
  }
  if (now >= bidEnd && now + activationWindow <= recruitmentEnd && selected === bidder) {
    await propose("Select the winning bidder", auction, "advance(uint256)", [id]);
  }
} else if (stage === 2 && selected === bidder && ownsToken && now < deadline) {
  if ("0x" + approved.slice(-40) !== vault) {
    await propose("Approve the vault for NFT #" + token, positions, "approve(address,uint256)", [vault, token]);
  } else {
    await propose("Lock the winning position", auction, "activate(uint256,uint256)", [id, token]);
  }
} else if (stage === 3 && selected === bidder && now >= deadline) {
  await propose("Settle the auction", auction, "complete(uint256)", [id]);
} else if (stage === 4 && selected === bidder) {
  const lock = await call(vault, "locks(uint256)", token);
  if (inVault && "0x" + lock[0].slice(-40) === bidder && now >= Number(lock[1])) {
    await propose("Reclaim NFT #" + token, vault, "release(uint256)", [token]);
  }
  if (BigInt(credit) > 0n) await propose("Withdraw auction credit", auction, "withdraw(address)", [bidder]);
}

console.log(JSON.stringify({
  mode: "AUTHORIZE", chainId: manifest.chainId, block: Number(block.number), auctionId: id, tokenId: token,
  stage: ["unknown", "bidding", "awaiting position", "locked", "closed"][stage], bidEnd, recruitmentEnd,
  latestSelectionTime: recruitmentEnd - activationWindow, deadline, selected, transactions,
}, null, 2));

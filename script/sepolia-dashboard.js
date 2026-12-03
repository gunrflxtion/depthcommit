import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createRpc } from "../packages/sdk/index.js";
import { checkDashboard } from "./check-dashboard.js";

const checkSmoke = process.argv.includes("--check-smoke");
const check = process.argv.includes("--check") || checkSmoke;
const root = new URL("../", import.meta.url);
if (!check) {
  for (const name of ["telegram.env", "advice.env"]) {
    try {
      process.loadEnvFile(fileURLToPath(new URL(".depthcommit/" + name, root)));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}
const manifest = JSON.parse(await readFile(new URL("deployments/sepolia.json", root), "utf8"));
const contracts = manifest.contracts;
const rpcUrl = process.env.RPC_URL ?? manifest.rpc;
const rpc = createRpc(rpcUrl);
if (Number(await rpc("eth_chainId")) !== manifest.chainId) throw new Error("Expected Sepolia RPC");
const finalized = await rpc("eth_getBlockByNumber", ["finalized", false]);
if (!finalized || Number(finalized.number) < manifest.startBlock) throw new Error("Deployment is not finalized");

const smoke = checkSmoke ? JSON.parse(await readFile(new URL("deployments/sepolia-smoke.json", root), "utf8")) : null;
if (smoke && (!smoke.oldPermitRejected || Number(finalized.number) < smoke.transactions.pause.block)) {
  throw new Error("Public smoke test is incomplete or its pause transaction is awaiting finality");
}

const folder = check ? await mkdtemp(join(tmpdir(), "depthcommit-sepolia-dashboard-")) : undefined;
const env = {
  ...process.env, RPC_URL: rpcUrl, START_BLOCK: String(manifest.startBlock), HOST: "127.0.0.1",
  PORT: check ? "0" : (process.env.PORT ?? "8787"),
  STATE_PATH: check ? join(folder, "state.json") : (process.env.STATE_PATH ?? ".depthcommit/sepolia.json"),
  REGISTRY_ADDRESS: contracts.MigrationRegistry.address, ROUTER_ADDRESS: contracts.DepthCommitRouter.address,
  AUCTION_ADDRESS: contracts.LiquidityAuction.address, POSITION_MANAGER_ADDRESS: manifest.positionManager,
  V4_STATE_VIEW_ADDRESS: manifest.stateView, V4_TOKEN_METADATA: JSON.stringify(manifest.demoTokenMetadata ?? {}), VAULT_ADDRESS: contracts.CommitmentVault.address,
};
if (check) {
  for (const name of ["WEBHOOK_URL", "DISCORD_WEBHOOK_URL", "TELEGRAM_BOT_TOKEN"]) delete env[name];
}

const controller = new AbortController();
const children = [];
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => controller.abort());

function launch(entry, stdout = "inherit") {
  const child = spawn(process.execPath, [entry], { cwd: root, env, stdio: ["ignore", stdout, "inherit"] });
  children.push(child);
  return child;
}

function waitForStop(child) {
  return once(child, "exit").then(([code, signal]) => {
    throw new Error("Service stopped (" + (signal ?? code) + ")");
  });
}

async function ready(base) {
  const deadline = Date.now() + 45_000;
  const requiredBlock = smoke?.transactions.pause.block ?? Number(finalized.number);
  while (Date.now() < deadline && !controller.signal.aborted) {
    try {
      const response = await fetch(base + "/api/state", { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        const state = await response.json();
        const routeChecked = !smoke || state.routes[smoke.route]?.block >= smoke.transactions.pause.block;
        if (Number(state.chainId) === manifest.chainId && state.nextBlock > requiredBlock && routeChecked) {
          const dashboard = await fetch(base, { signal: AbortSignal.timeout(2000) });
          if (dashboard.ok && (await dashboard.text()).includes("<title>DepthCommit</title>")) return state;
        }
      }
    } catch (error) {
      if (error.name !== "TypeError" && error.name !== "TimeoutError") throw error;
    }
    await delay(300, null, { signal: controller.signal });
  }
  throw new Error("Sepolia indexer did not reach the finalized block");
}

try {
  const worker = launch("apps/workers/src/index.js");
  if (!check && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID && env.ADVISE_API_KEY && env.ADVISE_MODEL) {
    launch("apps/workers/src/telegram-support/index.js");
  }
  const server = launch("apps/api/server.js", "pipe");
  const listening = new Promise((resolve) => {
    let output = "";
    server.stdout.on("data", (chunk) => {
      output = (output + chunk).slice(-2048);
      const match = /port: (\d+)/.exec(output);
      if (match) resolve("http://127.0.0.1:" + match[1]);
    });
  });
  const stopped = Promise.race([waitForStop(worker), waitForStop(server)]);
  const cancelled = once(controller.signal, "abort");
  const startupTimeout = delay(12_000, null, { ref: false, signal: controller.signal }).then(() => {
    throw new Error("Sepolia dashboard did not start");
  });
  const base = await Promise.race([listening, stopped, cancelled, startupTimeout]);
  if (!controller.signal.aborted) {
    if (check) {
      const state = await Promise.race([ready(base), stopped]);
      if (smoke) {
        for (const [step, type] of [["open", "Opened"], ["bid", "BidPlaced"], ["lock", "Activated"],
          ["swap", "SwapExecuted"], ["pause", "PolicyUpdated"]]) {
          assert.ok(state.events.some((event) => event.tx === smoke.transactions[step].hash && event.type === type),
            "Missing finalized " + type + " event");
        }
        assert.equal(state.routes[smoke.route]?.status, "paused");
        assert.equal(state.routes[smoke.route]?.version, "3");
        if (process.argv.includes("--browser")) {
          await checkDashboard(base, join(folder, "chrome"), [smoke.transactions.swap.hash, smoke.transactions.pause.hash]);
        }
      }
      console.log("Sepolia dashboard verified through block", state.nextBlock - 1, "with", state.events.length, "audit events");
    } else {
      console.log("Sepolia dashboard " + base);
      await Promise.race([stopped, cancelled]);
    }
  }
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  controller.abort();
  await Promise.all(children.map(async (child) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, "exit");
  }));
  if (folder) await rm(folder, { recursive: true });
}

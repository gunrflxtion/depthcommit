import { execFile as execute, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createRpc } from "../packages/sdk/index.js";
import { checkDashboard } from "./check-dashboard.js";

const execFile = promisify(execute);
const folder = await mkdtemp(join(tmpdir(), "depthcommit-demo-"));
const controller = new AbortController();
const children = [];

function launch(file, args, env = process.env) {
  const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  return child;
}

async function listen(child, pattern) {
  let output = "";
  const port = new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      output = (output + chunk).slice(-4096);
      const match = pattern.exec(output);
      if (match) resolve(Number(match[1]));
    });
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error("Service stopped before listening (exit " + code + ")")));
  });
  return Promise.race([port, delay(10_000, null, { ref: false, signal: controller.signal }).then(() => {
    throw new Error("Service startup timed out");
  })]);
}

async function ensureIndexed(api) {
  for (let i = 0; i < 80; i += 1) {
    const response = await fetch(api + "/api/state", { signal: AbortSignal.timeout(1500) });
    const state = await response.json();
    const health = Object.values(state.routes).some(({ status }) => status === "within-pool-policy");
    const events = new Set(state.events.map(({ type }) => type));
    if (health && ["Opened", "Activated", "SwapExecuted"].every((type) => events.has(type))) {
      const dashboard = await fetch(api, { signal: AbortSignal.timeout(1500) });
      if (dashboard.ok) return state.events.find(({ type }) => type === "SwapExecuted");
    }
    await delay(250, null, { signal: controller.signal });
  }
  throw new Error("Demo worker did not index the seeded auction and swap");
}

async function verifyRollback(api, tx, primary, alternate) {
  for (let i = 0; i < 40; i += 1) {
    const response = await fetch(api + "/api/state", { signal: AbortSignal.timeout(1500) });
    const { events, routes } = await response.json();
    const entries = events.filter((event) => event.tx === tx);
    const fallback = entries.find(({ type }) => type === "FallbackUsed");
    const swap = entries.find(({ type }) => type === "SwapExecuted");
    const paused = routes[primary]?.status === "paused" && routes[primary].version === "4";
    const healthy = routes[alternate]?.status === "within-pool-policy";
    if (paused && healthy && fallback?.details.primaryRoute === primary
      && fallback.details.fallbackRoute === alternate && swap?.details.route === alternate) return;
    await delay(250, null, { signal: controller.signal });
  }
  throw new Error("Rollback and fallback were not reflected in finalized state");
}

async function run() {
  const anvil = launch("anvil", ["--host", "127.0.0.1", "--port", "0", "--chain-id", "31337"]);
  const port = await listen(anvil, /Listening on 127\.0\.0\.1:(\d+)/);
  const rpcUrl = "http://127.0.0.1:" + port;
  const rpc = createRpc(rpcUrl);
  const [sender] = await rpc("eth_accounts");

  async function send(request, name) {
    const estimate = BigInt(await rpc("eth_estimateGas", [request]).catch((error) => {
      throw new Error(name + ": " + error.message);
    }));
    const gas = "0x" + (estimate * 12n / 10n).toString(16);
    const hash = await rpc("eth_sendTransaction", [{ ...request, gas }]);
    for (let i = 0; i < 40; i += 1) {
      const receipt = await rpc("eth_getTransactionReceipt", [hash]);
      if (receipt?.status === "0x1") return hash;
      if (receipt) throw new Error("Local transaction reverted at " + name + " (" + hash + ")");
      await delay(100, null, { signal: controller.signal });
    }
    throw new Error("Local transaction was not mined at " + name + " (" + hash + ")");
  }

  await execFile("bash", [
    "script/with-v4-artifacts.sh", "forge", "script", "contracts/script/Demo.s.sol:Demo", "--rpc-url", rpcUrl,
    "--sender", sender, "--non-interactive", "--json",
  ], {
    env: { ...process.env, FOUNDRY_BROADCAST: join(folder, "broadcast"), FOUNDRY_CACHE_PATH: join(folder, "cache") },
    signal: controller.signal, timeout: 90_000, maxBuffer: 4_000_000,
  });

  const manifest = JSON.parse(await readFile(join(folder, "broadcast", "Demo.s.sol", "31337", "dry-run", "run-latest.json"),
    "utf8"));
  const scenario = manifest.transactions.find(({ contractName, transactionType }) =>
    contractName === "DemoScenario" && transactionType === "CREATE").contractAddress;
  for (const [index, { transaction, contractName }] of manifest.transactions.entries()) {
    const { from, to, input, value } = transaction;
    await send({ from, to, data: input, value }, contractName ?? String(index));
  }
  const call = async (contract, signature, ...args) => {
    const callResult = await execFile("cast", ["call", "--rpc-url", rpcUrl, contract, signature, ...args], {
      signal: controller.signal,
    });
    return callResult.stdout.trim();
  };
  const [registry, router, auction, executor, fallbackExecutor] = await Promise.all([
    call(scenario, "registry()(address)"), call(scenario, "router()(address)"),
    call(scenario, "auction()(address)"), call(scenario, "executor()(address)"),
    call(scenario, "fallbackExecutor()(address)"),
  ]);
  const [vault, route, fallbackRoute] = await Promise.all([
    call(auction, "vault()(address)"), call(executor, "routeId()(bytes32)"), call(fallbackExecutor, "routeId()(bytes32)"),
  ]);
  const invoke = async (signature, description) => {
    const { stdout } = await execFile("cast", ["sig", signature]);
    return send({ from: sender, to: scenario, data: stdout.trim() }, description);
  };

  await rpc("evm_increaseTime", [20]);
  await rpc("evm_mine");
  const txHash = await invoke("activateAndSwap()", "activate and swap");
  await rpc("anvil_mine", ["0x46"]);

  const env = {
    ...process.env, HOST: "127.0.0.1", PORT: process.env.DEMO_PORT ?? "0", RPC_URL: rpcUrl,
    STATE_PATH: join(folder, "state.json"), START_BLOCK: "1", REGISTRY_ADDRESS: registry, ROUTER_ADDRESS: router,
    AUCTION_ADDRESS: auction, VAULT_ADDRESS: vault, ROUTE_IDS: [route, fallbackRoute].join(","), WEBHOOK_URL: "", WEBHOOK_SECRET: "",
    DISCORD_WEBHOOK_URL: "", TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "",
  };
  const server = launch(process.execPath, ["apps/api/server.js"], env);
  const apiPort = await listen(server, /port: (\d+)/);
  const worker = launch(process.execPath, ["apps/workers/src/index.js"], env);
  const api = "http://127.0.0.1:" + apiPort;
  const swap = await ensureIndexed(api);
  console.log("DepthCommit demo " + api);
  console.log("Indexed auction activation and swap " + txHash);

  if (process.argv.includes("--check")) {
    const block = await rpc("eth_getBlockByNumber", ["latest", false]);
    const quote = new URLSearchParams({
      route, trader: scenario, version: "2", amountIn: "1000000000000", minOut: "900000000000",
    });
    const quoteResponse = await fetch(api + "/api/quote?" + quote, { signal: AbortSignal.timeout(5000) });
    if (!quoteResponse.ok || BigInt((await quoteResponse.json()).amountOut) < 900000000000n) {
      throw new Error("Could not simulate the remaining canary volume");
    }

    const benchmark = new URLSearchParams({ tx: txHash, route, quoted: swap.details.amountOut });
    const benchmarkResponse = await fetch(api + "/api/benchmark?" + benchmark, { signal: AbortSignal.timeout(5000) });
    if (!benchmarkResponse.ok || (await benchmarkResponse.json())[0]?.difference !== "0") {
      throw new Error("Benchmark could not recover the executed swap");
    }

    const [manager, stateView, currencies] = await Promise.all([
      call(executor, "manager()(address)"),
      call(executor, "stateView()(address)"),
      call(executor, "assets(bytes32)(address,address)", route),
    ]);
    const [token0, token1] = currencies.split(/\s+/);
    const fork = await execFile("forge", ["test", "--match-contract", "V4ForkTest"], {
      signal: controller.signal, timeout: 30_000,
      env: {
        ...process.env, DEPTHCOMMIT_TESTNET_FORK_RPC: rpcUrl, DEPTHCOMMIT_FORK_BLOCK: BigInt(block.number).toString(),
        DEPTHCOMMIT_FORK_MANAGER: manager, DEPTHCOMMIT_FORK_STATE_VIEW: stateView,
        DEPTHCOMMIT_FORK_TOKEN0: token0, DEPTHCOMMIT_FORK_TOKEN1: token1,
        DEPTHCOMMIT_FORK_FEE: "500", DEPTHCOMMIT_FORK_TICK_SPACING: "10",
      },
    });
    if (!fork.stdout.includes("[PASS] testReadsInitializedHooklessPoolOnFork")) {
      throw new Error("Local fork test did not execute");
    }
    console.log("Quote, receipt benchmark and local fork passed");
    if (process.argv.includes("--browser")) await checkDashboard(api, join(folder, "chrome"));
  }

  if (process.argv.includes("--check") || process.argv.includes("--rollback")) {
    const fallbackTx = await invoke("drillRollback()", "pause, revoke and execute fallback");
    await rpc("anvil_mine", ["0x46"]);
    await verifyRollback(api, fallbackTx, route, fallbackRoute);
    console.log("Paused and stale primary permits rejected; fallback swap indexed " + fallbackTx);
  }

  if (!process.argv.includes("--check")) {
    await Promise.race([
      once(controller.signal, "abort"),
      ...[anvil, server, worker].map((child) => once(child, "exit").then(() => {
        if (!controller.signal.aborted) throw new Error("A demo service stopped");
      })),
    ]);
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => controller.abort());
try {
  await run();
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(error.stderr || error.message);
    process.exitCode = 1;
  }
} finally {
  controller.abort();
  await Promise.all(children.map(async (child) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, "exit");
  }));
  await rm(folder, { recursive: true });
}

import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

async function until(check, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error("Browser check timed out");
}

export async function checkDashboard(url, profile, transactions = []) {
  const chrome = spawn(process.env.DEPTHCOMMIT_CHROME ?? "google-chrome", [
    "--headless", "--remote-debugging-port=0", "--disable-background-networking",
    "--no-first-run", "--user-data-dir=" + profile, url,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let logs = "";
  let launchError;
  chrome.once("error", (error) => { launchError = error; });
  chrome.stderr.on("data", (chunk) => { logs = (logs + chunk).slice(-8000); });
  let socket;

  try {
    const port = await until(() => {
      if (launchError) throw launchError;
      if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error(logs);
      return /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1];
    });
    const endpoint = "http://127.0.0.1:" + port + "/json/list";
    const page = await until(async () => {
      const targets = await (await fetch(endpoint, { signal: AbortSignal.timeout(2000) })).json();
      return targets.find(({ type, url: target }) => type === "page" && target === url + "/");
    });
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, "open", { signal: AbortSignal.timeout(5000) });

    let sequence = 0;
    const pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      pending.get(message.id)?.(message);
    });

    async function evaluate(expression) {
      const id = ++sequence;
      const response = new Promise((resolve) => pending.set(id, resolve));
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
      try {
        const message = await Promise.race([
          response,
          delay(4000, null, { ref: false }).then(() => { throw new Error("Chrome did not respond"); }),
        ]);
        if (message.error || message.result.exceptionDetails) throw new Error("Could not evaluate: " + expression);
        return message.result.result.value;
      } finally {
        pending.delete(id);
      }
    }

    if (transactions.length) {
      const expected = transactions.map((hash) => "https://sepolia.etherscan.io/tx/" + hash);
      await until(() => evaluate(`${JSON.stringify(expected)}.every((url) =>
        Array.from(document.querySelectorAll("#events a")).some((link) =>
          link.href === url && link.target === "_blank" && link.rel.includes("noopener")))`));
      console.log("Chrome verified Sepolia transaction links");
      return;
    }

    await until(() => evaluate('document.querySelector("#chat-toggle")?.getAttribute("aria-expanded") === "false"'));
    await evaluate('document.querySelector("#chat-toggle").click()');
    await until(() => evaluate('!document.querySelector("#advice-chat").hidden && getComputedStyle(document.querySelector("#advice-chat")).position === "fixed"'));
    await evaluate('document.querySelector("#advice-chat").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
    await until(() => evaluate('document.querySelector("#advice-chat").hidden'));
    await until(() => evaluate('document.querySelector("#auctions")?.textContent.includes("locked")'));
    await until(() => evaluate('document.querySelector("#load-swap")?.disabled === false'));
    await evaluate('document.querySelector("#load-swap").click()');
    await evaluate('document.querySelector("button[value=quote]").click()');
    await until(() => evaluate('document.querySelector("#benchmark-result").textContent.startsWith("Quoted output")'));
    await evaluate('document.querySelector("#compare").click()');
    await until(() => evaluate('document.querySelector("#benchmark-result").textContent.includes("· Difference ")'));
    await evaluate('document.querySelector("button[value=routing]").click()');
    await until(() => evaluate('document.querySelector("#benchmark-result").textContent === "ALLOW · simulation succeeded"'));
    console.log("Chrome dashboard quote, receipt and read-only routing passed");
  } finally {
    socket?.close();
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill();
      await once(chrome, "exit");
    }
  }
}

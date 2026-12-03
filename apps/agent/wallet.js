const form = document.querySelector("#plan");
const operation = document.querySelector("#operation");
const bidFields = document.querySelector("#bid-fields");
const reviewPane = document.querySelector("#review");
const summary = document.querySelector("#summary");
const status = document.querySelector("#status");
const submit = document.querySelector("#prepare");
const walletMethod = document.querySelector("#wallet-method");
const terminalAddress = document.querySelector("#terminal-address");
const terminalWallet = document.querySelector("#terminal-wallet");
const terminalHandoff = document.querySelector("#terminal-handoff");
const terminalTransaction = document.querySelector("#terminal-transaction");
const connect = document.querySelector("#connect");
let account;
let review;
let waiting = false;
let jobId;
let signingMethod;

async function api(path, input) {
  const response = await fetch("/api/" + path, input === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function wallet(method, params) {
  if (typeof window.ethereum?.request !== "function") throw new Error("Connect a browser wallet to this agent app");
  return window.ethereum.request({ method, params });
}

async function checkWallet() {
  if (BigInt(await wallet("eth_chainId")) !== 11155111n) throw new Error("Switch your wallet to Sepolia");
  const [current] = await wallet("eth_accounts");
  if (!current || current.toLowerCase() !== account) throw new Error("Connect the wallet used for the review");
}

connect.addEventListener("click", async () => {
  try {
    const [current] = await wallet("eth_requestAccounts");
    account = current?.toLowerCase();
    await checkWallet();
    status.textContent = "Wallet connected · " + account;
  } catch (error) {
    status.textContent = error.message;
  }
});

function updateSigningMethod() {
  const terminal = walletMethod.value === "terminal";
  terminalWallet.hidden = !terminal;
  connect.hidden = terminal;
  document.querySelector("#confirm").textContent = terminal ? "Confirm and prepare wallet payload" : "Confirm and open wallet";
}

walletMethod.addEventListener("change", updateSigningMethod);

function auctionSummary(state) {
  const format = (time) => new Date(time * 1000).toLocaleString(undefined, {
    dateStyle: "medium", timeStyle: "long",
  });
  const prefix = "Auction #" + state.auctionId + " · " + state.stage;
  if (state.stage !== "bidding") return prefix + " · Winner selection unavailable";
  if (state.selectionOpen) return prefix + " · Winner selection open until " + format(state.latestSelectionTime);
  if (state.now > state.latestSelectionTime) {
    return prefix + " · Winner selection closed at " + format(state.latestSelectionTime);
  }
  return prefix + " · Winner selection opens " + format(state.bidEnd)
    + " · Closes " + format(state.latestSelectionTime);
}

document.querySelector("#auction-status").addEventListener("click", async () => {
  try {
    const id = form.elements.namedItem("id").value.trim();
    const state = await api("auction-status?id=" + encodeURIComponent(id));
    status.textContent = auctionSummary(state);
  } catch (error) {
    status.textContent = error.message;
  }
});

if (window.location?.search) {
  const query = new URLSearchParams(window.location.search);
  for (const field of ["id", "tokenId"]) {
    const value = query.get(field);
    if (/^\d+$/.test(value ?? "")) form.elements.namedItem(field).value = value;
  }
  const sender = query.get("sender");
  if (/^0x[0-9a-f]{40}$/i.test(sender ?? "")) {
    terminalAddress.value = sender;
    walletMethod.value = "terminal";
    updateSigningMethod();
  }
  const action = query.get("operation");
  if (Array.from(operation.options).some((option) => option.value === action)) {
    operation.value = action;
    bidFields.hidden = action !== "bid";
    bidFields.disabled = bidFields.hidden;
  }
}

operation.addEventListener("change", () => {
  bidFields.hidden = operation.value !== "bid";
  bidFields.disabled = bidFields.hidden;
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const action = operation.value;
    const fields = Object.fromEntries(new FormData(form));
    if (action === "advance") {
      const state = await api("auction-status?id=" + encodeURIComponent(fields.id));
      if (!state.selectionOpen) {
        status.textContent = auctionSummary(state);
        return;
      }
    }
    signingMethod = walletMethod.value === "terminal" ? "terminal" : "browser";
    if (signingMethod === "terminal") {
      const entered = terminalAddress.value.trim();
      if (!/^0x[0-9a-f]{40}$/i.test(entered)) throw new Error("Enter the public address of your Sepolia wallet");
      account = entered.toLowerCase();
    } else {
      await checkWallet();
    }
    terminalHandoff.hidden = true;
    fields.bidder = account;
    const bid = action === "bid";
    if (!bid) fields.operation = action;
    ({ jobId } = await api("plan", { tool: bid ? "depthcommit_authorize_bid" : "depthcommit_authorize_auction", fields }));
    status.textContent = "Checking the transaction against Sepolia…";
    waiting = true;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = waiting;
  }
});

document.querySelector("#decline").addEventListener("click", async () => {
  try {
    await api("confirm", { id: review.id, confirm: false });
    reviewPane.hidden = true;
  } catch (error) {
    status.textContent = error.message;
  }
});

document.querySelector("#confirm").addEventListener("click", async () => {
  try {
    if (!waiting || !review) return;
    if (signingMethod === "browser") await checkWallet();
    if (!waiting) return;
    const id = review.id;
    reviewPane.hidden = true;
    waiting = false;
    await api("confirm", { id, confirm: true });
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const state = await api("review");
      if (state.jobId !== jobId) throw new Error("Review changed; prepare it again");
      if (state.error) throw new Error(state.error);
      if (state.result) {
        const { transaction, confirmed, chainId } = state.result;
        if (!confirmed || chainId !== 11155111 || transaction.from !== account) throw new Error("Wallet review mismatch");
        if (signingMethod === "terminal") {
          terminalTransaction.textContent = JSON.stringify({ chainId, ...transaction }, null, 2);
          terminalHandoff.hidden = false;
          status.textContent = "Approved · Sign and submit from your terminal wallet";
          return;
        }
        await checkWallet();
        const tx = await wallet("eth_sendTransaction", [transaction]);
        status.textContent = "Submitted: " + tx;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("MCP review timed out");
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

async function refresh() {
  try {
    if (!waiting) return;
    const state = await api("review");
    if (state.jobId !== jobId || state.error) {
      waiting = false;
      reviewPane.hidden = true;
      submit.disabled = false;
      status.textContent = state.error ?? "Review changed; prepare it again";
    } else if (state.review) {
      review = state.review;
      summary.textContent = review.message;
      reviewPane.hidden = false;
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    setTimeout(refresh, 500);
  }
}

refresh();

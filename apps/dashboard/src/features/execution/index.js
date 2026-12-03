const benchmark = document.querySelector("#benchmark-form");
const result = document.querySelector("#benchmark-result");
const compare = document.querySelector("#compare");
const loadSwap = document.querySelector("#load-swap");
const quoteFields = ["route", "trader", "version", "amountIn", "minOut"];
let latestSwap;
let quote;

function formValues() {
  return Object.fromEntries(new FormData(benchmark));
}

function updateCompare() {
  const fields = formValues();
  compare.disabled = !quote || !fields.tx || quoteFields.some((field) => fields[field] !== quote.fields[field]);
}

benchmark.addEventListener("input", updateCompare);

loadSwap.addEventListener("click", () => {
  if (!latestSwap) return;
  const { event, policy } = latestSwap;
  const { route, trader, amountIn } = event.details;
  for (const [field, value] of Object.entries({
    route, trader, amountIn, version: policy?.version ?? "", minOut: "1", tx: event.tx,
  })) {
    benchmark.elements.namedItem(field).value = value;
  }
  updateCompare();
});

async function request(path, query) {
  const response = await fetch(path + "?" + new URLSearchParams(query), { signal: AbortSignal.timeout(15_000) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Request failed");
  return body;
}

benchmark.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = formValues();
  const action = event.submitter?.value ?? "quote";
  result.textContent = action === "compare" ? "Reading swap receipt…" : "Simulating quote…";

  try {
    if (action === "compare") {
      if (!quote || compare.disabled) throw new Error("Simulate a quote before comparing");
      const swaps = await request("/api/benchmark", { tx: fields.tx, route: fields.route, quoted: quote.amountOut });
      const matching = swaps.filter(({ details }) => (
        details.trader === fields.trader.toLowerCase() && BigInt(details.amountIn) === BigInt(fields.amountIn)
      ));
      if (!matching.length) throw new Error("No receipt swap matches this trader and input amount");
      result.textContent = matching.map(({ details, difference }) => (
        "Quoted " + quote.amountOut + " · Executed " + details.amountOut + " · Difference " + difference
      )).join(" | ");
      return;
    }

    if (action === "routing") {
      const query = Object.fromEntries(quoteFields.map((field) => [field, fields[field]]));
      if (fields.fallbackRoute) {
        query.fallbackRoute = fields.fallbackRoute;
        query.fallbackVersion = fields.fallbackVersion;
      }
      const verdict = await request("/api/routing", query);
      result.textContent = verdict.decision + " · " + verdict.reason.replaceAll("_", " ");
      return;
    }
    const query = Object.fromEntries(quoteFields.map((field) => [field, fields[field]]));
    quote = null;
    updateCompare();
    quote = { ...await request("/api/quote", query), fields };
    result.textContent = "Quoted output " + quote.amountOut + " at block " + quote.block;
  } catch (error) {
    result.textContent = error.message;
  } finally {
    updateCompare();
  }
});

export function showLatestSwap(state) {
  const swap = state.events.findLast(({ type }) => type === "SwapExecuted");
  latestSwap = swap && { event: swap, policy: state.routes[swap.details.route] };
  loadSwap.disabled = !latestSwap;
}

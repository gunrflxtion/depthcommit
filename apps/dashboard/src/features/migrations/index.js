import { render } from "../../table.js";

const table = document.querySelector("#routes");
const form = document.querySelector("#migration-form");
const result = document.querySelector("#migration-result");

export function showMigrations(routes) {
  render(table, Object.values(routes).map(({ route, status, version, tick, liquidity, suggestedAction }) => (
    [route, status.replaceAll("-", " "), version, tick, liquidity, suggestedAction]
  )), "No route snapshots", 6);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  result.textContent = "Preparing transaction…";
  try {
    const response = await fetch("/api/migrations/plan?" + new URLSearchParams(new FormData(form)));
    const plan = await response.json();
    if (!response.ok) throw new Error(plan.error);
    result.textContent = JSON.stringify(plan);
  } catch (error) {
    result.textContent = error.message;
  }
});

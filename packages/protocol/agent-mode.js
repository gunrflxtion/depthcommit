export function agentMode(value = "ADVISE") {
  if (value !== "ADVISE" && value !== "AUTHORIZE") throw new Error("Invalid agent mode");
  return value;
}

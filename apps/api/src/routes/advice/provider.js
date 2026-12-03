export async function providerReply(env, messages, options = {}) {
  if (!env.ADVISE_API_KEY || !env.ADVISE_MODEL) {
    throw Object.assign(new Error("Configure the ADVISE provider first"), { status: 503 });
  }
  const base = (env.ADVISE_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const response = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + env.ADVISE_API_KEY },
    body: JSON.stringify({ model: env.ADVISE_MODEL, messages, ...options }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("ADVISE provider unavailable");
  const result = await response.json();
  const content = result.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("ADVISE provider returned an empty response");
  return content;
}

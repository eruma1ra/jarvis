// The model through Neuronet Desktop: every Claude run of Jarvis talks to 127.0.0.1:<port>, and this forwards to the desktop
// gateway's model proxy (Clean mode) with the person's desktop token, so the spend goes to Neuronet, not the Claude subscription.
// The proxy takes only what its price table prices: Claude Code's other betas and the body fields behind them are cut here.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const NEURONET_PORT = 3213;
const UPSTREAM = "https://desktop.neuronet.xsolla.com/v1/desktop/model-proxy";
const BETAS = new Set(["interleaved-thinking-2025-05-14"]);
const APP_DIRS = ["com.xsolla.neuronet.desktop.beta", "com.xsolla.neuronet.desktop"].map((d) => join(homedir(), "Library/Application Support", d, "neuronet/auth.json"));

/** The freshest desktop token on this Mac: the app rewrites it, so it is read on every request. */
export function desktopToken(files = APP_DIRS): string {
  let best = { key: "", exp: 0 };
  for (const f of files) {
    if (!existsSync(f)) continue;
    try {
      const key = JSON.parse(readFileSync(f, "utf8")).neuronet?.key as string;
      const exp = JSON.parse(Buffer.from(key.split(".")[1]!, "base64url").toString()).exp as number;
      if (exp > best.exp) best = { key, exp };
    } catch {}
  }
  if (!best.key || best.exp * 1000 < Date.now()) throw new Error("no live Neuronet Desktop token: open Neuronet Desktop and sign in");
  return best.key;
}

export const keepBetas = (header: string | null) => (header ?? "").split(",").map((s) => s.trim()).filter((b) => BETAS.has(b)).join(",");

/** Drops what Vertex refuses without the cut betas ("Extra inputs are not permitted"). */
export function cleanBody(body: any) {
  delete body.context_management;
  delete body.output_config;
  for (const m of body.messages ?? []) delete m.output_config;
  if (body.thinking?.display && !["summarized", "omitted"].includes(body.thinking.display)) body.thinking.display = "summarized"; // Vertex takes only these two
  for (const t of body.tools ?? []) { delete t.defer_loading; delete t.input_examples; delete t.allowed_callers; }
  return body;
}

const json = (status: number, message: string) => Response.json({ type: "error", error: { type: "api_error", message } }, { status });

export function neuronetProxy(log: (...a: unknown[]) => void, port = NEURONET_PORT, upstream = UPSTREAM, token = () => desktopToken()) {
  return Bun.serve({
    hostname: "127.0.0.1", port, idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== "POST" || !url.pathname.startsWith("/v1/messages")) return Response.json({}); // Claude Code's side calls
      let key: string;
      try { key = token(); } catch (e) { log("neuronet", String(e)); return json(401, String(e)); }
      const headers = new Headers({ "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" });
      const betas = keepBetas(req.headers.get("anthropic-beta"));
      if (betas) headers.set("anthropic-beta", betas);
      const accept = req.headers.get("accept");
      if (accept) headers.set("accept", accept);
      const res = await fetch(upstream + url.pathname + url.search, { method: "POST", headers, body: JSON.stringify(cleanBody(await req.json())) });
      if (!res.ok && res.status !== 429) log("neuronet", res.status, (await res.clone().text()).slice(0, 300));
      const out = new Headers({ "content-type": res.headers.get("content-type") ?? "application/json" });
      for (const h of ["retry-after", "x-should-retry", "request-id"]) { const v = res.headers.get(h); if (v) out.set(h, v); }
      return new Response(res.body, { status: res.status, headers: out });
    },
  });
}

// The model with a spare road: every Claude run of Jarvis talks to 127.0.0.1:<port>. A request goes first to Anthropic as it came,
// on his own Claude login (the subscription). When the subscription refuses (401/403/429/5xx: login, limit, down), the request and the
// next ones of that login for COOL_MS go to the Neuronet Desktop gateway's model proxy (Clean mode) with his desktop token instead.
// That proxy takes only what its price table prices: Claude Code's other betas and the body fields behind them are cut there.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ME } from "./me";

export const NEURONET_PORT = 3213;
/** neuronetOnly: Jarvis's own runs never use the subscription; a work task (his real work) is the exception. */
export const neuronetOnly = (cfg: { neuronet?: boolean; neuronetOnly?: boolean }, task = false) => !!(cfg.neuronet && cfg.neuronetOnly) && !task;
const UPSTREAM = ME.neuronet?.proxy ?? "";
const ANTHROPIC = "https://api.anthropic.com";
const COOL_MS = 10 * 60_000;
/** Anthropic answers that mean "the subscription is not here now", not "this request is wrong". */
const DOWN = (status: number) => status === 401 || status === 403 || status === 429 || status >= 500;
const BETAS = new Set(["interleaved-thinking-2025-05-14"]);
const APP_DIRS = (ME.neuronet?.apps ?? []).map((d) => join(homedir(), "Library/Application Support", d, "neuronet/auth.json"));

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
  // Tools added mid-talk (claude.ai connectors on his login) come as content blocks only Anthropic takes: into `tools` they go.
  const names = new Set((body.tools ?? []).map((t: any) => t.name));
  for (const m of body.messages ?? []) {
    if (!Array.isArray(m.content)) continue;
    for (const c of m.content) {
      const def = c.type === "tool_addition" ? c.tool?.definition : undefined;
      if (def?.name && !names.has(def.name)) { names.add(def.name); (body.tools ??= []).push(def); }
    }
    m.content = m.content.filter((c: any) => c.type !== "tool_addition" && c.type !== "tool_removal");
    if (!m.content.length) m.content = [{ type: "text", text: "." }];
  }
  if (body.thinking?.display && !["summarized", "omitted"].includes(body.thinking.display)) body.thinking.display = "summarized"; // Vertex takes only these two
  for (const t of body.tools ?? []) { delete t.defer_loading; delete t.input_examples; delete t.allowed_callers; }
  return body;
}

const json = (status: number, message: string) => Response.json({ type: "error", error: { type: "api_error", message } }, { status });

function answer(res: Response) {
  const out = new Headers({ "content-type": res.headers.get("content-type") ?? "application/json" });
  for (const h of ["retry-after", "x-should-retry", "request-id"]) { const v = res.headers.get(h); if (v) out.set(h, v); }
  return new Response(res.body, { status: res.status, headers: out });
}

type Opts = { port?: number; upstream?: string; anthropic?: string; token?: () => string; coolMs?: number };

export function neuronetProxy(log: (...a: unknown[]) => void, o: Opts = {}) {
  const { port = NEURONET_PORT, upstream = UPSTREAM, anthropic = ANTHROPIC, token = () => desktopToken(), coolMs = COOL_MS } = o;
  // Paused until, per login (hash of the bearer): a blocked account or a dead token on one login must not move the others off the subscription.
  const down = new Map<string, number>();
  const login = (req: Request) => new Bun.CryptoHasher("sha256").update(req.headers.get("authorization") ?? "").digest("hex").slice(0, 8);
  const roads = { subscription: 0, neuronet: 0 }; // requests by road since start: GET /stats (the log holds only refusals)

  async function viaAnthropic(req: Request, path: string, body: string): Promise<Response | undefined> {
    const headers = new Headers(req.headers);
    for (const h of ["host", "content-length", "connection", "accept-encoding"]) headers.delete(h);
    let res: Response;
    // A network error is not a refusal (44 of 70 moves on 2026-11-17 were blips): the answer is a 529, which Claude Code
    // retries by itself, and nothing moves to Neuronet. ponytail: Anthropic alone unreachable by network never falls over; count misses if it happens.
    try { res = await fetch(anthropic + path, { method: "POST", headers, body }); }
    catch (e) { log("model", "сеть до подписки, повтор без Neuronet:", String(e).slice(0, 120)); return json(529, String(e)); }
    if (!DOWN(res.status)) return res;
    const who = login(req); // which login, without the secret
    down.set(who, Date.now() + coolMs);
    log("model", `подписка не ответила (${res.status}, вход ${who}, ${path}), ${coolMs / 60_000} мин через Neuronet:`, (await res.text()).slice(0, 200));
    return undefined;
  }

  async function viaNeuronet(req: Request, path: string, body: string) {
    let key: string;
    try { key = token(); } catch (e) { log("neuronet", String(e)); return json(401, String(e)); }
    const headers = new Headers({ "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" });
    const betas = keepBetas(req.headers.get("anthropic-beta"));
    if (betas) headers.set("anthropic-beta", betas);
    const accept = req.headers.get("accept");
    if (accept) headers.set("accept", accept);
    try {
      const res = await fetch(upstream + path, { method: "POST", headers, body: JSON.stringify(cleanBody(JSON.parse(body))) });
      if (!res.ok && res.status !== 429) log("neuronet", res.status, (await res.clone().text()).slice(0, 300));
      return res;
    } catch (e) { log("neuronet", String(e)); return json(529, String(e)); } // Claude Code retries a 529
  }

  return Bun.serve({
    hostname: "127.0.0.1", port, idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/stats") return Response.json({ ...roads, paused: Object.fromEntries([...down].filter(([, t]) => t > Date.now()).map(([w, t]) => [w, t - Date.now()])) });
      if (req.method !== "POST" || !url.pathname.startsWith("/v1/messages")) return Response.json({}); // Claude Code's side calls
      const path = url.pathname + url.search, body = await req.text();
      // Only a Claude login (an OAuth token) is tried at Anthropic. A placeholder key or bearer (Hindsight's "via-neuronet")
      // goes to Neuronet at once, and its refusal never moves the others off the subscription.
      const mine = /^Bearer sk-ant-oat/.test(req.headers.get("authorization") ?? "");
      if (mine && Date.now() >= (down.get(login(req)) ?? 0)) { const res = await viaAnthropic(req, path, body); if (res) { roads.subscription++; return answer(res); } }
      roads.neuronet++;
      return answer(await viaNeuronet(req, path, body));
    },
  });
}

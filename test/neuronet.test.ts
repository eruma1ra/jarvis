import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanBody, desktopToken, keepBetas, neuronetProxy } from "../src/neuronet";

const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;

test("keeps only the betas the proxy prices", () => {
  expect(keepBetas("claude-code-20250219, interleaved-thinking-2025-05-14,effort-2025-11-24")).toBe("interleaved-thinking-2025-05-14");
  expect(keepBetas(null)).toBe("");
});

test("drops the body fields behind the cut betas", () => {
  const b = cleanBody({ model: "m", context_management: {}, output_config: {}, messages: [{ role: "user", content: "x", output_config: {} }], tools: [{ name: "t", defer_loading: true }] });
  expect(b).toEqual({ model: "m", messages: [{ role: "user", content: "x" }], tools: [{ name: "t" }] });
  expect(cleanBody({ thinking: { type: "adaptive", display: "full" } }).thinking.display).toBe("summarized");
  expect(cleanBody({ thinking: { type: "adaptive", display: "omitted" } }).thinking.display).toBe("omitted");
  const def = { name: "mcp__x__y", input_schema: { type: "object" } };
  const t = cleanBody({ tools: [{ name: "Bash" }], messages: [
    { role: "user", content: [{ type: "text", text: "hi" }, { type: "tool_addition", tool: { type: "tool_definition", definition: def } }] },
    { role: "user", content: [{ type: "tool_addition", tool: { type: "tool_definition", definition: def } }] },
  ] });
  expect(t.tools).toEqual([{ name: "Bash" }, def]);
  expect(t.messages).toEqual([{ role: "user", content: [{ type: "text", text: "hi" }] }, { role: "user", content: [{ type: "text", text: "." }] }]);
});

test("takes the freshest live desktop token, refuses an expired one", () => {
  const d = mkdtempSync(join(tmpdir(), "nn-"));
  const now = Math.floor(Date.now() / 1000);
  const [a, b, c] = ["a", "b", "c"].map((n) => join(d, n));
  writeFileSync(a!, JSON.stringify({ neuronet: { key: jwt(now + 100) } }));
  writeFileSync(b!, JSON.stringify({ neuronet: { key: jwt(now + 900) } }));
  writeFileSync(c!, JSON.stringify({ neuronet: { key: jwt(now - 10) } }));
  expect(desktopToken([a!, b!, join(d, "missing")])).toBe(jwt(now + 900));
  expect(() => desktopToken([c!])).toThrow("no live Neuronet Desktop token");
});

const seen: { headers: Headers; body: any; path: string }[] = [];
const up = Bun.serve({ port: 0, async fetch(r) { seen.push({ headers: r.headers, body: await r.json(), path: new URL(r.url).pathname }); return new Response("event: x\n\n", { headers: { "content-type": "text/event-stream", "retry-after": "1" } }); } });
let status = 200;
const sub: { headers: Headers; body: string }[] = [];
const ant = Bun.serve({ port: 0, async fetch(r) { sub.push({ headers: r.headers, body: await r.text() }); return status === 200 ? new Response("event: sub\n\n", { headers: { "content-type": "text/event-stream" } }) : Response.json({ type: "error" }, { status }); } });
const logs: string[] = [];
const proxy = neuronetProxy((...a) => logs.push(a.join(" ")), { port: 0, upstream: `http://127.0.0.1:${up.port}/base`, anthropic: `http://127.0.0.1:${ant.port}`, token: () => "desk-token", coolMs: 200 });
afterAll(() => { proxy.stop(true); up.stop(true); ant.stop(true); });
const body = JSON.stringify({ model: "claude-opus-5-5", context_management: {}, messages: [] });
const call = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${proxy.port}/v1/messages?beta=true`, { method: "POST", headers: { "anthropic-beta": "claude-code-20250219,interleaved-thinking-2025-05-14", ...headers }, body });

test("a run with no login goes to Neuronet: desktop token, cut betas, clean body; streams back", async () => {
  const before = sub.length;
  const r = await call({ "x-api-key": "neuronet-desktop" });
  expect(await r.text()).toBe("event: x\n\n");
  expect(r.headers.get("retry-after")).toBe("1");
  expect(sub.length).toBe(before);
  const s = seen.at(-1)!;
  expect(s.path).toBe("/base/v1/messages");
  expect(s.headers.get("x-api-key")).toBe("desk-token");
  expect(s.headers.get("anthropic-beta")).toBe("interleaved-thinking-2025-05-14");
  expect(s.body).toEqual({ model: "claude-opus-5-5", messages: [] });
});

test("his login goes to the subscription first, untouched", async () => {
  status = 200;
  const n = seen.length;
  const r = await call({ authorization: "Bearer sk-ant-oat-sub" });
  expect(await r.text()).toBe("event: sub\n\n");
  expect(seen.length).toBe(n);
  const s = sub.at(-1)!;
  expect(s.headers.get("authorization")).toBe("Bearer sk-ant-oat-sub");
  expect(s.headers.get("anthropic-beta")).toBe("claude-code-20250219,interleaved-thinking-2025-05-14");
  expect(s.body).toBe(body);
});

test("a refused subscription moves this and the next requests to Neuronet, and comes back after the pause", async () => {
  status = 403;
  expect(await (await call({ authorization: "Bearer sk-ant-oat-sub" })).text()).toBe("event: x\n\n");
  expect(logs.at(-1)).toContain("подписка не ответила (403");
  status = 200;
  const tried = sub.length;
  expect(await (await call({ authorization: "Bearer sk-ant-oat-sub" })).text()).toBe("event: x\n\n");
  expect(sub.length).toBe(tried); // still paused: not tried again
  await Bun.sleep(250);
  expect(await (await call({ authorization: "Bearer sk-ant-oat-sub" })).text()).toBe("event: sub\n\n");
});

test("a wrong request (400) is the answer, not a reason to switch", async () => {
  status = 400;
  const r = await call({ authorization: "Bearer sk-ant-oat-sub" });
  expect(r.status).toBe(400);
  status = 200;
  expect(await (await call({ authorization: "Bearer sk-ant-oat-sub" })).text()).toBe("event: sub\n\n");
});

test("a placeholder bearer (not a Claude login) goes to Neuronet and does not pause the subscription", async () => {
  status = 200;
  const tried = sub.length;
  expect(await (await call({ authorization: "Bearer via-neuronet" })).text()).toBe("event: x\n\n");
  expect(sub.length).toBe(tried);
  expect(await (await call({ authorization: "Bearer sk-ant-oat-sub" })).text()).toBe("event: sub\n\n");
});

test("a network error to the subscription is a 529 to retry, not a move to Neuronet; /stats counts the roads", async () => {
  const off = neuronetProxy(() => {}, { port: 0, upstream: `http://127.0.0.1:${up.port}/base`, anthropic: "http://127.0.0.1:1", token: () => "desk-token" });
  const n = seen.length;
  const r = await fetch(`http://127.0.0.1:${off.port}/v1/messages`, { method: "POST", headers: { authorization: "Bearer sk-ant-oat-sub" }, body });
  expect(r.status).toBe(529);
  expect(seen.length).toBe(n);
  expect(await (await fetch(`http://127.0.0.1:${off.port}/stats`)).json()).toEqual({ subscription: 1, neuronet: 0, paused: {} });
  off.stop(true);
});

test("one login's refusal does not move another login off the subscription", async () => {
  status = 403;
  expect(await (await call({ authorization: "Bearer sk-ant-oat-blocked" })).text()).toBe("event: x\n\n");
  status = 200;
  expect(await (await call({ authorization: "Bearer sk-ant-oat-blocked" })).text()).toBe("event: x\n\n");
  expect(await (await call({ authorization: "Bearer sk-ant-oat-sub" })).text()).toBe("event: sub\n\n");
});

test("neuronetOnly: Jarvis's own runs go to Neuronet, work tasks keep his login", async () => {
  const { neuronetOnly } = await import("../src/neuronet");
  const cfg = { neuronet: true, neuronetOnly: true };
  expect(neuronetOnly(cfg)).toBe(true);
  expect(neuronetOnly(cfg, true)).toBe(false);
  expect(neuronetOnly({ neuronet: true })).toBe(false);
  expect(neuronetOnly({ neuronetOnly: true })).toBe(false);
});

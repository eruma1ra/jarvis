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
const proxy = neuronetProxy(() => {}, 0, `http://127.0.0.1:${up.port}/base`, () => "desk-token");
afterAll(() => { proxy.stop(true); up.stop(true); });

test("forwards with the desktop token, cut betas and a clean body; streams back", async () => {
  const r = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages?beta=true`, {
    method: "POST", headers: { "x-api-key": "local", "anthropic-beta": "claude-code-20250219,interleaved-thinking-2025-05-14" },
    body: JSON.stringify({ model: "claude-opus-5-5", context_management: {}, messages: [] }),
  });
  expect(await r.text()).toBe("event: x\n\n");
  expect(r.headers.get("retry-after")).toBe("1");
  const s = seen.at(-1)!;
  expect(s.path).toBe("/base/v1/messages");
  expect(s.headers.get("x-api-key")).toBe("desk-token");
  expect(s.headers.get("anthropic-beta")).toBe("interleaved-thinking-2025-05-14");
  expect(s.body).toEqual({ model: "claude-opus-5-5", messages: [] });
});

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccounts, codexChats, codexTail, headTail } from "../src/codex-chats";

const msg = (role: string, t: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text: t }] } });

test("codexTail: skips injected context, keeps his last words and the last answer", () => {
  const raw = [JSON.stringify({ type: "session_meta", payload: { id: "x1", cwd: "/a/proj" } }), msg("user", "# AGENTS.md instructions"), msg("user", "<environment_context>"), msg("user", "сделай"), msg("assistant", "готово")].join("\n");
  expect(codexTail(raw)).toEqual({ id: "x1", cwd: "/a/proj", user: "сделай", answer: "готово", subagent: false });
});

test("codexTail: his message that starts with < is his; only known blocks are dropped", () => {
  const raw = [msg("user", "старое"), msg("user", "<task>Исправь ошибку</task>"), msg("user", "<user_instructions>x</user_instructions>"), msg("user", "<permissions instructions>y")].join("\n");
  expect(codexTail(raw).user).toBe("<task>Исправь ошибку</task>");
});

test("codexTail: his message that starts with a Markdown heading is his", () => {
  expect(codexTail([msg("user", "# AGENTS.md instructions for /a"), msg("user", "старое"), msg("user", "# Новая задача\nсделай")].join("\n")).user).toBe("# Новая задача\nсделай");
});

const ev = (type: string) => JSON.stringify({ type: "event_msg", payload: { type } });

test("codexChats: recent only", () => {
  const root = mkdtempSync(join(tmpdir(), "cx-"));
  const day = join(root, "2026/12/16");
  mkdirSync(day, { recursive: true });
  const put = (name: string, id: string, ageMin: number, ...events: string[]) => {
    const f = join(day, name);
    writeFileSync(f, [JSON.stringify({ type: "session_meta", payload: { id, cwd: "/a/p" } }), msg("user", "hi"), ...events.map(ev)].join("\n"));
    const t = (Date.now() - ageMin * 60_000) / 1000;
    utimesSync(f, t, t);
  };
  put("rollout-a.jsonl", "a", 1, "task_started", "task_complete");
  put("rollout-b.jsonl", "b", 60, "task_started", "task_complete", "task_started"); // a tool silent for an hour
  put("rollout-c.jsonl", "c", 5 * 24 * 60);
  put("rollout-d.jsonl", "d", 2, "task_started", "turn_aborted");
  expect(codexChats(root).map((c) => c.id)).toEqual(["a", "d", "b"]);
});

test("claudeAccounts: cliSessionId → account dir", () => {
  const app = mkdtempSync(join(tmpdir(), "ca-"));
  mkdirSync(join(app, "acc1/org1"), { recursive: true });
  writeFileSync(join(app, "acc1/org1/local_1.json"), JSON.stringify({ cliSessionId: "s1" }));
  writeFileSync(join(app, ".DS_Store"), ""); // a plain file is not an account
  expect(claudeAccounts(app).get("s1")).toBe("acc1");
});

const tc = (cwd: string, sandbox: any, approval: string) => JSON.stringify({ type: "turn_context", payload: { cwd, sandbox_policy: sandbox, approval_policy: approval } });

test("codexTail: cwd comes from the last turn_context", () => {
  const raw = [JSON.stringify({ type: "session_meta", payload: { id: "x", cwd: "/start" } }), tc("/a", { type: "danger-full-access" }, "never"), tc("/b", { type: "read-only" }, "on-request")].join("\n");
  const t = codexTail(raw);
  expect(t.cwd).toBe("/b");
});

test("codexChats: subagent rollouts are not his chats", () => {
  const root = mkdtempSync(join(tmpdir(), "cx-"));
  const day = join(root, "2026/12/16");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, "rollout-a.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "a", cwd: "/p", thread_source: "user" } }));
  writeFileSync(join(day, "rollout-s.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "s", cwd: "/p", source: { subagent: { thread_spawn: { parent_thread_id: "a" } } }, thread_source: "subagent" } }));
  expect(codexChats(root).map((c) => c.id)).toEqual(["a"]);
});

test("headTail: a big log gives its first line and whole lines of the end only", () => {
  const dir = mkdtempSync(join(tmpdir(), "cx-")), f = join(dir, "r.jsonl");
  const meta = JSON.stringify({ type: "session_meta", payload: { id: "big", cwd: "/p" } });
  writeFileSync(f, [meta, ...Array.from({ length: 20000 }, (_, i) => JSON.stringify({ n: i, pad: "x".repeat(40) }))].join("\n"));
  const out = headTail(f).split("\n");
  expect(out[0]).toBe(meta);
  expect(out.length).toBeLessThan(10000);
  expect(() => out.slice(1).forEach((l) => JSON.parse(l))).not.toThrow();
});

test("headTail: a first line longer than one read chunk comes whole", () => {
  const dir = mkdtempSync(join(tmpdir(), "cx-")), f = join(dir, "r.jsonl");
  const meta = JSON.stringify({ type: "session_meta", payload: { id: "big", cwd: "/p", base_instructions: "y".repeat(300_000) } });
  writeFileSync(f, [meta, ...Array.from({ length: 20000 }, (_, i) => JSON.stringify({ n: i, pad: "x".repeat(40) }))].join("\n"));
  expect(headTail(f).split("\n")[0]).toBe(meta);
});

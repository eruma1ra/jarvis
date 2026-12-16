import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccounts, codexChats, codexTail, detached, stopDetached } from "../src/codex-chats";

const msg = (role: string, t: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text: t }] } });

test("codexTail: skips injected context, keeps his last words and the last answer", () => {
  const raw = [JSON.stringify({ type: "session_meta", payload: { id: "x1", cwd: "/a/proj" } }), msg("user", "# AGENTS.md instructions"), msg("user", "<environment>"), msg("user", "сделай"), msg("assistant", "готово")].join("\n");
  expect(codexTail(raw)).toEqual({ id: "x1", cwd: "/a/proj", user: "сделай", answer: "готово", busy: false });
});

test("codexTail: his message that starts with a Markdown heading is his", () => {
  expect(codexTail([msg("user", "# AGENTS.md instructions for /a"), msg("user", "старое"), msg("user", "# Новая задача\nсделай")].join("\n")).user).toBe("# Новая задача\nсделай");
});

const ev = (type: string) => JSON.stringify({ type: "event_msg", payload: { type } });

test("codexChats: recent only, busy while a turn is open however old the log", () => {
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
  expect(codexChats(root).map((c) => [c.id, c.busy])).toEqual([["a", false], ["d", false], ["b", true]]);
});

test("detached: stopDetached kills what the finisher started", async () => {
  const p = detached(["sleep", "30"], tmpdir());
  stopDetached();
  await p.exited;
  expect(p.signalCode).toBe("SIGTERM");
});

test("claudeAccounts: cliSessionId → account dir", () => {
  const app = mkdtempSync(join(tmpdir(), "ca-"));
  mkdirSync(join(app, "acc1/org1"), { recursive: true });
  writeFileSync(join(app, "acc1/org1/local_1.json"), JSON.stringify({ cliSessionId: "s1" }));
  writeFileSync(join(app, ".DS_Store"), ""); // a plain file is not an account
  expect(claudeAccounts(app).get("s1")).toBe("acc1");
});

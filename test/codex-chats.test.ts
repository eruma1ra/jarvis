import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccounts, codexChats, codexTail } from "../src/codex-chats";

const msg = (role: string, t: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text: t }] } });

test("codexTail: skips injected context, keeps his last words and the last answer", () => {
  const raw = [JSON.stringify({ type: "session_meta", payload: { id: "x1", cwd: "/a/proj" } }), msg("user", "# AGENTS.md instructions"), msg("user", "<environment>"), msg("user", "сделай"), msg("assistant", "готово")].join("\n");
  expect(codexTail(raw)).toEqual({ id: "x1", cwd: "/a/proj", user: "сделай", answer: "готово" });
});

test("codexChats: recent only, busy by 5 minutes", () => {
  const root = mkdtempSync(join(tmpdir(), "cx-"));
  const day = join(root, "2026/12/16");
  mkdirSync(day, { recursive: true });
  const put = (name: string, id: string, ageMin: number) => {
    const f = join(day, name);
    writeFileSync(f, [JSON.stringify({ type: "session_meta", payload: { id, cwd: "/a/p" } }), msg("user", "hi")].join("\n"));
    const t = (Date.now() - ageMin * 60_000) / 1000;
    utimesSync(f, t, t);
  };
  put("rollout-a.jsonl", "a", 1); put("rollout-b.jsonl", "b", 60); put("rollout-c.jsonl", "c", 5 * 24 * 60);
  expect(codexChats(root).map((c) => [c.id, c.busy])).toEqual([["a", true], ["b", false]]);
});

test("claudeAccounts: cliSessionId → account dir", () => {
  const app = mkdtempSync(join(tmpdir(), "ca-"));
  mkdirSync(join(app, "acc1/org1"), { recursive: true });
  writeFileSync(join(app, "acc1/org1/local_1.json"), JSON.stringify({ cliSessionId: "s1" }));
  expect(claudeAccounts(app).get("s1")).toBe("acc1");
});

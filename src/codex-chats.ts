// His own Codex CLI chats for the finisher: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. Workers of Jarvis and Paperclip use other CODEX_HOME dirs, so they never show here.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type CodexChat = { id: string; title: string; cwd: string; busy: boolean; user: string; answer: string; at: number };
const ROOT = join(homedir(), ".codex/sessions");
const DAYS = 3 * 86_400_000, BUSY = 5 * 60_000;

/** The text of a message line; context the CLI injects (AGENTS.md, environment) starts with "<" or "#" and is not his word. */
const text = (p: any) => (p.content ?? []).map((c: any) => c.text ?? "").join("").trim();

export function codexTail(raw: string) {
  const out = { id: "", cwd: "", user: "", answer: "" };
  for (const l of raw.split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l), p = o.payload ?? {};
      if (o.type === "session_meta") { out.id = p.id ?? ""; out.cwd = p.cwd ?? ""; }
      else if (o.type === "response_item" && p.type === "message") {
        const t = text(p);
        if (p.role === "assistant" && t) out.answer = t;
        else if (p.role === "user" && t && !/^[<#]/.test(t)) out.user = t;
      }
    } catch {}
  }
  return out;
}

export function codexChats(root = ROOT, now = Date.now()): CodexChat[] {
  const out: CodexChat[] = [];
  if (!existsSync(root)) return out;
  for (const f of new Bun.Glob("*/*/*/rollout-*.jsonl").scanSync({ cwd: root, absolute: true })) {
    const at = statSync(f).mtimeMs;
    if (now - at > DAYS) continue;
    const t = codexTail(readFileSync(f, "utf8"));
    if (t.id) out.push({ ...t, title: basename(t.cwd) || t.user.slice(0, 40), busy: now - at < BUSY, at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** sessionId (cliSessionId of a Claude Desktop chat) → account dir, from the app's own records. */
export function claudeAccounts(app = join(homedir(), "Library/Application Support/Claude/claude-code-sessions")) {
  const map = new Map<string, string>();
  if (!existsSync(app)) return map;
  for (const acc of readdirSync(app))
    for (const f of new Bun.Glob("*/local_*.json").scanSync({ cwd: join(app, acc), absolute: true }))
      try { const id = JSON.parse(readFileSync(f, "utf8")).cliSessionId; if (id) map.set(id, acc); } catch {}
  return map;
}

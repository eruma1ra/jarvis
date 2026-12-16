// His own Codex CLI chats for the finisher: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. Workers of Jarvis and Paperclip use other CODEX_HOME dirs, so they never show here.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

// ponytail: the finisher only reports Codex chats with a ready `codex resume <id>`; it never runs Codex itself (no sandbox to copy, no processes to stop).
export type CodexChat = { id: string; title: string; cwd: string; busy: boolean; user: string; answer: string; at: number; subagent: boolean };
const ROOT = join(homedir(), ".codex/sessions");
const DAYS = 3 * 86_400_000;
const TAIL = 256 * 1024;
/** The first line (session_meta) and the last 256 KB: a long chat's whole history is never read, the service loop stays free. */
export function headTail(f: string, size = statSync(f).size) {
  if (size <= TAIL * 2) return readFileSync(f, "utf8");
  const fd = openSync(f, "r"), head = Buffer.alloc(64 * 1024), tail = Buffer.alloc(TAIL);
  try {
    readSync(fd, head, 0, head.length, 0); readSync(fd, tail, 0, TAIL, size - TAIL);
    const h = head.toString("utf8"), t = tail.toString("utf8");
    return `${h.slice(0, h.indexOf("\n"))}\n${t.slice(t.indexOf("\n") + 1)}`; // whole lines only
  } finally { closeSync(fd); }
}

/** The text of a message line; context the CLI injects (`# AGENTS.md instructions…`, `<environment_context>` and the like) is not his word.
 *  Only these known blocks: his own text may start with `<` too (`<task>…`, pasted HTML, an attached image). */
const INJECTED = /^(<(environment_context|user_instructions|permissions|skills_instructions|turn_aborted|user_shell_command)\b|# AGENTS\.md instructions)/;
const text = (p: any) => (p.content ?? []).map((c: any) => c.text ?? "").join("").trim();

export function codexTail(raw: string) {
  const out = { id: "", cwd: "", user: "", answer: "", busy: false, subagent: false };
  for (const l of raw.split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l), p = o.payload ?? {};
      if (o.type === "session_meta") { out.id = p.id ?? ""; out.cwd = p.cwd ?? ""; out.subagent = p.thread_source === "subagent" || !!p.source?.subagent; }
      else if (o.type === "turn_context") out.cwd = p.cwd || out.cwd; // a chat can move folders mid-way
      else if (o.type === "event_msg" && /^(task|turn)_(started|complete|aborted)$/.test(p.type)) out.busy = p.type.endsWith("started"); // only shown in the report: a turn that crashed may look open
      else if (o.type === "response_item" && p.type === "message") {
        const t = text(p);
        if (p.role === "assistant" && t) out.answer = t;
        else if (p.role === "user" && t && !INJECTED.test(t)) out.user = t;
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
    const t = codexTail(headTail(f));
    if (t.id && !t.subagent) out.push({ ...t, title: basename(t.cwd) || t.user.slice(0, 40), at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** sessionId (cliSessionId of a Claude Desktop chat) → account dir, from the app's own records. */
export function claudeAccounts(app = join(homedir(), "Library/Application Support/Claude/claude-code-sessions")) {
  const map = new Map<string, string>();
  if (!existsSync(app)) return map;
  for (const acc of readdirSync(app, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) // .DS_Store and the like are not accounts
    for (const f of new Bun.Glob("*/local_*.json").scanSync({ cwd: join(app, acc), absolute: true }))
      try { const id = JSON.parse(readFileSync(f, "utf8")).cliSessionId; if (id) map.set(id, acc); } catch {}
  return map;
}

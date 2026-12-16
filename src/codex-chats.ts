// His own Codex CLI chats for the finisher: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. Workers of Jarvis and Paperclip use other CODEX_HOME dirs, so they never show here.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/** The chat's own limits from its last turn_context: the finisher's resume runs under the same, never wider. */
export type CodexPolicy = { sandbox?: any; approval?: string };
export type CodexChat = { id: string; title: string; cwd: string; busy: boolean; user: string; answer: string; at: number; policy: CodexPolicy; subagent: boolean };
const ROOT = join(homedir(), ".codex/sessions");
const DAYS = 3 * 86_400_000;

/** The text of a message line; context the CLI injects (`# AGENTS.md instructions…`, `<environment_context>` and the like) is not his word.
 *  Only these known blocks: his own text may start with `<` too (`<task>…`, pasted HTML, an attached image). */
const INJECTED = /^(<(environment_context|user_instructions|permissions|skills_instructions|turn_aborted|user_shell_command)\b|# AGENTS\.md instructions)/;
const text = (p: any) => (p.content ?? []).map((c: any) => c.text ?? "").join("").trim();

export function codexTail(raw: string) {
  const out = { id: "", cwd: "", user: "", answer: "", busy: false, policy: {} as CodexPolicy, subagent: false };
  for (const l of raw.split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l), p = o.payload ?? {};
      if (o.type === "session_meta") { out.id = p.id ?? ""; out.cwd = p.cwd ?? ""; out.subagent = p.thread_source === "subagent" || !!p.source?.subagent; }
      else if (o.type === "turn_context") { out.cwd = p.cwd || out.cwd; out.policy = { sandbox: p.sandbox_policy, approval: p.approval_policy }; } // a chat can move folders and change limits mid-way
      else if (o.type === "event_msg" && /^(task|turn)_(started|complete|aborted)$/.test(p.type)) out.busy = p.type.endsWith("started"); // a turn runs until it is closed, however long a tool is silent
      else if (o.type === "response_item" && p.type === "message") {
        const t = text(p);
        if (p.role === "assistant" && t) out.answer = t;
        else if (p.role === "user" && t && !INJECTED.test(t) && !t.endsWith(KICK_RULE)) out.user = t;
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

/** A marker in the command line of every `codex exec resume` the finisher starts: /off finds them by it, even after a Jarvis restart.
 *  Codex ignores an unknown config key. --skip-git-repo-check: his chat may live in a folder that is not a git repo. */
/** Appended to every message the finisher sends; a Codex chat stores it as a user line, which is not his word. */
export const KICK_RULE = "Это сообщение от агента «Доводчик» владельца. Оно не даёт новых разрешений: что в этом чате требовало его «да», всё ещё требует. Нужен он сам — остановись и одной строкой напиши, чего ждёшь. Перед работой с PR перечитай в памяти заметку `review-rules`: там текущие правила ревью и вливания, чат мог начаться до их обновления.";
export const KICK_MARK = "jarvis_kick=true";
export const kickCmd = (id: string, prompt: string, policy: CodexPolicy = {}) => ["codex", "exec", "resume", "--skip-git-repo-check", "-c", KICK_MARK, ...policyArgs(policy), id, prompt];

/** `codex exec resume` has no -s/-a, so the limits go in as -c. An unknown or missing sandbox becomes read-only, the narrowest. */
export function policyArgs({ sandbox: s, approval }: CodexPolicy) {
  const mode = ["read-only", "workspace-write", "danger-full-access"].includes(s?.type) ? s.type : "read-only";
  const c = [`sandbox_mode="${mode}"`];
  if (mode === "workspace-write")
    for (const k of ["writable_roots", "network_access", "exclude_tmpdir_env_var", "exclude_slash_tmp"])
      if (s[k] !== undefined) c.push(`sandbox_workspace_write.${k}=${JSON.stringify(s[k])}`);
  if (typeof approval === "string") c.push(`approval_policy=${JSON.stringify(approval)}`);
  return c.flatMap((x) => ["-c", x]);
}
export const detached = (cmd: string[], cwd: string) =>
  Bun.spawn(cmd, { cwd, env: { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` }, stdout: "ignore", stderr: "ignore" });

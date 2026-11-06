// One topic = one Agent SDK session. A session runs while it has work, leaves after idleMs, and resumes by id.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Cards, Question } from "./cards";
import { BROWSER, browserSites, grantable, guard, ticketWrites } from "./guard";
import type { Tg } from "./tg";

export type Rec = { key: string; thread?: number; title: string; cwd: string; kind: "coordinator" | "task"; brief?: string; sessionId?: string; busy: boolean; closed?: boolean; pr?: string; self?: boolean; sites?: string[] };
type Live = { queue: string[]; wake?: () => void; ended: boolean; aborted: boolean; ac: AbortController; tool?: string; since: number; idle?: Timer; typing?: Timer; bg: number };

export type SessionDeps = {
  tg: Tg; cards: Cards; chat: () => number; query: (p: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query | AsyncIterable<SDKMessage>;
  recs: () => Record<string, Rec>; save: () => void; env: () => Record<string, string>;
  claudePath?: string; model: string; briefDir: string; idleMs: number; tools: (rec: Rec) => Options["mcpServers"]; log: (...a: unknown[]) => void;
  lockedBy?: (rec: Rec, keys: string[]) => Promise<string | undefined>; // a live session already on one of these tickets
  off?: () => boolean; // the one door every start goes through
  door?: (rec: Rec) => { thread?: number; link?: string }; // where his decisions wait: one topic for all agents
  limit?: (info: any) => void; // what Claude says about the plan's limit
};

// Shells and browsers that run past the guard: a session uses Bash, where the guard, the hooks and the gh shim all stand.
const NO_TOOLS = ["mcp__plugin_desktop-commander_desktop-commander", "mcp__claude-in-chrome", "mcp__chrome-devtools", "mcp__computer-use", "mcp__Control_Chrome", "mcp__terminal",
  "mcp__scheduled-tasks", "mcp__ccd_session", "mcp__ccd_session_mgmt", "mcp__claude_ai_TinyFish", "mcp__claude_ai_Claude_Docs",
  "CronCreate", "CronDelete", "ScheduleWakeup", "RemoteTrigger", "Workflow", "Monitor", "SendMessage", "ListAgents"]; // and what starts work later or elsewhere
const MONTH = 30 * 24 * 3600; // ponytail: hook timeout must be a number; a month stands for "until pressed"
const user = (text: string): SDKUserMessage => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: text } });
/** A script run from a file hides its calls from the guard, so its text is read too. */
function withScripts(input: any, cwd: string | undefined, own: string) {
  const command = input?.command;
  if (typeof command !== "string") return input;
  const paths = [...command.matchAll(/(?:nodejs\s*<\s*|\b(?:node|bun|tsx|python3?|bash|sh|zsh)\s+|(?:^|[\s;&|])(?=~?\.{0,2}\/))"?([^"\s;&|]+)/g)].map((m) => m[1]!);
  paths.push(...(command.match(/[^\s"'<>|;&()]+\.(?:mjs|cjs|js|ts|sh|py)\b/g) ?? [])); // `cat x.mjs | ego-browser nodejs` names it nowhere else
  const texts = [...new Set(paths)].map((p) => resolve(cwd ?? ".", p.replace(/^~/, process.env.HOME ?? "~")))
    .filter((f) => !f.startsWith(`${own}/`) && existsSync(f) && statSync(f).isFile() && statSync(f).size < 200_000).map((f) => readFileSync(f, "utf8"));
  return texts.length ? { ...input, command: [command, ...texts].join("\n") } : input;
}

const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } });

export function sessions(d: SessionDeps) {
  const live = new Map<string, Live>();
  const say = (rec: Rec, text: string) => d.tg.send(rec.thread, text, undefined, { md: true }).catch((e) => d.log("send", rec.title, String(e)));
  const brief = (rec: Rec) => [rec.brief ?? (rec.kind === "coordinator" ? "coordinator.md" : "worker.md"), "control.md"].map((f) => readFileSync(join(d.briefDir, f), "utf8")).join("\n");

  function options(rec: Rec, l: Live): Options {
    return {
      cwd: rec.cwd, env: { ...d.env(), JARVIS_SESSION: "1", PATH: `${join(d.briefDir, "../bin")}:${d.env().PATH ?? process.env.PATH}` }, model: d.model, abortController: l.ac,
      disallowedTools: NO_TOOLS,
      ...(d.claudePath ? { pathToClaudeCodeExecutable: d.claudePath } : {}),
      settingSources: ["user", "project", "local"],
      permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true, settings: { effortLevel: "high" },
      ...(rec.sessionId ? { resume: rec.sessionId } : {}),
      systemPrompt: { type: "preset", preset: "claude_code", append: brief(rec) },
      mcpServers: d.tools(rec),
      stderr: (s) => d.log(`[${rec.title}]`, s.slice(0, 300)),
      // Under bypassPermissions this fires only for AskUserQuestion and for a hook that answered "ask" (spike, 2026-11-06).
      // A hook's "ask" means his click, so it becomes a card: letting it through would switch the hook off here.
      canUseTool: async (name, input, o) => {
        const door = d.door?.(rec) ?? { thread: rec.thread };
        if (name !== "AskUserQuestion") {
          const ok = await d.cards.approve(door.thread, `${rec.title}\n${o?.decisionReason ?? name}\n\n${String(input.command ?? JSON.stringify(input)).slice(0, 700)}`, { home: rec.thread, ...(door.link ? { link: door.link } : {}) });
          return ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Элимир запретил это действие." };
        }
        const answers = await d.cards.ask(door.thread, input.questions as Question[], `${rec.title}\n`, false, { home: rec.thread, ...(door.link ? { link: door.link } : {}) });
        return answers ? { behavior: "allow", updatedInput: { ...input, answers } } : { behavior: "deny", message: "Вопрос отменён: работа остановлена." };
      },
      hooks: { PreToolUse: [{ timeout: MONTH, onFailure: "block", hooks: [async (h) => {
        const { tool_name, tool_input, cwd } = h as { tool_name: string; tool_input: any; cwd?: string };
        const seen = withScripts(tool_input, cwd, resolve(d.briefDir, ".."));
        const v = guard(tool_name, seen, rec.self);
        if (v.action === "deny") return deny(v.reason);
        const keys = ticketWrites(tool_name, seen);
        const holder = async () => (keys.length ? d.lockedBy?.(rec, keys) : undefined);
        const who = await holder();
        if (who) return deny(`Над ${keys.join(", ")} уже работает «${who}». Не трогай этот тикет, отметь в отчёте.`);
        if (v.action === "allow") return {};
        const sites = v.what === BROWSER ? browserSites(String(seen?.command ?? "")) : [];
        const once = grantable(sites); // one yes per internal site, until the session ends
        if (once && sites.every((s) => rec.sites?.includes(s))) return {};
        const door = d.door?.(rec) ?? { thread: rec.thread };
        const note = once ? "\n\n✅ разрешит этот сайт до конца задачи." : "";
        if (!(await d.cards.approve(door.thread, `${rec.title}\n${v.what}\nКуда: ${v.to}\n\n${v.text}${note}`, { home: rec.thread, ...(door.link ? { link: door.link } : {}) }))) return deny("Элимир запретил это действие.");
        if (once) { rec.sites = [...new Set([...(rec.sites ?? []), ...sites])]; d.save(); }
        const late = await holder(); // a card can wait for hours
        if (late) return deny(`Пока карточка ждала, над ${keys.join(", ")} начал работать «${late}». Не трогай этот тикет.`);
        // The gh in the session's PATH lets a pressed command through only with this mark; the guard refuses it from a session.
        return typeof tool_input?.command === "string"
          ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, updatedInput: { ...tool_input, command: `export JARVIS_OK=1; ${tool_input.command}` } } }
          : {};
      }] }] },
    };
  }

  function typing(rec: Rec, l: Live, on: boolean) {
    clearInterval(l.typing);
    if (!on) return;
    const beat = () => d.tg.typing(rec.thread).catch(() => {});
    void beat();
    l.typing = setInterval(beat, 4500);
  }

  function leave(l: Live) { l.ended = true; l.wake?.(); }

  async function handle(rec: Rec, l: Live, m: any) {
    if (m.type === "system" && m.subtype === "init") { rec.sessionId = m.session_id; d.save(); return; }
    if (m.type === "system" && m.subtype === "background_tasks_changed") { l.bg = m.tasks.length; return; }
    if (m.type === "rate_limit_event") return d.limit?.(m.rate_limit_info);
    if (m.type === "assistant") {
      const t = m.message.content.findLast?.((b: any) => b.type === "tool_use");
      if (t) l.tool = t.name;
      if (!l.aborted && !rec.busy) { rec.busy = true; d.save(); } // a background task woke the session: the panel must not say idle
      return;
    }
    if (m.type !== "result" || l.aborted) return;
    const more = l.queue.length > 0;
    rec.busy = more; d.save();
    if (!more) typing(rec, l, false);
    const text = m.subtype === "success" ? m.result : `Ошибка сессии: ${(m.errors ?? [m.subtype]).join("; ")}`;
    if (text?.trim()) await say(rec, text);
    if (rec.closed) await d.tg.call("closeForumTopic", { chat_id: d.chat(), message_thread_id: rec.thread }).catch((e) => d.log("close", String(e)));
    clearTimeout(l.idle);
    l.idle = setTimeout(() => { if (!rec.busy && !l.bg) leave(l); }, d.idleMs);
  }

  function start(rec: Rec) {
    const l: Live = { queue: [], ended: false, aborted: false, ac: new AbortController(), since: Date.now(), bg: 0 };
    live.set(rec.key, l);
    async function* input() {
      while (!l.ended) {
        const t = l.queue.shift();
        if (t !== undefined) yield user(t);
        else await new Promise<void>((r) => (l.wake = r));
      }
    }
    void (async () => {
      let failed = false;
      try {
        for await (const m of d.query({ prompt: input(), options: options(rec, l) }) as AsyncIterable<SDKMessage>) await handle(rec, l, m);
      } catch (e) {
        // No resend after a crash: retrying a broken session would loop forever and flood the topic.
        if (!l.aborted) { failed = true; d.log("session", rec.title, String(e)); await say(rec, `Сессия упала: ${String(e).slice(0, 300)}\nНапиши ещё раз, когда починим.`); rec.busy = false; d.save(); }
      } finally {
        typing(rec, l, false);
        clearTimeout(l.idle);
        if (live.get(rec.key) === l) live.delete(rec.key);
        delete rec.sites; // the yes for a site ends with the session
        if (l.queue.length && !l.aborted && !failed) { const rest = l.queue.splice(0); rest.forEach((t) => send(rec, t)); }
      }
    })();
    return l;
  }

  function send(rec: Rec, text: string) {
    if (d.off?.()) return;
    rec.busy = true; rec.closed = false; d.save();
    const l = live.get(rec.key) ?? start(rec);
    clearTimeout(l.idle);
    l.since = Date.now();
    l.queue.push(text);
    l.wake?.();
    typing(rec, l, true);
  }

  function abort(key: string, l: Live) {
    l.aborted = true; l.ended = true; l.queue = [];
    typing(d.recs()[key]!, l, false);
    clearTimeout(l.idle);
    l.ac.abort();
    l.wake?.();
    live.delete(key);
  }

  /** Stop one session now, by his press. Its id stays: his next message resumes it. */
  function stop(rec: Rec) {
    const l = live.get(rec.key);
    if (l) abort(rec.key, l);
    rec.busy = false; d.save();
  }

  /** Stop every running session now. Returns the keys that were mid-work; their ids stay for resume. */
  async function abortAll() {
    const busy = Object.values(d.recs()).filter((r) => r.busy).map((r) => r.key);
    for (const [key, l] of live) abort(key, l);
    await d.cards.cancel((c) => !c.desktop);
    for (const k of busy) d.recs()[k]!.busy = false;
    d.save();
    return busy;
  }

  function finish(rec: Rec) {
    rec.closed = true; rec.busy = false; d.save();
    const l = live.get(rec.key);
    if (l) leave(l);
  }

  const status = (rec: Rec) => {
    const l = live.get(rec.key);
    if (!rec.busy) return l ? (l.bg ? "ждёт фоновую задачу" : "ждёт") : "спит";
    const min = l ? Math.round((Date.now() - l.since) / 60000) : 0;
    return `работает ${min} мин${l?.tool ? `, ${l.tool}` : ""}`;
  };

  return { send, stop, abortAll, finish, status, running: () => live.size };
}
export type Sessions = ReturnType<typeof sessions>;

// One topic = one Agent SDK session. A session runs while it has work, leaves after idleMs, and resumes by id.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Cards, Question, Where } from "./cards";
import { BROWSER, browserSites, grantable, guard, sealed, ticketWrites } from "./guard";
import { DIR, ME } from "./me";
import type { Tg } from "./tg";

export type Rec = { key: string; thread?: number; title: string; cwd: string; kind: "coordinator" | "task"; brief?: string; sessionId?: string; busy: boolean; closed?: boolean; pr?: string; self?: boolean; sites?: string[]; model?: string; at?: number; queue?: string[]; doneAt?: number; looked?: number; judged?: number; handoff?: string };
type Live = { queue: string[]; wake?: () => void; ended: boolean; aborted: boolean; ac: AbortController; q?: unknown; doing?: string; steps?: string[]; waiting?: boolean; since: number; idle?: Timer; typing?: Timer; line?: Promise<number | undefined>; wait?: Promise<number | undefined>; shown?: number; bg: number; ctx?: number; login?: boolean };

export type SessionDeps = {
  tg: Tg; cards: Cards; chat: () => number; query: (p: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query | AsyncIterable<SDKMessage>;
  recs: () => Record<string, Rec>; save: () => void; env: (task?: boolean) => Record<string, string>;
  claudePath?: () => string; model: string; briefDir: string; idleMs: number; tools: (rec: Rec) => Options["mcpServers"]; log: (...a: unknown[]) => void;
  lockedBy?: (rec: Rec, keys: string[]) => Promise<string | undefined>; // a live session already on one of these tickets
  off?: () => boolean; // the one door every start goes through
  kick?: (input: any) => Promise<{ deny: string } | { input: any }>; // a message into one of his chats: only the finisher has the tool, the service checks every send
  door?: (rec: Rec) => { thread?: number; link?: string; at?: (msg: number) => string }; // where his decisions wait: one topic for all agents
  limit?: (info: any) => void; // what Claude says about the plan's limit
  autopilot?: () => boolean; // he is out: questions are not for him now
  signedOut?: () => boolean; // Claude on this Mac lost its login
};

// Shells and browsers that run past the guard: a session uses Bash, where the guard, the hooks and the gh shim all stand.
const NO_TOOLS = ["mcp__plugin_desktop-commander_desktop-commander", "mcp__claude-in-chrome", "mcp__chrome-devtools", "mcp__computer-use", "mcp__Control_Chrome", "mcp__terminal",
  "mcp__scheduled-tasks", "mcp__ccd_session", "mcp__ccd_session_mgmt", "mcp__claude_ai_TinyFish", "mcp__claude_ai_Claude_Docs",
  "CronCreate", "CronDelete", "ScheduleWakeup", "RemoteTrigger", "Workflow", "Monitor", "SendMessage", "ListAgents"]; // and what starts work later or elsewhere
const WAKES = "finish.md"; // the one agent that may write into his other chats
const MONTH = 30 * 24 * 3600; // ponytail: hook timeout must be a number; a month stands for "until pressed"
const SHOW_AFTER = 30_000, SHOW_EVERY = 20_000; // a long turn gets one quiet line with what it does now
const RU = /[а-яё]/i;
/** His word 11-18: statuses in plain Russian, step by step. The hook below makes Bash and Agent say their step in Russian; the others get a name here. */
const STATUS_RU = "Поле description — это строка статуса, которую владелец видит в Telegram. Напиши её по-русски простыми словами, с глагола, что ты делаешь: «Читаю заказы за 7 дней», «Проверяю PR 1300». Повтори вызов с таким description.";
const STEPS: [RegExp, string][] = [
  [/^ToolSearch$/, "Подбираю инструмент"], [/^AskUserQuestion$/, "Спрашиваю тебя"], [/^Web(Search|Fetch)$/, "Ищу в интернете"], [/^(Agent|Task)$/, "Запускаю помощника"],
  [/neo4j/, "Читаю граф"], [/get_result/, "Жду ответ Neuronet"], [/^neuronet_(submit|chat)$/, "Даю поручение Neuronet"], [/slack_(send|schedule)/, "Пишу в Slack"], [/slack/i, "Читаю Slack"],
  [/jira|atlassian|confluence/i, "Смотрю Jira"], [/^neuronet_/, "Спрашиваю Neuronet"], [/hindsight/, "Смотрю память"],
];
const file = (p: unknown) => String(p ?? "").split("/").pop();
export function doing(t: any): string {
  const i = t.input ?? {}, name = String(t.name).split("__").pop()!, said = String(i.description ?? "").trim().slice(0, 80);
  if (RU.test(said)) return said;
  if (name === "Read") return `Читаю ${file(i.file_path)}`;
  if (/^(Edit|Write|NotebookEdit)$/.test(name)) return `Правлю ${file(i.file_path ?? i.notebook_path)}`;
  if (name === "Grep" || name === "Glob") return `Ищу в файлах: ${String(i.pattern ?? "").slice(0, 40)}`;
  if (name === "Skill") return `Открываю скилл ${i.skill ?? ""}`;
  return STEPS.find(([re]) => re.test(name))?.[1] ?? (said || `Работаю с ${name}`);
}
/** Claude Code's words for a lost login: every agent fails at once, and only he can log in again. */
export const LOGGED_OUT = /OAuth session expired|Failed to authenticate|Not logged in|Please run \/login|OAuth access token is invalid/i;
export const LOGIN = "🔑 Claude на Mac не в аккаунте, агенты стоят. Войди в терминале Mac: ~/.local/share/jarvis/bin/jarvis-login\nПотом напиши ещё раз.";
const user = (text: string): SDKUserMessage => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: text } });
const RUNNER = String.raw`(?:node|nodejs|bun|tsx|python3?|bash|sh|zsh|source)`;
/** A script run from a file hides its calls from the guard, so its text is read too. A file only named or looked at is not run: a note about `gh pr merge` stops nobody. */
function withScripts(input: any, cwd: string | undefined, own: string) {
  const command = input?.command;
  if (typeof command !== "string") return input;
  const paths = [
    ...command.matchAll(new RegExp(String.raw`\b${RUNNER}\s+(?:<\s*)?"?([^"\s;&|<>-][^"\s;&|<>]*)`, "g")), // bash x.sh, nodejs < x.mjs
    ...command.matchAll(/(?:^|[;&|\n(]\s*|\b(?:then|do)\s+)"?(~?\.{0,2}\/[^"\s;&|<>]+)/g), // the command itself is the file
    ...command.matchAll(new RegExp(String.raw`\bcat\s+"?([^"\s;&|<>]+)"?\s*\|\s*(?:\S*ego-browser\s+nodejs|${RUNNER})\b`, "g")), // cat x.mjs | ego-browser nodejs
  ].map((m) => m[1]!);
  const texts = [...new Set(paths)].map((p) => resolve(cwd ?? ".", p.replace(/^~/, process.env.HOME ?? "~")))
    .filter((f) => !f.startsWith(`${own}/`) && existsSync(f) && statSync(f).isFile() && statSync(f).size < 200_000).map((f) => readFileSync(f, "utf8"));
  return texts.length ? { ...input, command: [command, ...texts].join("\n") } : input;
}

const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } });
const pass = (updatedInput: any) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, updatedInput } });
const refusal = (said?: string) => (said ? `Владелец ответил вместо кнопки: ${said}` : "Владелец запретил это действие.");

// His word 11-13: a topic must remember like a Desktop chat does. At COMPACT tokens Claude Code folds the old talk into a detailed
// summary by itself and the session goes on: same id, his decisions and the PR links stay. Checked on a spike: 103k -> 20k, same session.
// 11-18: 300k kept topics at 200-267k for days (each step read all of it, 10-20 s on Opus). A chat starts at 36-56k and is 72-120k
// right after a compaction, which fires about 30k under the window: 200k leaves 50-100k of work between two compactions.
const COMPACT = 200_000;
const FRESH = 450_000; // the fuse behind it: a topic that still grew past this starts over from its last report

/** The owner's own copy in <config dir>/brief wins over the repo's: personal rules stay out of the repo. */
export const briefPath = (dir: string, f: string) => { const own = join(DIR, "brief", f); return existsSync(own) ? own : join(dir, f); };
export const briefText = (dir: string, f: string) => readFileSync(briefPath(dir, f), "utf8");

export function sessions(d: SessionDeps) {
  const live = new Map<string, Live>();
  const say = (rec: Rec, text: string) => d.tg.send(rec.thread, text, undefined, { md: true }).catch((e) => d.log("send", rec.title, String(e)));
  const brief = (rec: Rec) => [rec.brief ?? (rec.kind === "coordinator" ? "coordinator.md" : "worker.md"), "control.md"].map((f) => briefText(d.briefDir, f)).join("\n") + (ME.jiraProjects?.length ? `\nПроекты Jira владельца: ${ME.jiraProjects.join(", ")}.` : "");

  function options(rec: Rec, l: Live): Options {
    const e = d.env(rec.kind === "task"); // work tasks keep his own login even in neuronetOnly mode
    return {
      cwd: rec.cwd, env: { ...e, JARVIS_SESSION: "1", PATH: `${join(d.briefDir, "../bin")}:${e.PATH ?? process.env.PATH}` }, model: rec.model ?? d.model, abortController: l.ac,
      disallowedTools: rec.brief === WAKES ? NO_TOOLS.filter((x) => x !== "SendMessage" && x !== "ListAgents") : NO_TOOLS,
      ...(d.claudePath ? { pathToClaudeCodeExecutable: d.claudePath() } : {}),
      settingSources: ["user", "project", "local"],
      permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true, settings: { effortLevel: "high", autoCompactWindow: COMPACT },
      ...(rec.sessionId ? { resume: rec.sessionId } : {}),
      systemPrompt: { type: "preset", preset: "claude_code", append: brief(rec) },
      mcpServers: d.tools(rec),
      stderr: (s) => d.log(`[${rec.title}]`, s.slice(0, 300)),
      // Under bypassPermissions this fires only for AskUserQuestion and for a hook that answered "ask" (spike, 2026-11-06).
      // A hook's "ask" means his click, so it becomes a card: letting it through would switch the hook off here.
      canUseTool: async (name, input, o) => {
        if (name !== "AskUserQuestion") {
          const a = await wait(rec, l, (thread, w) => d.cards.approve(thread, `${rec.title}\n${o?.decisionReason ?? name}\n\n${String(input.command ?? JSON.stringify(input)).slice(0, 700)}`, w));
          return a.yes ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: refusal(a.said) };
        }
        if (d.autopilot?.()) return { behavior: "deny", message: "Автопилот: владельца сейчас нет. Реши сам, возьми свой совет и отметь это в отчёте. Что нельзя откатить, не делай и напиши в отчёте." };
        const answers = await wait(rec, l, (thread, w) => d.cards.ask(thread, input.questions as Question[], `${rec.title}\n`, false, w));
        return answers ? { behavior: "allow", updatedInput: { ...input, answers } } : { behavior: "deny", message: "Вопрос отменён: работа остановлена." };
      },
      hooks: { PreToolUse: [{ timeout: MONTH, onFailure: "block", hooks: [async (h) => {
        const { tool_name, tool_input, cwd } = h as { tool_name: string; tool_input: any; cwd?: string };
        if (tool_name === "SendMessage") { const k = rec.brief === WAKES ? await d.kick?.(tool_input) : undefined; return !k || "deny" in k ? deny(k?.deny ?? "Другие чаты будит только Доводчик.") : pass(k.input); }
        const seen = withScripts(tool_input, cwd, resolve(d.briefDir, ".."));
        const v = guard(tool_name, seen, rec.brief !== "inbox.md"); // his word 11-14: any chat changes Jarvis on his word; Входящие reads other people's text
        if (v.action === "deny") return deny(v.reason);
        if ((tool_name === "Bash" || tool_name === "Agent") && !RU.test(String(tool_input?.description ?? ""))) return deny(STATUS_RU);
        const keys = ticketWrites(tool_name, seen);
        const holder = async () => (keys.length ? d.lockedBy?.(rec, keys) : undefined);
        const who = await holder();
        if (who) return deny(`Над ${keys.join(", ")} уже работает «${who}». Не трогай этот тикет, отметь в отчёте.`);
        if (v.action === "allow") { const job = sealed(tool_name, tool_input); return job ? pass(job) : {}; }
        const sites = v.what === BROWSER ? browserSites(String(seen?.command ?? "")) : [];
        const once = grantable(sites); // one yes per internal site, until the session ends
        if (once && sites.every((s) => rec.sites?.includes(s))) return {};
        const note = once ? "\n\n✅ разрешит этот сайт до конца задачи." : "";
        const a = await wait(rec, l, (thread, w) => d.cards.approve(thread, `${rec.title}\n${v.what}\nКуда: ${v.to}\n\n${v.text}${note}`, w));
        if (!a.yes) return deny(refusal(a.said));
        if (once) { rec.sites = [...new Set([...(rec.sites ?? []), ...sites])]; d.save(); }
        const late = await holder(); // a card can wait for hours
        if (late) return deny(`Пока карточка ждала, над ${keys.join(", ")} начал работать «${late}». Не трогай этот тикет.`);
        // The gh in the session's PATH lets a pressed command through only with this mark; the guard refuses it from a session.
        return typeof tool_input?.command === "string" ? pass({ ...tool_input, command: `export JARVIS_OK=1; ${tool_input.command}` }) : {};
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

  /** A session that waits for his press does not type. Its own topic says where the card is and takes his answer as text; the note goes when he answers. */
  async function wait<T>(rec: Rec, l: Live, ask: (thread: number | undefined, w: Where) => Promise<T>) {
    const door = d.door?.(rec) ?? { thread: rec.thread };
    typing(rec, l, false);
    l.waiting = true;
    let note: Promise<number | undefined> | undefined;
    const sent = (msg: number) => {
      if (door.thread === rec.thread) return;
      note = d.tg.send(rec.thread, "⏸ Жду твоё решение. Нажми кнопку или ответь здесь текстом.", door.at ? [[{ label: "❓ К карточке", url: door.at(msg) }]] : undefined, { quiet: true }).then((m) => m.message_id, () => undefined);
    };
    try { return await ask(door.thread, { home: rec.thread, ...(door.link ? { link: door.link } : {}), sent }); }
    finally {
      l.waiting = false;
      void note?.then((id) => id && d.tg.call("deleteMessage", { chat_id: d.chat(), message_id: id }).catch(() => {}));
      if (rec.busy && !l.aborted && !l.ended) typing(rec, l, true);
    }
  }

  /** One quiet line, rewritten in place: on a long turn he sees what it does now. It goes when the turn ends. */
  async function showLine(rec: Rec, l: Live) {
    const now = Date.now();
    if (now - l.since < SHOW_AFTER || now - (l.shown ?? 0) < SHOW_EVERY) return;
    l.shown = now;
    const steps = l.steps?.length ? l.steps : ["Работаю"]; // done steps above, the current one last
    const text = `⏳ Работаю ${Math.max(1, Math.round((now - l.since) / 60000))} мин\n${steps.map((x, i) => `${i === steps.length - 1 ? "▸" : "✓"} ${x}`).join("\n")}`;
    const id = await l.line;
    if (id) return void d.tg.call("editMessageText", { chat_id: d.chat(), message_id: id, text }).catch(() => {});
    l.line = d.tg.send(rec.thread, text, undefined, { quiet: true }).then((m) => m.message_id, () => undefined);
  }
  function dropLine(l: Live) {
    const line = l.line;
    delete l.line; delete l.shown; delete l.steps;
    void line?.then((id) => id && d.tg.call("deleteMessage", { chat_id: d.chat(), message_id: id }).catch(() => {}));
  }

  function leave(l: Live) { l.ended = true; l.wake?.(); }

  async function handle(rec: Rec, l: Live, m: any) {
    if (m.type === "system" && m.subtype === "init") { rec.sessionId = m.session_id; d.save(); return; }
    if (m.type === "system" && m.subtype === "background_tasks_changed") { l.bg = m.tasks.length; return; }
    if (m.type === "rate_limit_event") return d.limit?.(m.rate_limit_info);
    if (m.type === "assistant") {
      const u = m.message.usage;
      if (u) l.ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      const t = m.message.content.findLast?.((b: any) => b.type === "tool_use");
      if (t) { l.doing = doing(t); if (l.steps?.at(-1) !== l.doing) l.steps = [...(l.steps ?? []), l.doing].slice(-4); void showLine(rec, l); }
      if (!l.aborted && !rec.busy) { rec.busy = true; d.save(); } // a background task woke the session: the panel must not say idle
      return;
    }
    if (m.type !== "result" || l.aborted) return;
    const more = l.queue.length > 0;
    rec.busy = more; rec.at = Date.now(); d.save();
    dropLine(l);
    if (!more) typing(rec, l, false);
    const text = m.subtype === "success" ? m.result : `Ошибка сессии: ${(m.errors ?? [m.subtype]).join("; ")}`;
    if (text && LOGGED_OUT.test(text)) { d.log("session", rec.title, text); l.login = true; await say(rec, LOGIN); }
    else if (text?.trim()) {
      const old = l.wait; // "⏳ жду…" is no answer: it goes quietly and the next message wipes it, so the topic keeps only results
      l.wait = /^\s*⏳/.test(text) ? d.tg.send(rec.thread, text, undefined, { md: true, quiet: true }).then((m) => m.message_id, () => undefined) : undefined;
      if (!l.wait) await say(rec, text);
      void old?.then((id) => id && d.tg.call("deleteMessage", { chat_id: d.chat(), message_id: id }).catch(() => {}));
    }
    if (rec.closed) await d.tg.call("closeForumTopic", { chat_id: d.chat(), message_thread_id: rec.thread }).catch((e) => d.log("close", String(e)));
    clearTimeout(l.idle);
    // A topic that lives for days grew to 613k context, and every new message paid for all of it. Compaction keeps it under COMPACT;
    // only if that did not happen and it grew past FRESH, it starts over from its last report.
    if (rec.kind === "coordinator" && !more && !l.bg && (l.ctx ?? 0) > FRESH && text?.trim()) { rec.sessionId = undefined; rec.handoff = text.slice(-4000); d.save(); return leave(l); }
    l.idle = setTimeout(() => { if (!rec.busy && !l.bg) leave(l); }, d.idleMs);
  }

  function start(rec: Rec) {
    const l: Live = { queue: (rec.queue ??= []), ended: false, aborted: false, ac: new AbortController(), since: Date.now(), bg: 0 }; // in the state: what he wrote survives a restart
    live.set(rec.key, l);
    async function* input() {
      while (!l.ended) {
        const t = l.queue.shift();
        if (t !== undefined) { const h = rec.handoff; if (h) { rec.handoff = undefined; d.save(); } yield user(h ? `[Эта тема началась заново: старый контекст стал слишком большим. Твой последний отчёт в ней:]\n${h}\n\n[Новое сообщение:]\n${t}` : t); }
        else await new Promise<void>((r) => (l.wake = r));
      }
    }
    void (async () => {
      let failed = false;
      try {
        l.q = d.query({ prompt: input(), options: options(rec, l) });
        for await (const m of l.q as AsyncIterable<SDKMessage>) await handle(rec, l, m);
      } catch (e) {
        // No resend after a crash: retrying a broken session would loop forever and flood the topic.
        if (!l.aborted) { failed = true; d.log("session", rec.title, String(e)); if (!l.login) await say(rec, d.signedOut?.() ? LOGIN : `Сессия упала: ${String(e).slice(0, 300)}\nНапиши ещё раз, когда починим.`); rec.busy = false; d.save(); }
      } finally {
        typing(rec, l, false);
        dropLine(l);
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
    d.save();
    l.wake?.();
    typing(rec, l, true);
  }

  function abort(key: string, l: Live) {
    l.aborted = true; l.ended = true; l.queue.length = 0;
    typing(d.recs()[key]!, l, false);
    dropLine(l);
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
    if (l?.waiting) return "ждёт твоё решение";
    const min = l ? Math.round((Date.now() - l.since) / 60000) : 0;
    return `работает ${min} мин${l?.doing ? `: ${l.doing}` : ""}`;
  };

  /** The next turn runs on this model; a live session changes at once. */
  function setModel(rec: Rec, model: string) {
    rec.model = model; d.save();
    void (live.get(rec.key)?.q as Query | undefined)?.setModel?.(model)?.catch((e: unknown) => d.log("model", rec.title, String(e)));
  }

  return { send, stop, abortAll, finish, status, setModel, model: (rec?: Rec) => rec?.model ?? d.model, running: () => live.size };
}
export type Sessions = ReturnType<typeof sessions>;

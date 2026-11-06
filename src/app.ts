// The service: gate, commands, routes, boot order, conveyor tick.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createSdkMcpServer, tool, type Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { cards as makeCards } from "./cards";
import { reviewsAll, reviewsOne, tick, type Pr } from "./conveyor";
import { sessions as makeSessions, type Rec, type SessionDeps } from "./sessions";
import { off, on, type CronResult, type Snapshot, type SwitchDeps } from "./switch";
import type { Tg } from "./tg";

export type Topics = { work: number; pr: number; questions: number; alerts: number; factory?: number };
export type Config = { ownerId?: number; groupId?: number; topics?: Topics; model?: string; claudeConfigDir?: string };
export type State = { offset: number; off: Snapshot | null; sessions: Record<string, Rec>; seen: Record<string, string[]>; known: Record<string, string>; phases: Record<string, string> };
export const newState = (): State => ({ offset: 0, off: null, sessions: {}, seen: {}, known: {}, phases: {} });

export type AppDeps = {
  cfg: Required<Pick<Config, "ownerId" | "groupId" | "topics">> & Config; state: State; save: () => void; tg: Tg;
  query: SessionDeps["query"]; env: () => Record<string, string>; claudePath?: string; briefDir: string; jobDir: string; idleMs: number;
  paperclip: string; sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  crons: (on: boolean, ids?: string[]) => Promise<CronResult>; away: { get: () => boolean; set: (on: boolean) => void };
  log: (...a: unknown[]) => void;
};

const COMMAND = /^\/(on|off|status|away|review)(?:@\w+)?(?:\s+(\S+))?\s*$/;
const PR_REF = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\/pull\/|#)(\d+)/;
const MEDIA = ["photo", "voice", "video", "video_note", "audio", "document", "sticker"];
const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
const slug = (title: string, fallback: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || fallback;

export const allowed = (cfg: Config, from?: { id: number }, chat?: { id: number }) =>
  !!cfg.ownerId && !!cfg.groupId && from?.id === cfg.ownerId && chat?.id === cfg.groupId;

export function createApp(d: AppDeps) {
  const { cfg, state, tg, save, log } = d;
  const chat = () => cfg.groupId;
  const cards = makeCards(tg, chat);
  const t = cfg.topics;
  let chain: Promise<unknown> = Promise.resolve();
  const run = (f: () => Promise<unknown>) => (chain = chain.then(f).catch((e) => log("run", String(e))));

  const sessions = makeSessions({
    tg, cards, chat, query: d.query, recs: () => state.sessions, save, env: d.env, claudePath: d.claudePath,
    model: cfg.model ?? "claude-opus-5-5", briefDir: d.briefDir, idleMs: d.idleMs, tools, log,
  });

  function coordinator(): Rec {
    return (state.sessions[String(t.work)] ??= { key: String(t.work), thread: t.work, title: "Работа", cwd: `${d.jobDir}/neuronet`, kind: "coordinator", busy: false });
  }

  /** The tab for repairing AI Factory: its own long session, with coordinator tools and its own brief. */
  function factory(): Rec {
    return (state.sessions[String(t.factory)] ??= { key: String(t.factory), thread: t.factory, title: "AI Factory", cwd: `${d.jobDir}/neuronet`, kind: "coordinator", brief: "factory.md", busy: false });
  }

  async function startTask(a: { title: string; repo: string; prompt: string; pr?: string }) {
    const cwd = resolve(d.jobDir, a.repo);
    if (!cwd.startsWith(`${d.jobDir}/`) || !existsSync(cwd)) throw new Error(`Нет такой папки в ${d.jobDir}: ${a.repo}`);
    const topic = await tg.call("createForumTopic", { chat_id: chat(), name: a.title.slice(0, 128) });
    const thread: number = topic.message_thread_id;
    const rec: Rec = { key: String(thread), thread, title: a.title, cwd, kind: "task", busy: false, ...(a.pr ? { pr: a.pr } : {}) };
    state.sessions[rec.key] = rec;
    sessions.send(rec, `${a.prompt}\n\nРабочая папка: ${cwd}/.worktrees/${slug(a.title, `task-${thread}`)}`);
    return rec;
  }

  function tools(rec: Rec): Options["mcpServers"] {
    const post = tool("post", "Написать в тему Telegram: work, pr, questions, alerts, factory. Только статусы и ссылки.",
      { topic: z.enum(["work", "pr", "questions", "alerts", "factory"]), text: z.string() },
      async (a) => { await tg.send(t[a.topic], a.text); return ok("отправлено"); });
    if (rec.kind === "task") {
      const finish = tool("finish_task", "Задача готова: итог уйдёт в тему, тема закроется.", { summary: z.string() },
        async (a) => { await tg.send(rec.thread, a.summary); sessions.finish(rec); return ok("тема закроется в конце хода"); });
      return { jarvis: createSdkMcpServer({ name: "jarvis", tools: [finish, post] }) };
    }
    const start = tool("start_task", "Завести задачу: своя тема и своя сессия. repo = папка в ~/Documents/Job.",
      { title: z.string(), repo: z.string(), prompt: z.string() },
      async (a) => { const r = await startTask(a); return ok(`Задача заведена, тема ${r.thread}`); });
    const list = tool("list_tasks", "Список сессий и что они делают.", {},
      async () => ok(Object.values(state.sessions).filter((r) => !r.closed).map((r) => `${r.title}: ${sessions.status(r)}`).join("\n") || "пусто"));
    return { jarvis: createSdkMcpServer({ name: "jarvis", tools: [start, list, post] }) };
  }

  const switchDeps = (thread?: number): SwitchDeps => ({
    paperclip: d.paperclip, sessions, say: (text) => tg.send(thread, text), crons: d.crons,
    getSnapshot: () => state.off, setSnapshot: (s) => { state.off = s; save(); },
    resume: (keys) => keys.forEach((k) => { const r = state.sessions[k]; if (r) sessions.send(r, "Работу прервал выключатель. Продолжай с того места, где остановился."); }),
    claude: (args) => d.sh(["claude", ...args]),
  });

  async function status() {
    const out = [state.off ? "Выключено" : "Включено", `Away: ${d.away.get() ? "да" : "нет"}`];
    for (const r of Object.values(state.sessions).filter((x) => !x.closed)) out.push(`• ${r.title}: ${sessions.status(r)}`);
    try {
      const st = (await (await fetch(`${d.paperclip}/reviews/state.json`, { signal: AbortSignal.timeout(20_000) })).json()) as { prs: Pr[]; conveyorOn: boolean };
      out.push(`Paperclip: ${st.conveyorOn ? "работает" : "на паузе"}`);
      for (const p of st.prs) out.push(`PR ${p.repo.split("/")[1]}#${p.number}: ${p.state}, CI ${p.ci ?? "?"}${p.isInMergeQueue ? ", в очереди" : ""}`);
    } catch (e) { out.push(`Paperclip не отвечает: ${String(e).slice(0, 100)}`); }
    return out.join("\n");
  }

  /** The manual door: reviews start by themselves, this is for when something broke. */
  async function review(thread: number | undefined, arg?: string) {
    if (state.off) return void (await tg.send(thread, "Выключено. /on включает."));
    const m = arg ? PR_REF.exec(arg) : null;
    if (arg && !m) return void (await tg.send(thread, "Не понял PR. Пример: /review https://github.com/xsolla/neuronet/pull/1"));
    const url = m ? `https://github.com/${m[1]}/pull/${m[2]}` : "";
    const r = await (url ? reviewsOne(d.paperclip, url) : reviewsAll(d.paperclip));
    await tg.send(thread, r.ok ? `Ревью запущено: ${url || "все открытые PR"}` : `Не запустилось: ${r.status}`);
  }

  async function onCommand(cmd: string, thread?: number, arg?: string) {
    if (cmd === "off") return void run(() => off(switchDeps(thread)));
    if (cmd === "on") return void run(() => on(switchDeps(thread)));
    if (cmd === "status") return void (await tg.send(thread, await status()));
    if (cmd === "review") return review(thread, arg);
    d.away.set(!d.away.get());
    if (!d.away.get()) await cards.cancelDesktop();
    await tg.send(thread, d.away.get() ? "Away включён: вопросы из чатов Desktop идут в тему Вопросы." : "Away выключен: вопросы снова в приложении.");
  }

  async function route(m: any) {
    const thread: number | undefined = m.is_topic_message ? m.message_thread_id : undefined;
    const text = (m.text ?? m.caption ?? "").trim();
    if (!text) { if (MEDIA.some((k) => m[k])) await tg.send(thread, "Пока понимаю только текст."); return; }
    if (state.off) return void (await tg.send(thread, "Выключено. /on включает."));
    if (cards.reply(thread, text)) return;
    if (thread === t.work) return sessions.send(coordinator(), text);
    if (t.factory && thread === t.factory) return sessions.send(factory(), text);
    const feed = thread === undefined ? "General" : thread === t.pr ? "PR" : thread === t.questions ? "Вопросы" : thread === t.alerts ? "Алерты" : null;
    if (feed) return sessions.send(coordinator(), `[Из темы ${feed}] ${text}`);
    const rec = (state.sessions[String(thread)] ??= {
      key: String(thread), thread, cwd: `${d.jobDir}/neuronet`, kind: "task", busy: false,
      title: m.reply_to_message?.forum_topic_created?.name ?? `Тема ${thread}`,
    });
    sessions.send(rec, text);
  }

  async function onPress(cb: any) {
    if (!allowed(cfg, cb.from, cb.message?.chat)) return tg.call("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
    const data: string = cb.data ?? "";
    if (data.startsWith("c:")) return cards.press(cb);
    const [, what, ref] = data.split(":");
    const [repo, n] = (ref ?? "").split("#");
    const url = `https://github.com/${repo}/pull/${n}`;
    await tg.call("answerCallbackQuery", { callback_query_id: cb.id, ...(state.off ? { text: "Выключено" } : {}) }).catch(() => {});
    if (state.off) return;
    await tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    if (what === "review") {
      const r = await reviewsOne(d.paperclip, url);
      await tg.send(t.pr, r.ok ? `Ревью и правки запущены: ${url}` : `Не запустилось: ${url} ${r.status}`);
    } else if (what === "ready") {
      const r = await d.sh(["gh", "pr", "ready", url]);
      delete state.seen[url]; save();
      await tg.send(t.pr, r.code === 0 ? `Открыт, очередь на следующем тике: ${url}` : `Не открылся: ${url} ${r.out.slice(0, 200)}`);
    }
  }

  async function onUpdate(u: any) {
    if (u.callback_query) return onPress(u.callback_query);
    const m = u.message;
    if (!m) return;
    if (!allowed(cfg, m.from, m.chat)) return void log("drop", `from ${m.from?.id} chat ${m.chat?.id}`);
    const cmd = COMMAND.exec(m.text ?? "");
    if (cmd) return onCommand(cmd[1]!, m.is_topic_message ? m.message_thread_id : undefined, cmd[2]);
    return route(m);
  }

  async function worker(pr: Pr, kind: string) {
    const what = kind === "ci" ? "CI красный" : kind === "conflict" ? "Конфликт с базой" : "Codex не закрыл замечания";
    const prompt = `${what} на PR ${pr.url}. Почини в ветке этого PR и запушь. Ветку, которая просто отстала от базы, не обновляй.`;
    const live = Object.values(state.sessions).find((r) => r.pr === pr.url && !r.closed);
    if (live) return sessions.send(live, prompt);
    await startTask({ title: `${pr.repo.split("/")[1]}#${pr.number} ${kind}`, repo: pr.repo.split("/")[1]!, prompt, pr: pr.url })
      .catch((e) => tg.send(t.pr, `${what}: ${pr.url}\nРабочего не завёл: ${String(e).slice(0, 200)}`));
  }

  async function tickOnce() {
    if (state.off) return;
    await tick({
      paperclip: d.paperclip, sh: d.sh, seen: state.seen, known: state.known, phases: state.phases, log, worker,
      card: (text, b) => tg.send(t.pr, text, b ? [[b]] : undefined), report: (text) => tg.send(t.pr, text),
    });
    save();
  }

  const isSwitch = (u: any) => allowed(cfg, u.message?.from, u.message?.chat) && /^\/(on|off)\b/.test(u.message?.text ?? "");
  const updates = (timeout: number) => tg.call<any[]>("getUpdates", { offset: state.offset, timeout, allowed_updates: ["message", "callback_query", "my_chat_member"] });

  /** The switch goes first: a /off sent while the Mac slept must land before anything starts. */
  async function boot() {
    const backlog: any[] = [];
    for (let batch = await updates(0); batch.length; batch = await updates(0)) {
      backlog.push(...batch);
      state.offset = batch.at(-1).update_id + 1;
      save();
    }
    for (const u of backlog.filter(isSwitch)) await onUpdate(u);
    await chain;
    if (!state.off)
      for (const r of Object.values(state.sessions).filter((x) => x.busy && !x.closed))
        sessions.send(r, "Служба перезапустилась посреди работы. Продолжай с того места, где остановился.");
    for (const u of backlog.filter((x) => !isSwitch(x))) await onUpdate(u).catch((e) => log("update", String(e)));
  }

  async function poll(stop: () => boolean = () => false) {
    while (!stop()) {
      try {
        for (const u of await updates(50)) {
          state.offset = u.update_id + 1;
          save();
          await onUpdate(u).catch((e) => log("update", String(e)));
        }
      } catch (e) { log("poll", String(e)); await Bun.sleep(3000); }
    }
  }

  return { boot, poll, onUpdate, tickOnce, status, startTask, sessions, cards, idle: () => chain, coordinator };
}
export type App = ReturnType<typeof createApp>;

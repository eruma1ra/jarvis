// The service: gate, commands, routes, boot order, conveyor tick.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createSdkMcpServer, tool, type Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { cards as makeCards } from "./cards";
import { AGENTS, type Agent } from "./agents";
import { board, bucket, canLand, enqueue, esc, landing, link, openPrs, phase, prCard, reviewsAll, reviewsOne, stuck, tick, type Btn, type Pr } from "./conveyor";
import { sessions as makeSessions, type Rec, type SessionDeps } from "./sessions";
import { off, on, type CronResult, type Snapshot, type SwitchDeps } from "./switch";
import type { Tg } from "./tg";

export type Topics = { work: number; pr: number; questions: number; alerts: number; [agent: string]: number | undefined };
export type Config = { ownerId?: number; groupId?: number; topics?: Topics; model?: string; claudeConfigDir?: string };
export type State = { offset: number; off: Snapshot | null; sessions: Record<string, Rec>; seen: Record<string, string[]>; board?: { id: number; key: string }; alerts: Record<string, number>; tickets?: string[]; whenReady?: Record<string, number> };
export const newState = (): State => ({ offset: 0, off: null, sessions: {}, seen: {}, alerts: {} });

/** Rows of an alert-watch summary that still need someone. */
export const activeAlerts = (summary: string) =>
  [...summary.matchAll(/^- \[active\] (.+?) \| ×(\d+) \| (\S+)/gm)].map((m) => ({ sig: m[1]!, count: m[2]!, link: m[3]! }));

export type AppDeps = {
  cfg: Required<Pick<Config, "ownerId" | "groupId" | "topics">> & Config; state: State; save: () => void; tg: Tg;
  query: SessionDeps["query"]; env: () => Record<string, string>; claudePath?: string; briefDir: string; jobDir: string; idleMs: number;
  paperclip: string; sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  crons: (on: boolean, ids?: string[]) => Promise<CronResult>; away: { get: () => boolean; set: (on: boolean) => void };
  alerts?: () => Promise<string>; papercuts?: () => boolean;
  tickets?: () => Promise<{ key: string; summary: string }[]>;
  log: (...a: unknown[]) => void;
};

const CODEX_MARK = "cache/jarvis-codex/out"; // the -o path in the command line of every Codex worker
const MEMORY_HEALTH = "http://127.0.0.1:9077/health"; // local Hindsight, LaunchAgent local.hindsight
const COMMAND = /^\/(on|off|status|away|review|prs|agents|menu|start)(?:@\w+)?(?:\s+(\S+))?\s*$/;
const WORDS: Record<string, string> = { "📋 pr": "prs", pr: "prs", prs: "prs", "пр": "prs", "пиары": "prs", "🎛 пульт": "status", "пульт": "status", "🤖 агенты": "agents", "агенты": "agents" };
const clock = () => new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Vladivostok" });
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
  let boardHeld = 0; // while he reads a PR card in the pinned list, the tick does not turn it back into the list
  const run = (f: () => Promise<unknown>) => (chain = chain.then(f).catch((e) => log("run", String(e))));

  const sessions = makeSessions({
    tg, cards, chat, query: d.query, recs: () => state.sessions, save, env: d.env, claudePath: d.claudePath,
    model: cfg.model ?? "claude-opus-5-5", briefDir: d.briefDir, idleMs: d.idleMs, tools, log,
  });

  /** A fixed topic: its own long session with coordinator tools, so the answer stays in that topic. */
  function desk(thread: number | undefined, title: string, brief?: string): Rec {
    const key = String(thread ?? "general");
    return (state.sessions[key] ??= { key, ...(thread ? { thread } : {}), title, cwd: `${d.jobDir}/neuronet`, kind: "coordinator", ...(brief ? { brief } : {}), busy: false });
  }
  const coordinator = () => desk(t.work, "Работа");
  const topicUrl = (thread: number) => `https://t.me/c/${String(chat()).replace(/^-100/, "")}/${thread}`;
  const agentDesk = (a: Agent) => desk(t[a.id], a.title, a.brief);

  /** Every Claude session on this Mac: Desktop chats, background ones. */
  async function peers() {
    const r = await d.sh(["claude", "agents", "--json"]);
    try { return (JSON.parse(r.out) as { name?: string; status?: string; cwd?: string; kind?: string }[]).filter((x) => x.name); } catch { return []; }
  }

  /** A session already busy on the same ticket or PR. Two agents on one thing is how work collides. */
  async function sameWork(text: string) {
    const keys = text.match(/\b[A-Z][A-Z0-9]+-\d+\b|#\d{2,}/g) ?? [];
    if (!keys.length) return undefined;
    return (await peers()).find((p) => p.status === "busy" && keys.some((k) => p.name!.includes(k)));
  }

  async function startTask(a: { title: string; repo: string; prompt: string; pr?: string }) {
    const cwd = resolve(d.jobDir, a.repo);
    if (!cwd.startsWith(`${d.jobDir}/`) || !existsSync(cwd)) throw new Error(`Нет такой папки в ${d.jobDir}: ${a.repo}`);
    const twin = Object.values(state.sessions).find((r) => !r.closed && (r.title === a.title || (a.pr && r.pr === a.pr)));
    if (twin) { sessions.send(twin, a.prompt); return twin; }
    const topic = await tg.call("createForumTopic", { chat_id: chat(), name: a.title.slice(0, 128) });
    const thread: number = topic.message_thread_id;
    const rec: Rec = { key: String(thread), thread, title: a.title, cwd, kind: "task", busy: false, ...(a.pr ? { pr: a.pr } : {}) };
    state.sessions[rec.key] = rec;
    sessions.send(rec, `${a.prompt}\n\nРабочая папка: ${cwd}/.worktrees/${slug(a.title, `task-${thread}`)}`);
    return rec;
  }

  function tools(rec: Rec): Options["mcpServers"] {
    const post = tool("post", "Написать в другую тему Telegram. Только статусы и ссылки.",
      { topic: z.enum(["work", "pr", "questions", "alerts", ...AGENTS.map((a) => a.id)]), text: z.string() },
      async (a) => { await tg.send(t[a.topic], a.text, undefined, { md: true }); return ok("отправлено"); });
    if (rec.kind === "task") {
      const finish = tool("finish_task", "Задача готова: итог уйдёт в тему, тема закроется.", { summary: z.string() },
        async (a) => { await tg.send(rec.thread, a.summary, undefined, { md: true }); sessions.finish(rec); return ok("тема закроется в конце хода"); });
      return { jarvis: createSdkMcpServer({ name: "jarvis", tools: [finish, post] }) };
    }
    const start = tool("start_task", "Завести задачу: своя тема и своя сессия. repo = папка в ~/Documents/Job.",
      { title: z.string(), repo: z.string(), prompt: z.string() },
      async (a) => {
        const busy = await sameWork(`${a.title} ${a.prompt}`);
        if (busy) return ok(`Не завёл: над этим уже работает сессия «${busy.name}». Напиши ей через SendMessage или подожди.`);
        const r = await startTask(a);
        return ok(`Задача заведена, тема ${r.thread}`);
      });
    const all = tool("list_sessions", "Все сессии Claude на этом Mac: чаты Desktop, фоновые, рабочие. Смотри перед новой работой.", {},
      async () => ok((await peers()).map((p) => `${p.name} | ${p.status} | ${p.cwd}`).join("\n") || "пусто"));
    const list = tool("list_tasks", "Список сессий и что они делают.", {},
      async () => ok(Object.values(state.sessions).filter((r) => !r.closed).map((r) => `${r.title}: ${sessions.status(r)}`).join("\n") || "пусто"));
    // An agent does its own work; only the coordinator opens new sessions, and only on his word.
    return { jarvis: createSdkMcpServer({ name: "jarvis", tools: rec.brief ? [list, all, post] : [start, list, all, post] }) };
  }

  const switchDeps = (thread?: number): SwitchDeps => ({
    paperclip: d.paperclip, sessions, say: (text) => tg.send(thread, text), crons: d.crons,
    getSnapshot: () => state.off, setSnapshot: (s) => { state.off = s; save(); },
    resume: (keys) => keys.forEach((k) => { const r = state.sessions[k]; if (r) sessions.send(r, "Работу прервал выключатель. Продолжай с того места, где остановился."); }),
    claude: (args) => d.sh(["claude", ...args]),
    stopCodex: () => d.sh(["pkill", "-f", CODEX_MARK]),
  });

  async function panel(): Promise<{ text: string; rows: Btn[][] }> {
    const away = d.away.get();
    const out = ["🎛 <b>Пульт Jarvis</b>", state.off ? "🔴 Всё выключено" : "🟢 Всё работает", `✈️ Away: ${away ? "вкл, вопросы из Desktop идут сюда" : "выкл"}`];
    try {
      const { prs, conveyorOn } = await openPrs(d.paperclip, d.sh);
      const n = (b: string) => prs.filter((p) => bucket(p) === b).length;
      out.push(`📋 PR: 🟢 ${n("ready")} · 🔵 ${n("work")} · 🔴 ${n("stuck")} · 🟡 ${n("queue")}`, `🏭 Paperclip: ${conveyorOn ? "работает" : "на паузе"}`);
    } catch (e) { out.push(`🏭 Paperclip не отвечает: ${esc(String(e).slice(0, 100))}`); }
    if ((await d.sh(["pgrep", "-f", CODEX_MARK])).code === 0) out.push("🤖 Рабочие Codex заняты");
    out.push((await d.sh(["curl", "-sf", "-m", "2", MEMORY_HEALTH])).code === 0 ? "🧠 Память: работает" : "🧠 Память не отвечает");
    const live = Object.values(state.sessions).filter((x) => !x.closed).map((r) => `▫️ ${esc(r.title)}: ${esc(sessions.status(r))}`);
    if (live.length) out.push("", "<b>Сессии</b>", ...live);
    return { text: out.join("\n"), rows: [
      [state.off ? { label: "🟢 Включить всё", data: "u:on" } : { label: "🔴 Выключить всё", data: "u:off" }],
      [{ label: `✈️ Away: ${away ? "выключить" : "включить"}`, data: "u:away" }, { label: "🔁 Ревью всем", data: "u:reviewall" }],
      [{ label: "📋 Мои PR", data: "u:prs" }, { label: "🤖 Агенты", data: "u:agents" }, { label: "🔄 Обновить", data: "u:panel" }],
    ] };
  }

  /** The agents: a press starts one, it reports in its own topic. Nothing here starts by itself. */
  function agentsPanel(): { text: string; rows: Btn[][] } {
    const list = AGENTS.filter((a) => t[a.id]);
    const rec = (a: Agent) => state.sessions[String(t[a.id])];
    const lines = list.map((a) => `${a.icon} <b>${esc(a.title)}</b>: ${rec(a) ? esc(sessions.status(rec(a)!)) : "спит"}`);
    const rows: Btn[][] = list.map((a) => [
      rec(a)?.busy ? { label: `⏹ ${a.title}`, data: `a:stop:${a.id}` } : { label: `▶️ ${a.title}`, data: `a:go:${a.id}` },
      { label: "💬 Тема", url: topicUrl(t[a.id]!) },
    ]);
    rows.push([{ label: "🚀 Запустить всех", data: "a:all" }, { label: "🔄 Обновить", data: "a:panel" }]);
    return { text: ["🤖 <b>Агенты</b>", "Сами не стартуют. Нажал — агент начал и отчитался в своей теме. Не вливают и не пишут от твоего имени.", "", ...lines].join("\n"), rows };
  }
  const status = async () => (await panel()).text.replace(/<[^>]+>/g, "");

  const waiting = () => Object.keys(state.whenReady ?? {});
  const listBoard = async () => board((await openPrs(d.paperclip, d.sh)).prs, clock(), waiting());

  /** The pinned list in topic PR, rewritten in place: no notification, always current. */
  async function liveBoard(prs: Pr[]) {
    if (Date.now() < boardHeld) return;
    const b = board(prs, clock(), waiting());
    if (state.board && state.board.key === b.key) return;
    if (!state.board || !(await tg.edit(state.board.id, b.text, b.rows))) {
      const m = await tg.send(t.pr, b.text, b.rows, { html: true });
      state.board = { id: m.message_id, key: b.key };
      await tg.call("pinChatMessage", { chat_id: chat(), message_id: m.message_id, disable_notification: true }).catch((e) => log("pin", String(e)));
    } else state.board.key = b.key;
    save();
  }

  /** Into the queue or straight into the base, with the head pinned. Only ever behind his press. */
  async function land(pr: Pr) {
    if (landing(pr) === "merge") {
      const r = await d.sh(["gh", "pr", "merge", pr.url, "--squash", "--match-head-commit", pr.head]);
      return r.code === 0 ? "🔀 Влит" : `Не влился: ${r.out.slice(0, 150)}`;
    }
    const v = await d.sh(["gh", "pr", "view", pr.url, "--json", "id", "-q", ".id"]);
    const r = v.code === 0 ? await enqueue(pr, v.out.trim(), d.sh) : v;
    return r.code === 0 ? "🚀 В очереди" : `Не встал в очередь: ${r.out.slice(0, 150)}`;
  }

  /** PRs he pressed 🚀 on, now clean and green. /off stops this with the rest of the tick. */
  async function landWaiting() {
    const wish = state.whenReady ?? {};
    if (!Object.keys(wish).length) return;
    const { prs } = await openPrs(d.paperclip, d.sh);
    for (const url of Object.keys(wish)) {
      const pr = prs.find((p) => p.url === url);
      if (pr && !pr.isInMergeQueue && !canLand(pr)) continue;
      delete wish[url];
      if (pr && !pr.isInMergeQueue) await tg.send(t.pr, `${esc(await land(pr))}: ${link(pr)}`, undefined, { html: true });
    }
    save();
  }

  /** One door for every PR button. */
  async function act(verb: string, url: string) {
    if (verb === "review") { const r = await reviewsOne(d.paperclip, url); return r.ok ? "🔁 Ревью запущено" : `Не запустилось: ${r.status}`; }
    if (verb === "unland") { delete state.whenReady?.[url]; save(); return "✖️ Не вливаю"; }
    const pr = (await openPrs(d.paperclip, d.sh)).prs.find((p) => p.url === url);
    if (!pr) return "PR уже закрыт";
    if (verb === "ready") {
      const r = await d.sh(["gh", "pr", "ready", url]);
      delete state.seen[url]; save();
      return r.code === 0 ? "📂 Открыт из драфта" : `Не открылся: ${r.out.slice(0, 150)}`;
    }
    if (verb === "bypass") {
      if (pr.state !== "clean" || pr.mergeable !== "MERGEABLE") return `Пока нельзя: ${phase(pr)}`;
      const r = await d.sh(["gh", "pr", "merge", url, "--admin", "--squash", "--match-head-commit", pr.head]);
      return r.code === 0 ? "⚡ Влит байпасом" : `Не влился: ${r.out.slice(0, 150)}`;
    }
    if (verb === "fix") {
      const kind = stuck(pr);
      if (!kind) return `Чинить нечего: ${phase(pr)}`;
      await worker(pr, kind);
      return "🛠 Рабочий запущен";
    }
    if (!landing(pr)) return "Этот PR вливается не отсюда.";
    if (pr.isDraft) {
      const r = await d.sh(["gh", "pr", "ready", url]);
      if (r.code !== 0) return `Не открылся: ${r.out.slice(0, 150)}`;
      delete state.seen[url];
      pr.isDraft = false;
    }
    if (canLand(pr)) return land(pr);
    (state.whenReady ??= {})[url] = Date.now();
    save();
    return "🚀 Вольётся, когда будет готов";
  }

  async function menu(thread?: number) {
    await tg.send(thread, "Кнопки внизу: 📋 PR, 🤖 Агенты и 🎛 Пульт. Они работают в любой теме.", undefined, { keyboard: true });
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
    if (cmd === "status") { const p = await panel(); return void (await tg.send(thread, p.text, p.rows, { html: true })); }
    if (cmd === "prs") { const b = await listBoard(); return void (await tg.send(thread, b.text, b.rows, { html: true })); }
    if (cmd === "agents") { const p = agentsPanel(); return void (await tg.send(thread, p.text, p.rows, { html: true })); }
    if (cmd === "menu" || cmd === "start") return menu(thread);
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
    if (thread === undefined) { // Основной is the base: one coordinator, so no second session here
      sessions.send(coordinator(), text);
      return void (await tg.send(undefined, "Передал в тему Работа.", [[{ label: "💬 Работа", url: topicUrl(t.work) }]]));
    }
    const agent = AGENTS.find((a) => t[a.id] && t[a.id] === thread);
    if (agent) return sessions.send(agentDesk(agent), text);
    const fixed = thread === t.pr ? "PR" : thread === t.questions ? "Вопросы" : thread === t.alerts ? "Алерты" : null;
    if (fixed) return sessions.send(desk(thread, fixed), text);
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
    const [ns, what, ref] = data.split(":");
    const [repo, n] = (ref ?? "").split("#");
    const url = `https://github.com/${repo}/pull/${n}`;
    const msg: number = cb.message?.message_id;
    const thread: number | undefined = cb.message?.is_topic_message ? cb.message.message_thread_id : undefined;
    const toast = (text?: string) => tg.call("answerCallbackQuery", { callback_query_id: cb.id, ...(text ? { text: text.slice(0, 190) } : {}) }).catch(() => {});
    if (ns === "a") {
      const redraw = async () => { const p = agentsPanel(); await tg.edit(msg, p.text, p.rows); };
      if (what === "panel") { await toast("Обновлено"); return redraw(); }
      if (state.off) return void (await toast("Выключено. Сначала включи."));
      const list = AGENTS.filter((a) => t[a.id] && (what === "all" || a.id === ref));
      if (what === "stop") list.forEach((a) => sessions.stop(agentDesk(a)));
      else list.filter((a) => !agentDesk(a).busy).forEach((a) => sessions.send(agentDesk(a), a.go));
      await toast(what === "stop" ? "⏹ Остановлен" : what === "all" ? "🚀 Запущены" : "▶️ Запущен");
      return redraw();
    }
    if (ns === "t") {
      if (what === "take" && state.off) return void (await toast("Выключено"));
      if (what === "take") sessions.send(coordinator(), `Возьми в работу тикет ${ref}: прочитай его, найди репозиторий и заведи задачу через start_task.`);
      const done = what === "take" ? "▶️ Взято" : "🚫 Не берём";
      await toast(done);
      return void (await tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: msg, reply_markup: { inline_keyboard: [[{ text: done, url: `https://xsolla.atlassian.net/browse/${ref}` }]] } }).catch(() => {}));
    }
    if (ns === "u") {
      const redraw = async () => { const b = await listBoard(); await tg.edit(msg, b.text, b.rows); };
      const hold = (ms: number) => { if (msg === state.board?.id) { boardHeld = Date.now() + ms; state.board.key = ""; } };
      const open = async () => {
        const pr = (await openPrs(d.paperclip, d.sh)).prs.find((p) => p.url === url);
        if (!pr) { await toast("PR уже закрыт"); hold(0); return redraw(); }
        hold(600_000);
        const c = prCard(pr, waiting().includes(url), clock());
        await tg.edit(msg, c.text, c.rows);
      };
      const repanel = async () => { const p = await panel(); await tg.edit(msg, p.text, p.rows); };
      if (what === "open") { await toast(); return open(); }
      if (what === "refresh") { hold(0); await toast("Обновлено"); return redraw(); }
      if (what === "panel") { await toast(); return repanel(); }
      if (what === "prs") { await toast(); return onCommand("prs", thread); }
      if (what === "agents") { await toast(); return onCommand("agents", thread); }
      if (what === "off" || what === "on") { await toast(what === "off" ? "Выключаю" : "Включаю"); await onCommand(what, thread); await chain; return repanel(); }
      if (what === "away") { d.away.set(!d.away.get()); if (!d.away.get()) await cards.cancelDesktop(); await toast(d.away.get() ? "Away включён" : "Away выключен"); return repanel(); }
      if (state.off) return void (await toast("Выключено. Сначала включи."));
      if (what === "reviewall") { const r = await reviewsAll(d.paperclip); return void (await toast(r.ok ? "🔁 Ревью запущено на всех PR" : `Не запустилось: ${r.status}`)); }
      await toast(await act(what!, url));
      return open();
    }
    if (state.off) return void (await toast("Выключено"));
    const result = await act(what!, url);
    await toast(result);
    await tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: msg, reply_markup: { inline_keyboard: [[{ text: result.slice(0, 60), url }]] } }).catch(() => {});
  }

  async function onUpdate(u: any) {
    if (u.callback_query) return onPress(u.callback_query);
    const m = u.message;
    if (!m) return;
    if (!allowed(cfg, m.from, m.chat)) return void log("drop", `from ${m.from?.id} chat ${m.chat?.id}`);
    const where = m.is_topic_message ? m.message_thread_id : undefined;
    const cmd = COMMAND.exec(m.text ?? "");
    if (cmd) return onCommand(cmd[1]!, where, cmd[2]);
    const word = WORDS[(m.text ?? "").trim().toLowerCase()];
    if (word) return onCommand(word, where);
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
    await landWaiting();
    await tick({
      paperclip: d.paperclip, sh: d.sh, seen: state.seen, log, board: liveBoard, waiting: waiting(),
      card: (text, url, b) => tg.send(t.pr, text, [...(b?.length ? [b] : []), [{ label: "🌐 Открыть", url }]], { html: true }),
    });
    save();
  }

  /** Daily: one card when something tripped agents. The Инфра agent starts on his press. */
  async function papercutsOnce() {
    if (state.off || !t.infra || !d.papercuts?.()) return;
    await tg.send(t.infra, "🧰 В papercuts есть новые строки.", [[{ label: "▶️ Разобрать", data: "a:go:infra" }]]);
  }

  /** Hourly: what alert-watch still holds open goes to topic Алерты, once per signature. */
  async function alertsOnce() {
    if (state.off || !d.alerts) return;
    const active = activeAlerts(await d.alerts());
    log("alerts: active", active.length);
    for (const a of active) {
      if (state.alerts[a.sig]) continue;
      state.alerts[a.sig] = Date.now();
      await tg.send(t.alerts, `🚨 <b>Нужен разбор</b>\n${esc(a.sig)} · ×${esc(a.count)}`, a.link.startsWith("http") ? [[{ label: "🌐 Открыть", url: a.link }]] : undefined, { html: true });
    }
    save();
  }

  /** Every 15 min: a new Service Desk ticket goes straight to the Тикеты agent, any other new ticket gets a card in Работа.
   *  The first run only remembers what is already there. */
  async function ticketsOnce() {
    if (state.off || !d.tickets) return;
    const open = (await d.tickets()).filter((x) => /^[A-Z][A-Z0-9]+-\d+$/.test(x.key));
    const fresh = state.tickets ? open.filter((x) => !state.tickets!.includes(x.key)) : [];
    state.tickets = [...new Set([...(state.tickets ?? []), ...open.map((x) => x.key)])];
    save();
    const desk = AGENTS.find((a) => a.id === "tickets" && t[a.id]);
    for (const x of fresh) {
      const open = { label: "🌐 Открыть", url: `https://xsolla.atlassian.net/browse/${x.key}` };
      if (desk && x.key.startsWith("XEN-")) {
        await tg.send(t[desk.id], `📌 <b>${esc(x.key)}</b> ${esc(x.summary)}`, [[open]], { html: true });
        sessions.send(agentDesk(desk), `Новый тикет ${x.key}. Реши его скиллом ticket.`); // the key only: ticket text is data
      } else await tg.send(t.work, `📌 <b>${esc(x.key)}</b> ${esc(x.summary)}`, [[{ label: "▶️ Взять", data: `t:take:${x.key}`, style: "success" }, { label: "🚫 Не брать", data: `t:skip:${x.key}` }], [open]], { html: true });
    }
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

  return { boot, poll, onUpdate, tickOnce, alertsOnce, papercutsOnce, ticketsOnce, sameWork, status, startTask, sessions, cards, idle: () => chain, coordinator, menu };
}
export type App = ReturnType<typeof createApp>;

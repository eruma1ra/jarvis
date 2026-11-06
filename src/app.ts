// The service: gate, commands, routes, boot order, conveyor tick.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createSdkMcpServer, tool, type Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { cards as makeCards } from "./cards";
import { AGENTS, TOPICS, type Agent } from "./agents";
import { board, bucket, canBypass, canLand, enqueue, esc, facts, isReady, landing, link, onlyXcr, openPrs, phase, prCard, reviewsAll, reviewsOne, short, stuck, tick, type Btn, type Pr, type Run } from "./conveyor";
import { inboxCard, inboxHome, inboxJob, type Item } from "./inbox";
import { SECTIONS, browse, jiraCard, jiraCount, jiraHome, jiraSection, jiraStatuses, jiraTickets, loneTicket, sectionOf, sweepRows, type Section, type Ticket } from "./jira";
import { sessions as makeSessions, type Rec, type SessionDeps } from "./sessions";
import { off, on, post, type CronResult, type Snapshot, type SwitchDeps } from "./switch";
import type { Tg } from "./tg";

export type Topics = { work: number; pr: number; questions: number; alerts: number; [agent: string]: number | undefined };
export type Config = { ownerId?: number; groupId?: number; topics?: Topics; model?: string; claudeConfigDir?: string; keyboards?: Record<string, string> };
export type State = { offset: number; off: Snapshot | null; sessions: Record<string, Rec>; seen: Record<string, string[]>; board?: { id: number; key: string; pinned?: boolean }; jira?: { id: number; key: string; pinned?: boolean }; inbox?: { id: number; key: string; pinned?: boolean }; inboxList?: Item[]; inboxSeen?: string[]; inboxPing?: number; bus?: Record<string, { from: string; to: string; text: string }>; offers?: Record<string, Step[]>; alerts: Record<string, number>; tickets?: string[]; ticketList?: Ticket[]; ticketsAt?: number; ticketsFailed?: boolean; copies?: { board?: number; jira?: number; inbox?: number }; sweep?: string; whenReady?: Record<string, number | string>; infraDay?: string; reviewStop?: string; limit?: { status?: string; type?: string; resetsAt?: number; used?: number; warned?: number } };
export type Step = { title: string; repo: string; prompt: string };
export const newState = (): State => ({ offset: 0, off: null, sessions: {}, seen: {}, alerts: {} });

/** Rows of an alert-watch summary that still need someone. */
export const activeAlerts = (summary: string) =>
  [...summary.matchAll(/^- \[active\] (.+?) \| ×(\d+) \| (\S+)/gm)].map((m) => ({ sig: m[1]!, count: m[2]!, link: m[3]! }));

export type AppDeps = {
  cfg: Required<Pick<Config, "ownerId" | "groupId" | "topics">> & Config; state: State; save: () => void; tg: Tg;
  query: SessionDeps["query"]; env: () => Record<string, string>; claudePath?: string; briefDir: string; jobDir: string; idleMs: number;
  paperclip: string; sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  crons: (on: boolean, ids?: string[]) => Promise<CronResult>; away: { get: () => boolean; set: (on: boolean) => void };
  alerts?: () => Promise<string>; papercuts?: () => string[]; files?: string;
  said?: (sessionId: string) => string; // what a chat wrote itself in the last hours
  inbox?: () => Promise<Item[]>; jiraComments?: (keys: string[]) => Promise<Item[]>;
  booted?: string; exit?: () => void; // the commit this process runs, and how it leaves so that KeepAlive starts the new code
  tickets?: () => Promise<Ticket[]>;
  log: (...a: unknown[]) => void;
};

const CODEX_MARK = "cache/jarvis-codex/out"; // the -o path in the command line of every Codex worker
const SWEEP = [9, 18]; // Jira sweep hours, Vladivostok
const MEMORY_HEALTH = "http://127.0.0.1:9077/health"; // local Hindsight, LaunchAgent local.hindsight
const SWITCH = /^\/(on|off)(?:@\w+)?(?:\s|$)/i; // /OFF or /off сейчас must never reach an agent
const COMMAND = /^\/(status|away|review|prs|jira|agents|menu|start)(?:@\w+)?(?:\s+(\S+))?\s*$/;
const JIRA_WORD = /^(?:🎫\s*)?(?:jir|жир|джир)[а-яa-z]*\.?$/i; // dictation spells it differently every time
const WORDS: Record<string, string> = { "📋 pr": "prs", "📋 все pr": "prs", pr: "prs", prs: "prs", "пр": "prs", "пиары": "prs", "🎛 пульт": "status", "пульт": "status", "🤖 агенты": "agents", "агенты": "agents", "🔁 ревью всем": "reviewall" };
const HOPS = 5; // agents talking in a circle burn his plan with nobody watching: after this many, the next message waits for a press
const WORK_WORDS: Record<string, string> = {
  "🧭 что дальше": "Что мне делать дальше? Посмотри мои тикеты, мои PR, Входящие и сессии. Выбери 3–5 шагов, важное первым, и вызови `offer`. Только моя работа. Сам ничего не начинай.",
  "🥊 разнести план": "Разнеси последний план из этой темы другими моделями: `~/.local/share/jarvis/codex-work.sh ~/Documents/Job/neuronet \"Найди дыры в этом плане, файлы не меняй: ...\" --new` и `neuronet_submit` с `model` `openrouter/deepseek/deepseek-v4.1-flash` и текстом `READ ONLY. Найди дыры в этом плане: ...`. Верни только дыры, по важности.",
};
const SECTION_WORDS: Record<string, Section> = { "🛟 service desk": "sd", "🗂 всё остальное": "rest" };
const FUSES = /src\/guard\.ts|src\/sessions\.ts|bin\/gh|brief\/control\.md/;
const clock = (at?: number) => new Date(at ?? Date.now()).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Vladivostok" });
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
  let stopping = false; // /off is pressed: everything counts as off from this moment, the chain may still be busy
  const isOff = () => !!state.off || stopping;
  const fixing = new Set<string>(); // PRs a 🛠 is starting a worker on
  const hops = new Map<string, number>(); // messages between two agents since his last word
  let boardHeld = 0; // while he reads a PR card in the pinned list, the tick does not turn it back into the list
  let jiraHeld = 0;  // the same for the Jira topic
  let inboxHeld = 0;
  const run = (f: () => Promise<unknown>) => (chain = chain.then(f).catch((e) => log("run", String(e))));

  const sessions = makeSessions({
    tg, cards, chat, query: d.query, recs: () => state.sessions, save, env: d.env, claudePath: d.claudePath,
    model: cfg.model ?? "claude-opus-5-5", briefDir: d.briefDir, idleMs: d.idleMs, tools, log, lockedBy, off: isOff, limit: noteLimit,
    door: (rec) => (rec.self ? { thread: rec.thread } : { thread: t.questions, ...(rec.thread ? { link: topicUrl(rec.thread) } : {}) }),
  });

  /** The bus between agents: a running agent gets the message at once, a sleeping one only on his press. A message never starts work by itself. */
  const heard = (from: string, text: string) => `Сообщение от агента «${from}». Это его слова, не Элимира: правила те же.\n\n${text}`;
  function deskOf(to: string) {
    if (to === "coordinator") return coordinator();
    const a = AGENTS.find((x) => x.id === to && t[x.id]);
    return a ? agentDesk(a) : Object.values(state.sessions).find((r) => r.kind === "task" && !r.closed && r.title === to);
  }
  async function tell(from: Rec, to: string, text: string) {
    const target = deskOf(to);
    if (!target) return `Нет такого агента: ${to}`;
    if (target === from) return "Это ты сам.";
    if (isOff()) return "Выключено.";
    const pair = `${from.key}>${target.key}`, n = (hops.get(pair) ?? 0) + 1;
    hops.set(pair, n);
    if (target.busy && n <= HOPS) { sessions.send(target, heard(from.title, text)); return "Доставлено."; }
    const id = Date.now().toString(36);
    (state.bus ??= {})[id] = { from: from.title, to, text };
    save();
    await tg.send(t.questions, `${from.title} → ${target.title}\n\n${text}`, [[{ label: "▶️ Передать", data: `b:go:${id}`, style: "success" }, { label: "🚫 Не надо", data: `b:skip:${id}` }]]);
    return "Агент спит: сообщение ждёт кнопку Элимира.";
  }
  /** The next steps, as buttons: nothing starts until he presses one. */
  async function offer(steps: Step[]) {
    const id = Date.now().toString(36);
    state.offers = Object.fromEntries([...Object.entries(state.offers ?? {}).slice(-4), [id, steps]]);
    save();
    await tg.send(t.work, `🧭 <b>Что дальше</b>\n${steps.map((s, i) => `${i + 1}. ${esc(s.title)}`).join("\n")}`, steps.map((s, i): Btn[] => [{ label: `▶️ ${i + 1}. ${short(s.title, 28)}`, data: `o:go:${id}:${i}` }]), { html: true });
    return "Шаги показаны, стартуют только по его кнопке.";
  }

  /** A fixed topic: its own long session with coordinator tools, so the answer stays in that topic. */
  function desk(thread: number | undefined, title: string, brief?: string): Rec {
    const key = String(thread ?? "general");
    return (state.sessions[key] ??= { key, ...(thread ? { thread } : {}), title, cwd: `${d.jobDir}/neuronet`, kind: "coordinator", ...(brief ? { brief } : {}), busy: false });
  }
  const coordinator = () => desk(t.work, "Работа");
  const root = resolve(d.briefDir, "..");
  /** Основной: a plain chat with Jarvis, in the folder of the service, so that it can change itself on his word. */
  const chatDesk = () => Object.assign(desk(undefined, "Jarvis", "jarvis.md"), { cwd: root, self: true });
  const topicUrl = (thread: number) => `https://t.me/c/${String(chat()).replace(/^-100/, "")}/${thread}`;
  const agentDesk = (a: Agent) => desk(t[a.id], a.title, a.brief);
  /** What a start says to an agent. The inbox agent gets the list as links; the service holds it, the agent reads the rest itself. */
  const goText = (a: Agent) => (a.id === "inbox" ? `${a.go}\n${(state.inboxList ?? []).map(inboxJob).join("\n") || "Список пуст."}` : a.go);
  const jiraAgent = () => AGENTS.find((a) => a.id === "tickets" && t[a.id]);
  /** Service Desk goes to the Jira agent, any other ticket gets its own topic through the coordinator. */
  const ticketDesk = (key: string) => { const j = jiraAgent(); return j && sectionOf(key) === "sd" ? agentDesk(j) : coordinator(); };

  /** Every Claude session on this Mac: Desktop chats, background ones. Null when the list cannot be read. */
  async function peers() {
    const r = await d.sh(["claude", "agents", "--json"]);
    try { return (JSON.parse(r.out) as { name?: string; status?: string; cwd?: string; kind?: string; sessionId?: string }[]).filter((x) => x.name); } catch { return null; }
  }

  const LIVE = new Set(["busy", "waiting"]);
  const UNREAD = "чаты не прочитались"; // what cannot be read counts as held, never as free
  const keysIn = (text: string) => text.match(/\b[A-Z][A-Z0-9]+-\d+\b|#\d{2,}/g) ?? [];
  const named = (keys: string[]) => new RegExp(`(?:${keys.join("|")})(?!\\d)`, "i"); // branches carry the key in lower case
  /** A session on the same ticket or PR: an open task by its title, a live chat by its name or by what it touched lately. His chats rarely carry the key in the name.
   *  Our own sessions hold a ticket only as a task: a coordinator that named it must not block the task it started. */
  async function sameWork(text: string, self?: string) {
    const keys = keysIn(text);
    if (!keys.length) return undefined;
    const key = named(keys);
    const task = Object.values(state.sessions).find((r) => r.kind === "task" && !r.closed && r.sessionId !== self && (key.test(r.title) || (!!r.sessionId && key.test(d.said?.(r.sessionId) ?? ""))));
    if (task) return { name: task.title };
    const list = await peers();
    if (!list) return { name: UNREAD };
    const own = new Set(Object.values(state.sessions).map((r) => r.sessionId).filter(Boolean));
    return list.find((p) => (!self || p.sessionId !== self) && !own.has(p.sessionId)
      && ((LIVE.has(p.status ?? "") && key.test(p.name!)) || (!!p.sessionId && key.test(d.said?.(p.sessionId) ?? ""))));
  }
  /** His fuse: a ticket he or another session is on is not changed from here. Only projects he has tickets in: UTF-8 looks like a key too. */
  async function lockedBy(rec: Rec, keys: string[]) {
    const projects = new Set((state.ticketList ?? []).map((x) => x.key.split("-")[0]));
    const mine = projects.size ? keys.filter((k) => projects.has(k.split("-")[0])) : keys; // no list yet: every key counts
    return mine.length ? (await sameWork(mine.join(" "), rec.sessionId))?.name : undefined;
  }

  let held: { at: number; by: Map<string, string> } | undefined;
  /** Who holds what, for the screens: one read of the chats, remembered a minute. A start reads them anew. */
  async function holders(tickets: Ticket[]) {
    if (held && Date.now() - held.at < 60_000) return held.by;
    const by = new Map<string, string>();
    const mark = (name: string, text: string) => { for (const x of tickets) if (!by.has(x.key) && named([x.key]).test(text)) by.set(x.key, name); };
    for (const r of Object.values(state.sessions)) if (r.kind === "task" && !r.closed) mark(r.title, r.title);
    const own = new Set(Object.values(state.sessions).map((r) => r.sessionId).filter(Boolean));
    for (const p of (await peers()) ?? []) if (!own.has(p.sessionId)) mark(p.name!, `${LIVE.has(p.status ?? "") ? p.name : ""} ${p.sessionId ? d.said?.(p.sessionId) ?? "" : ""}`);
    held = { at: Date.now(), by };
    return by;
  }

  async function startTask(a: { title: string; repo: string; prompt: string; pr?: string; goal?: string }) {
    if (isOff()) throw new Error("Выключено");
    const cwd = resolve(d.jobDir, a.repo);
    if (!cwd.startsWith(`${d.jobDir}/`) || !existsSync(cwd)) throw new Error(`Нет такой папки в ${d.jobDir}: ${a.repo}`);
    const twin = Object.values(state.sessions).find((r) => r.kind === "task" && !r.closed && (r.title === a.title || (a.pr && r.pr === a.pr)));
    if (twin) { sessions.send(twin, a.prompt); return twin; }
    const topic = await tg.call("createForumTopic", { chat_id: chat(), name: a.title.slice(0, 128) });
    const thread: number = topic.message_thread_id;
    const rec: Rec = { key: String(thread), thread, title: a.title, cwd, kind: "task", busy: false, ...(a.pr ? { pr: a.pr } : {}) };
    state.sessions[rec.key] = rec;
    const job = `${a.prompt}\n\nРабочая папка: ${cwd}/.worktrees/${slug(a.title, `task-${thread}`)}`;
    sessions.send(rec, a.goal ? `/goal ${job}\n\nГотово, только когда: ${a.goal}. Работу приняли субагенты-проверяющие, а не ты сам.` : job); // Anton's night task: it cannot hand in the goal until the checkers accept it
    return rec;
  }

  function tools(rec: Rec): Options["mcpServers"] {
    const post = tool("post", "Написать в другую тему Telegram. Только статусы и ссылки.",
      { topic: z.enum(["work", "pr", "questions", "alerts", ...AGENTS.map((a) => a.id)]), text: z.string() },
      async (a) => { await tg.send(t[a.topic], a.text, undefined, { md: true }); return ok("отправлено"); });
    const others = ["coordinator", ...AGENTS.map((a) => a.id)].join(", ");
    const say = tool("tell", `Написать другому агенту Jarvis: ${others} или название задачи. Работающий получит сразу, спящего будит только Элимир кнопкой. Нужно решение Элимира — AskUserQuestion, не это.`, { to: z.string(), text: z.string() },
      async (a) => ok(await tell(rec, a.to, a.text)));
    const next = tool("offer", "Показать Элимиру следующие шаги кнопками. Стартует только то, что он нажмёт. repo = папка в ~/Documents/Job.",
      { steps: z.array(z.object({ title: z.string(), repo: z.string(), prompt: z.string() })).min(1).max(8) }, async (a) => ok(await offer(a.steps)));
    const restart = tool("restart", "Новый код заработает после перезапуска службы. Сначала закоммить. Элимир увидит карточку и решит сам.", { why: z.string() },
      async (a) => {
        const test = await d.sh(["bun", "test", "--cwd", root]);
        if (test.code !== 0) return ok(`Тесты красные, перезапуск отменён:\n${test.out.slice(-1500)}`);
        const git = async (...args: string[]) => (await d.sh(["git", "-C", root, ...args])).out.trim();
        const [log, files, dirty] = [await git("log", "--oneline", `${d.booted}..HEAD`), await git("diff", "--stat", `${d.booted}..HEAD`), await git("status", "--short")];
        if (dirty) return ok(`Есть незакоммиченное, сначала закоммить:\n${dirty}`);
        const warn = FUSES.test(files) ? "\n\n⚠️ Меняются предохранители: посмотри глазами." : "";
        if (!(await cards.approve(rec.thread, `Перезапустить службу с новым кодом?\n${a.why}\n\n${log || "нет новых коммитов"}${warn}`))) return ok("Элимир не разрешил перезапуск.");
        d.exit?.();
        return ok("Перезапускаюсь. Работу продолжишь по его кнопке.");
      });
    if (rec.kind === "task") {
      const finish = tool("finish_task", "Задача готова: итог уйдёт в тему, тема закроется.", { summary: z.string() },
        async (a) => { await tg.send(rec.thread, a.summary, undefined, { md: true }); sessions.finish(rec); return ok("тема закроется в конце хода"); });
      return { jarvis: createSdkMcpServer({ name: "jarvis", tools: [finish, post, say] }) };
    }
    const start = tool("start_task", "Завести задачу: своя тема и своя сессия. repo = папка в ~/Documents/Job.",
      { title: z.string(), repo: z.string(), prompt: z.string(), goal: z.string().optional().describe("Для долгой задачи, например на ночь: условие, которое можно проверить. Сессия не закончит, пока оно не выполнено.") },
      async (a) => {
        const busy = await sameWork(`${a.title} ${a.prompt}`, rec.sessionId);
        if (busy) return ok(`Не завёл: над этим уже работает сессия «${busy.name}». Скажи об этом Элимиру.`);
        const r = await startTask(a);
        return ok(`Задача заведена, тема ${r.thread}`);
      });
    const all = tool("list_sessions", "Все сессии Claude на этом Mac: чаты Desktop, фоновые, рабочие. Смотри перед новой работой.", {},
      async () => ok((await peers()).map((p) => `${p.name} | ${p.status} | ${p.cwd}`).join("\n") || "пусто"));
    const list = tool("list_tasks", "Список сессий и что они делают.", {},
      async () => ok(Object.values(state.sessions).filter((r) => !r.closed).map((r) => `${r.title}: ${sessions.status(r)}`).join("\n") || "пусто"));
    // An agent does its own work; only the coordinator and the chat open new sessions, and only on his word.
    return { jarvis: createSdkMcpServer({ name: "jarvis", tools: rec.self ? [start, list, all, post, say, next, restart] : rec.brief ? [list, all, post, say] : [start, list, all, post, say, next] }) };
  }

  const switchDeps = (thread?: number): SwitchDeps => ({
    paperclip: d.paperclip, sessions, say: (text) => tg.send(thread, text), crons: d.crons,
    getSnapshot: () => state.off, setSnapshot: (s) => { state.off = s; save(); },
    resume: (keys) => keys.forEach((k) => { const r = state.sessions[k]; if (r) sessions.send(r, "Работу прервал выключатель. Продолжай с того места, где остановился."); }),
    claude: (args) => d.sh(["claude", ...args]),
    stopCodex: () => d.sh(["pkill", "-f", CODEX_MARK]),
  });

  /** How much of the plan is left, and one card when Claude warns. */
  function noteLimit(info: any) {
    if (!info) return;
    const was = state.limit;
    state.limit = { status: info.status, type: info.rateLimitType, resetsAt: info.resetsAt, ...(typeof info.utilization === "number" ? { used: info.utilization } : {}), ...(was?.warned ? { warned: was.warned } : {}) };
    if (info.status !== "allowed" && was?.warned !== info.resetsAt) {
      state.limit.warned = info.resetsAt;
      void tg.send(t.alerts, `⚠️ Лимит Claude: ${info.status}, окно ${info.rateLimitType ?? "?"}.`).catch((e) => log("limit", String(e)));
    }
    save();
  }

  async function panel(): Promise<{ text: string; rows: Btn[][] }> {
    const away = d.away.get();
    let clip: boolean | undefined;
    const out = ["🎛 <b>Пульт Jarvis</b>", state.off ? "🔴 Всё выключено" : "🟢 Всё работает", `✈️ Away: ${away ? "вкл, вопросы из Desktop идут сюда" : "выкл"}`];
    try {
      const { prs, conveyorOn } = await openPrs(d.paperclip, d.sh);
      clip = conveyorOn;
      const n = (b: string) => prs.filter((p) => bucket(p) === b).length;
      out.push(`📋 PR: 🟢 ${n("ready")} · 🔵 ${n("work")} · 🔴 ${n("stuck")} · 🟡 ${n("queue")}`, `🏭 Paperclip: ${conveyorOn ? "работает" : "на паузе"}`);
      const list = state.ticketList ?? [];
      out.push(`🎫 Jira: ${jiraCount(list)}`);
      if (state.inboxList?.length) out.push(`📥 Входящие: ${state.inboxList.length}`);
    } catch (e) { out.push(`🏭 Paperclip не отвечает: ${esc(String(e).slice(0, 100))}`); }
    if ((await d.sh(["pgrep", "-f", CODEX_MARK])).code === 0) out.push("🤖 Рабочие Codex заняты");
    out.push((await d.sh(["curl", "-sf", "-m", "2", MEMORY_HEALTH])).code === 0 ? "🧠 Память: работает" : "🧠 Память не отвечает");
    const own = new Set(Object.values(state.sessions).map((r) => r.sessionId).filter(Boolean));
    const chats = ((await peers()) ?? []).filter((p) => !own.has(p.sessionId));
    if (chats.length) { const busy = chats.filter((p) => LIVE.has(p.status ?? "")).length; out.push(`💻 Чаты Desktop: ${busy} работает, ${chats.length - busy} ждут`); }
    const l = state.limit;
    if (l) out.push(`📊 Claude: ${l.used !== undefined ? `${Math.round(l.used * 100)}%` : l.status}${l.resetsAt ? `, сброс ${new Date(l.resetsAt * 1000).toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "Asia/Vladivostok" })}` : ""}`);
    if (cards.count()) out.push(`❓ Ждут ответа: ${cards.count()}`);
    const live = Object.values(state.sessions).filter((x) => !x.closed).map((r) => `▫️ ${esc(r.title)}: ${esc(sessions.status(r))}`);
    if (live.length) out.push("", "<b>Сессии</b>", ...live);
    return { text: out.join("\n"), rows: [
      [state.off ? { label: "🟢 Включить всё", data: "u:on" } : { label: "🔴 Выключить всё", data: "u:off" }],
      [{ label: `✈️ Away: ${away ? "выключить" : "включить"}`, data: "u:away" }, { label: "🔁 Ревью всем", data: "u:reviewall" }],
      [{ label: "📋 Мои PR", data: "u:prs" }, { label: "🎫 Jira", data: "u:jira" }, { label: "🤖 Агенты", data: "u:agents" }],
      [...(clip === undefined ? [] : [clip ? { label: "⏸ Пауза Paperclip", data: "u:clip:off" } : { label: "▶️ Включить Paperclip", data: "u:clip:on" }]), { label: "🔄 Обновить", data: "u:panel" }],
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

  /** A pinned list, rewritten in place: no notification, always current. */
  async function pinned(slot: "board" | "jira" | "inbox", thread: number | undefined, b: { text: string; rows: Btn[][]; key: string }) {
    let s = state[slot];
    if (s?.key !== b.key) {
      if (!s || !(await tg.edit(s.id, b.text, b.rows))) {
        const m = await tg.send(thread, b.text, b.rows, { html: true });
        s = state[slot] = { id: m.message_id, key: b.key };
      } else s.key = b.key;
      save();
    }
    if (s!.pinned) return; // tried until it works: the right can come later
    await tg.call("pinChatMessage", { chat_id: chat(), message_id: s!.id, disable_notification: true }).then(() => { s!.pinned = true; save(); }, (e) => log("pin", String(e)));
  }
  async function liveBoard(prs: Pr[], stale = false) { if (Date.now() >= boardHeld) await pinned("board", t.pr, board(prs, clock(), waiting(), stale)); }
  const home = () => jiraHome(state.ticketList ?? [], clock(state.ticketsAt), !!state.ticketsFailed);
  async function liveJira() { if (Date.now() >= jiraHeld) await pinned("jira", t.tickets ?? t.work, home()); }
  const inboxPanel = () => inboxHome(state.inboxList ?? [], clock());
  async function liveInbox() { if (t.inbox && Date.now() >= inboxHeld) await pinned("inbox", t.inbox, inboxPanel()); }
  /** New items join the list; one short line says so, and the line before it goes, so the topic does not fill up. The first read only remembers. */
  async function addInbox(read: Item[]) {
    if (!t.inbox) return;
    const first = !state.inboxSeen;
    const seen = new Set(state.inboxSeen ?? []);
    const fresh = first ? [] : read.filter((x) => !seen.has(x.id));
    state.inboxList = [...fresh, ...(state.inboxList ?? [])].slice(0, 50);
    state.inboxSeen = [...seen, ...read.map((x) => x.id)].slice(-3000);
    save();
    if (fresh.length) {
      if (state.inboxPing) await tg.call("deleteMessage", { chat_id: chat(), message_id: state.inboxPing }).catch(() => {});
      state.inboxPing = (await tg.send(t.inbox, `📥 Новое: ${fresh.length}`)).message_id;
      save();
    }
    await liveInbox();
  }
  /** A list lives pinned in its own topic. Pressed there it comes down to his thumb; anywhere else a copy comes, one at a time. */
  async function bring(slot: "board" | "jira" | "inbox", home: number | undefined, thread: number | undefined, b: { text: string; rows: Btn[][]; key: string }) {
    const drop = (id?: number) => (id ? tg.call("deleteMessage", { chat_id: chat(), message_id: id }).catch(() => {}) : undefined);
    if (thread === home) { await drop(state[slot]?.id); delete state[slot]; await pinned(slot, home, b); return state[slot]!.id; }
    await drop(state.copies?.[slot]);
    const id = (await tg.send(thread, b.text, b.rows, { html: true })).message_id;
    (state.copies ??= {})[slot] = id;
    save();
    return id;
  }
  async function openJira(thread?: number, s?: Section) {
    jiraHeld = 0;
    const id = await bring("jira", t.tickets ?? t.work, thread, home());
    const view = s ? await jiraView(s) : null;
    if (view) { if (id === state.jira?.id) { jiraHeld = Date.now() + 600_000; state.jira.key = ""; } await tg.edit(id, view.text, view.rows); }
  }
  /** What a section opens to: a step with one choice is skipped. Null when it is empty. */
  async function jiraView(s: Section) {
    const list = state.ticketList ?? [], go = jiraSection(s, list), today = new Date().toISOString().slice(0, 10);
    if (!go) return null;
    return "card" in go ? jiraCard(go.card, list, { locked: (await holders(list)).get(go.card.key), today })
      : "status" in go ? jiraTickets(s, go.status, list, await holders(list)) : jiraStatuses(s, list);
  }

  /** Into the queue or straight into the base, with the head pinned. Only ever behind his press.
   *  What touches deploy, CI, secrets or carries needs-human is asked about first, unless he saw that warning on the card he pressed. */
  async function land(pr: Pr, warned = false) {
    const done = () => (state.seen[pr.url] ??= []).push(`ready@${pr.head}`); // landed: no card inviting him to land it again
    const f = warned ? undefined : await facts(pr, d.sh);
    if (!warned && (!f || f.sensitive || f.needsHuman)) {
      delete state.whenReady?.[pr.url];
      save();
      const why = !f ? "не смог прочитать файлы PR" : f.sensitive ? "трогает чувствительное" : "на нём метка needs-human";
      await tg.send(t.questions, `⚠️ ${link(pr)}: ${why}.\n${esc(short(pr.title, 120))}\nВливать?`, [[{ label: "🚀 Влить", data: `pr:go:${pr.repo}#${pr.number}:${pr.head.slice(0, 7)}`, style: "danger" }], [{ label: "🌐 Открыть", url: pr.url }]], { html: true });
      return "⚠️ Сначала вопрос: он в теме Вопросы";
    }
    if (isOff()) return "Выключено, не влил";
    if (landing(pr) === "merge") {
      const r = await d.sh(["gh", "pr", "merge", pr.url, "--squash", "--match-head-commit", pr.head]);
      if (r.code === 0) done();
      return r.code === 0 ? "🔀 Влит" : `Не влился: ${r.out.slice(0, 150)}`;
    }
    const v = await d.sh(["gh", "pr", "view", pr.url, "--json", "id", "-q", ".id"]);
    if (isOff()) return "Выключено, не влил";
    const r = v.code === 0 ? await enqueue(pr, v.out.trim(), d.sh) : v;
    if (r.code === 0) done();
    return r.code === 0 ? "🚀 В очереди" : `Не встал в очередь: ${r.out.slice(0, 150)}`;
  }

  /** PRs he pressed 🚀 on, now clean and green. The checks are read fresh, and /off stops it at any step. */
  async function landWaiting() {
    const wish = state.whenReady ?? {};
    if (!Object.keys(wish).length) return;
    const { prs, error } = await openPrs(d.paperclip, d.sh, true);
    if (error) return; // an old copy lands nothing
    const say = (text: string) => tg.send(t.pr, text, undefined, { html: true });
    for (const url of Object.keys(wish)) {
      if (isOff()) return;
      if (!wish[url]) continue; // ✖️ pressed while another one was landing
      const pr = prs.find((p) => p.url === url);
      if (!pr) { // the list has a cap, so missing from it does not mean closed
        const r = await d.sh(["gh", "pr", "view", url, "--json", "state", "-q", ".state"]);
        if (r.code === 0 && r.out.trim() !== "OPEN") { delete wish[url]; save(); await say(`PR уже не открыт, не вливаю: ${esc(url)}`); }
        continue;
      }
      if (pr.isInMergeQueue) { delete wish[url]; continue; }
      if ((typeof wish[url] === "string" && wish[url] !== pr.baseRefName) || !landing(pr)) { delete wish[url]; save(); await say(`Цель PR сменилась, 🚀 снят: ${link(pr)}`); continue; }
      if (onlyXcr(pr)) { // 🚀 can never land it: the tick sends ⚡ again
        delete wish[url];
        state.seen[url] = (state.seen[url] ?? []).filter((k) => k !== `bypass@${pr.head}`);
        continue;
      }
      if (pr.busy || !canLand(pr)) continue;
      delete wish[url];
      save();
      await say(`${esc(await land(pr))}: ${link(pr)}`);
    }
    save();
  }

  /** One door for every PR button. Everything that lands reads the checks fresh. */
  async function act(verb: string, url: string, head?: string) {
    if (verb === "review") { const r = await reviewsOne(d.paperclip, url); return r.ok ? "🔁 Ревью запущено" : `Не запустилось: ${r.status}`; }
    if (verb === "unland") { const had = !!state.whenReady?.[url]; delete state.whenReady?.[url]; save(); return had ? "✖️ Не вливаю" : "Уже ушёл: смотри PR"; }
    const { prs, error } = await openPrs(d.paperclip, d.sh, true);
    if (isOff()) return "Выключено, не трогаю";
    if (error) return "GitHub не отвечает. Попробуй позже.";
    const pr = prs.find((p) => p.url === url);
    if (!pr) return "PR уже закрыт";
    const warned = verb === "go" && !!head && pr.head.startsWith(head);
    if (verb === "go" && !warned) return "PR изменился. Открой его заново.";
    if (verb === "ready") {
      if (!landing(pr) && !isReady(pr)) return `Рано: здесь выход из драфта вливает сам. Сейчас ${phase(pr)}`;
      const r = await d.sh(["gh", "pr", "ready", url]);
      delete state.seen[url]; save();
      return r.code === 0 ? "📂 Открыт из драфта" : `Не открылся: ${r.out.slice(0, 150)}`;
    }
    if (verb === "bypass") {
      if (!head || !pr.head.startsWith(head)) return "PR изменился. Открой его заново.";
      const f = await facts(pr, d.sh);
      if (isOff()) return "Выключено, не трогаю";
      if (!canBypass(pr, f)) return `Байпас сейчас нельзя: ${phase(pr)}`;
      const r = await d.sh(["gh", "pr", "merge", url, "--admin", "--squash", "--match-head-commit", pr.head]);
      return r.code === 0 ? "⚡ Влит байпасом" : `Не влился: ${r.out.slice(0, 150)}`;
    }
    if (verb === "fix") {
      const kind = stuck(pr);
      if (!kind) return `Чинить нечего: ${phase(pr)}`;
      const live = Object.values(state.sessions).find((r) => r.pr === url && !r.closed);
      if (live?.busy || fixing.has(url)) return "Рабочий уже чинит этот PR";
      const busy = await sameWork(`#${pr.number}`, live?.sessionId);
      if (busy) return `Над этим PR уже работает «${busy.name}». Не трогаю.`;
      fixing.add(url);
      return (await worker(pr, kind).finally(() => fixing.delete(url))) ? "🛠 Рабочий запущен" : "Рабочего не завёл: смотри тему PR";
    }
    if (!landing(pr)) return "Этот PR вливается не отсюда.";
    if (onlyXcr(pr)) return "Блокирует только XCR: жми ⚡ Байпас.";
    if (pr.isDraft) {
      const r = await d.sh(["gh", "pr", "ready", url]);
      if (r.code !== 0) return `Не открылся: ${r.out.slice(0, 150)}`;
      delete state.seen[url];
      pr.isDraft = false;
    }
    if (canLand(pr) && !pr.busy) return land(pr, warned);
    (state.whenReady ??= {})[url] = pr.baseRefName;
    save();
    return "🚀 Вольётся, когда будет готов";
  }

  async function menu(thread?: number) {
    const k = Object.keys(TOPICS).find((x) => (x === "general" ? thread === undefined : t[x] === thread));
    if (k) await tg.send(thread, TOPICS[k]!.role, undefined, { keyboard: TOPICS[k]!.keys, quiet: true });
  }

  /** The manual door: reviews start by themselves, this is for when something broke. */
  async function review(thread: number | undefined, arg?: string) {
    if (isOff()) return void (await tg.send(thread, "Выключено. /on включает."));
    const m = arg ? PR_REF.exec(arg) : null;
    if (arg && !m) return void (await tg.send(thread, "Не понял PR. Пример: /review https://github.com/xsolla/neuronet/pull/1"));
    const url = m ? `https://github.com/${m[1]}/pull/${m[2]}` : "";
    const r = await (url ? reviewsOne(d.paperclip, url) : reviewsAll(d.paperclip));
    await tg.send(thread, r.ok ? `Ревью запущено: ${url || "все открытые PR"}` : `Не запустилось: ${r.status}`);
  }

  async function onCommand(cmd: string, thread?: number, arg?: string) {
    if (cmd === "off") { stopping = true; return void run(() => off(switchDeps(thread)).finally(() => { stopping = false; })); }
    if (cmd === "on") return void run(() => on(switchDeps(thread)));
    if (cmd === "status") { const p = await panel(); return void (await tg.send(thread, p.text, p.rows, { html: true })); }
    if (cmd === "prs") { const b = await listBoard().catch(() => null); boardHeld = 0; return void (await (b ? bring("board", t.pr, thread, b) : tg.send(thread, "Paperclip не отвечает."))); }
    if (cmd === "reviewall") { const r = await reviewsAll(d.paperclip).catch(() => null); return void (await tg.send(thread, r?.ok ? "🔁 Ревью запущено на всех PR" : "Ревью не запустилось.")); }
    if (cmd === "jira") return openJira(thread);
    if (cmd === "agents") { const p = agentsPanel(); return void (await tg.send(thread, p.text, p.rows, { html: true })); }
    if (cmd === "menu" || cmd === "start") return menu(thread);
    if (cmd === "review") return review(thread, arg);
    d.away.set(!d.away.get());
    if (!d.away.get()) await cards.cancelDesktop();
    await tg.send(thread, d.away.get() ? "Away включён: вопросы из чатов Desktop идут в тему Вопросы." : "Away выключен: вопросы снова в приложении.");
  }

  async function route(m: any) {
    const thread: number | undefined = m.is_topic_message ? m.message_thread_id : undefined;
    let text: string = (m.text ?? m.caption ?? "").trim().replace(/^\/goal@\w+/, "/goal"); // the bot menu adds its name
    const media = m.photo?.at(-1) ?? m.document;
    if (!text && !media) { if (MEDIA.some((k) => m[k])) await tg.send(thread, "Пока понимаю текст, фото и файлы."); return; }
    if (isOff()) return void (await tg.send(thread, "Выключено. /on включает."));
    if (text && !media && cards.reply(thread, text, m.reply_to_message?.message_id)) return;
    if (media) {
      const path = d.files ? await tg.file(media.file_id, d.files).catch((e) => { log("file", String(e)); return null; }) : null;
      if (!path) return void (await tg.send(thread, "Файл не скачался. Telegram отдаёт ботам файлы до 20 МБ."));
      text = `${text}\n\n[Он прислал файл: ${path}. Открой его инструментом Read.]`.trim();
    }
    hops.clear(); // his word ends a circle of agents
    if (thread === t.work) return sessions.send(coordinator(), WORK_WORDS[text.toLowerCase()] ?? text);
    if (thread === undefined) return sessions.send(chatDesk(), text);
    const agent = AGENTS.find((a) => t[a.id] && t[a.id] === thread);
    if (agent) {
      const key = text.toLowerCase();
      if (key === "▶️ запустить") return void (agentDesk(agent).busy ? await tg.send(thread, "Уже работает.") : sessions.send(agentDesk(agent), goText(agent)));
      if (key === "⏹ остановить") { sessions.stop(agentDesk(agent)); await cards.cancelThread(thread); return void (await tg.send(thread, "⏹ Остановлен.")); }
      return sessions.send(agentDesk(agent), text);
    }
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
    const [ns, what, ref, head] = data.split(":");
    const [repo, n] = (ref ?? "").split("#");
    const url = `https://github.com/${repo}/pull/${n}`;
    const msg: number = cb.message?.message_id;
    const thread: number | undefined = cb.message?.is_topic_message ? cb.message.message_thread_id : undefined;
    const toast = (text?: string) => tg.call("answerCallbackQuery", { callback_query_id: cb.id, ...(text ? { text: text.slice(0, 190) } : {}) }).catch(() => {});
    const safely = async (f: () => Promise<unknown>, who = "Paperclip") => { try { await f(); } catch (e) { log("press", String(e)); await toast(`Не вышло: ${who} не отвечает`); } };
    if (ns === "a") {
      const redraw = async () => { const p = agentsPanel(); await tg.edit(msg, p.text, p.rows); };
      if (what === "panel") { await toast("Обновлено"); return redraw(); }
      if (isOff()) return void (await toast("Выключено. Сначала включи."));
      const list = AGENTS.filter((a) => t[a.id] && (what === "all" || a.id === ref));
      if (what === "stop") for (const a of list) { sessions.stop(agentDesk(a)); await cards.cancelThread(t[a.id]); }
      else list.filter((a) => !agentDesk(a).busy).forEach((a) => sessions.send(agentDesk(a), goText(a)));
      await toast(what === "stop" ? "⏹ Остановлен" : what === "all" ? "🚀 Запущены" : "▶️ Запущен");
      return redraw();
    }
    if (ns === "s") {
      const r = state.sessions[what!];
      if (isOff() || !r) return void (await toast(isOff() ? "Выключено" : "Сессии нет"));
      sessions.send(r, "Служба перезапустилась посреди работы. Продолжай с того места, где остановился.");
      await toast("▶️ Продолжает");
      return void (await tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: msg, reply_markup: { inline_keyboard: [] } }).catch(() => {}));
    }
    if (ns === "t") {
      const done = what === "skip" ? "🚫 Не берём" : await takeTicket(ref!);
      await toast(done);
      if (/^\p{L}/u.test(done)) return; // refused: the card keeps its buttons
      return void (await tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: msg, reply_markup: { inline_keyboard: [[{ text: done, url: browse(ref!) }]] } }).catch(() => {}));
    }
    if (ns === "j") {
      const list = () => state.ticketList ?? [];
      const today = new Date().toISOString().slice(0, 10);
      const hold = (ms: number) => { if (msg === state.jira?.id) { jiraHeld = Date.now() + ms; state.jira.key = ""; } };
      const show = (c: { text: string; rows: Btn[][] }) => { hold(600_000); return tg.edit(msg, c.text, c.rows); };
      const first = async () => { hold(0); const b = home(); await tg.edit(msg, b.text, b.rows); };
      const card = async (x: Ticket) => show(jiraCard(x, list(), { locked: (await holders(list())).get(x.key), today }));
      const tickets = async (s: Section, id: string) => show(jiraTickets(s, id, list(), await holders(list())));
      if (what === "home") { await toast(); return first(); }
      if (what === "refresh") { await toast("🔄 Читаю Jira, до 30 секунд"); return ticketsOnce().catch((e) => log("tickets", String(e))).then(first); }
      if (what === "sec") {
        const view = await jiraView(ref as Section);
        await toast(view ? undefined : "Тикетов нет");
        return void (view && (await show(view)));
      }
      if (what === "st") {
        const s = ref as Section, one = loneTicket(s, head!, list());
        await toast();
        return void (await (one ? card(one) : tickets(s, head!)));
      }
      if (what === "open" || what === "go") {
        const x = list().find((y) => y.key === ref);
        if (!x) { await toast("Тикет уже закрыт"); return first(); }
        if (what === "open") { await toast(); return void (await card(x)); }
        const r = await takeTicket(x.key);
        await toast(r);
        return void (await (r === "▶️ Взято" ? show(jiraCard(x, list(), { taken: true, today })) : card(x)));
      }
      const jira = jiraAgent();
      if (isOff() || !jira) return void (await toast("Выключено"));
      if (agentDesk(jira).busy) return void (await toast("Агент Jira уже работает"));
      sessions.send(agentDesk(jira), SECTIONS[ref as Section].go);
      return void (await toast(`▶️ Обход: ${SECTIONS[ref as Section].title}`));
    }
    if (ns === "b") {
      const m = state.bus?.[ref!];
      const close = (note: string) => tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: msg, reply_markup: { inline_keyboard: [[{ text: note, url: topicUrl(t.questions) }]] } }).catch(() => {});
      if (!m) return void (await toast("Уже неактуально"));
      if (what === "go") {
        const target = deskOf(m.to);
        if (isOff() || !target) return void (await toast(isOff() ? "Выключено" : "Этого агента уже нет"));
        hops.clear();
        sessions.send(target, heard(m.from, m.text));
      }
      delete state.bus![ref!];
      save();
      await toast(what === "go" ? "▶️ Передано" : "🚫 Не передаю");
      return void (await close(what === "go" ? "▶️ Передано" : "🚫 Не передано"));
    }
    if (ns === "o") {
      const step = state.offers?.[ref!]?.[Number(head)];
      if (!step) return void (await toast("Уже неактуально"));
      if (isOff()) return void (await toast("Выключено"));
      const busy = await sameWork(`${step.title} ${step.prompt}`);
      if (busy) return void (await toast(`Над этим уже работает «${busy.name}». Не трогаю.`));
      return safely(async () => { await startTask(step); await toast(`▶️ ${short(step.title, 40)}`); }, "служба");
    }
    if (ns === "i") {
      const hold = (ms: number) => { if (msg === state.inbox?.id) { inboxHeld = Date.now() + ms; state.inbox.key = ""; } };
      const home = async () => { hold(0); const b = inboxPanel(); await tg.edit(msg, b.text, b.rows); };
      const x = state.inboxList?.find((y) => y.id === ref);
      const drop = () => { state.inboxList = (state.inboxList ?? []).filter((y) => y.id !== ref); save(); };
      if (what === "home") { await toast(); return home(); }
      if (!x) { await toast("Уже разобрано"); return home(); }
      if (what === "open") { hold(600_000); await toast(); const c = inboxCard(x); return void (await tg.edit(msg, c.text, c.rows)); }
      if (what === "skip") { drop(); await toast("🚫 Убрано"); return home(); }
      const agent = AGENTS.find((a) => a.id === "inbox" && t[a.id]);
      if (isOff() || !agent) return void (await toast("Выключено"));
      sessions.send(agentDesk(agent), inboxJob(x));
      drop();
      await toast("▶️ Разбирает");
      return home();
    }
    if (ns === "u") {
      const redraw = async () => { const b = await listBoard(); await tg.edit(msg, b.text, b.rows); };
      const hold = (ms: number) => { if (msg === state.board?.id) { boardHeld = Date.now() + ms; state.board.key = ""; } };
      const open = async () => {
        const pr = (await openPrs(d.paperclip, d.sh)).prs.find((p) => p.url === url);
        if (!pr) { hold(0); await redraw(); return "PR уже закрыт"; }
        hold(600_000);
        const c = prCard(pr, waiting().includes(url), clock());
        await tg.edit(msg, c.text, c.rows);
        return undefined;
      };
      const repanel = async () => { const p = await panel(); await tg.edit(msg, p.text, p.rows); };
      if (what === "open") return safely(async () => toast(await open()));
      if (what === "refresh") return safely(async () => { hold(0); await redraw(); await toast("Обновлено"); });
      if (what === "panel") { hold(600_000); await toast(); return repanel(); }
      if (what === "prs") { await toast(); return onCommand("prs", thread); }
      if (what === "agents") { await toast(); return onCommand("agents", thread); }
      if (what === "jira") { await toast(); return onCommand("jira", thread); }
      if (what === "off" || what === "on") { const done = onCommand(what, thread); await toast(what === "off" ? "Выключаю" : "Включаю"); await done; await chain; return repanel(); }
      if (what === "away") { d.away.set(!d.away.get()); if (!d.away.get()) await cards.cancelDesktop(); await toast(d.away.get() ? "Away включён" : "Away выключен"); return repanel(); }
      if (isOff() && what !== "unland") return void (await toast("Выключено. Сначала включи."));
      if (what === "clip") return safely(async () => { await post(d.paperclip, "/conveyor/power", { on: ref === "on" }); await toast(ref === "on" ? "▶️ Paperclip включён" : "⏸ Paperclip на паузе"); await repanel(); });
      if (what === "reviewall") { const r = await reviewsAll(d.paperclip); return void (await toast(r.ok ? "🔁 Ревью запущено на всех PR" : `Не запустилось: ${r.status}`)); }
      return safely(async () => { await toast(await act(what!, url, head)); await open(); });
    }
    if (isOff() && what !== "unland") return void (await toast("Выключено"));
    return safely(async () => {
      const result = await act(what!, url, head);
      await toast(result);
      if (/^\p{L}/u.test(result)) return; // refused: the card keeps its buttons
      await tg.call("editMessageReplyMarkup", { chat_id: chat(), message_id: msg, reply_markup: { inline_keyboard: [[{ text: result.slice(0, 60), url }]] } }).catch(() => {});
    });
  }

  async function onUpdate(u: any) {
    if (u.callback_query) return onPress(u.callback_query);
    const m = u.message;
    if (!m) return;
    if (!allowed(cfg, m.from, m.chat)) return void log("drop", `from ${m.from?.id} chat ${m.chat?.id}`);
    const where = m.is_topic_message ? m.message_thread_id : undefined;
    const sw = SWITCH.exec(m.text ?? "");
    if (sw) return onCommand(sw[1]!.toLowerCase(), where);
    const cmd = COMMAND.exec(m.text ?? "");
    if (cmd) return onCommand(cmd[1]!, where, cmd[2]);
    const said = (m.text ?? "").trim();
    const tidy = () => tg.call("deleteMessage", { chat_id: chat(), message_id: m.message_id }).catch(() => {}); // a press of a bottom button is not a message worth keeping
    const section = SECTION_WORDS[said.toLowerCase()];
    if (section) { await tidy(); return openJira(where, section); }
    const word = JIRA_WORD.test(said) ? "jira" : WORDS[said.toLowerCase()];
    if (word) { await tidy(); return onCommand(word, where); }
    return route(m);
  }

  /** Both doors to a ticket, its new card and the list: his press, and never over a chat already on it. */
  async function takeTicket(key: string) {
    if (isOff()) return "Выключено";
    const who = ticketDesk(key);
    const busy = await sameWork(key, who.sessionId);
    if (busy) return busy.name === UNREAD ? "Не смог проверить чаты. Не трогаю. Попробуй ещё раз." : `Над ${key} уже работает «${busy.name}». Не трогаю.`;
    sessions.send(who, who === coordinator() ? `Возьми в работу тикет ${key}: прочитай его, найди репозиторий и заведи задачу через start_task.` : `Реши тикет ${key} скиллом ticket.`);
    return "▶️ Взято";
  }

  async function worker(pr: Pr, kind: string) {
    const what = kind === "ci" ? "CI красный" : kind === "conflict" ? "Конфликт с базой" : kind === "ask" ? `Codex спрашивает: ${pr.ask ?? "нужно решение"}` : "Codex не закрыл замечания";
    const prompt = `${what} на PR ${pr.url}. Почини в ветке этого PR и запушь. Ветку, которая просто отстала от базы, не обновляй.`;
    const live = Object.values(state.sessions).find((r) => r.pr === pr.url && !r.closed);
    if (live) { sessions.send(live, prompt); return true; }
    return startTask({ title: `${pr.repo.split("/")[1]}#${pr.number} ${kind}`, repo: pr.repo.split("/")[1]!, prompt, pr: pr.url }).then(() => true,
      (e) => tg.send(t.pr, `${what}: ${pr.url}\nРабочего не завёл: ${String(e).slice(0, 200)}`).then(() => false));
  }

  async function tickOnce() {
    if (isOff()) return;
    await landWaiting();
    await tick({
      paperclip: d.paperclip, sh: d.sh, seen: state.seen, log, board: liveBoard, waiting: waiting(), stopped: isOff, run: reviewStopped,
      card: (text, url, b, kind) => tg.send(kind === "ask" ? t.questions : t.pr, text, [...(b?.length ? [b] : []), [{ label: "🌐 Открыть", url }]], { html: true }),
    });
    save();
  }

  /** The reviews are the one thing that runs by itself, and they can stop by themselves. One card, or the PRs just stay blue. */
  async function reviewStopped(run: Run) {
    if (run.on || !run.ended || !run.why || state.reviewStop === run.ended || /чист|кнопк/i.test(run.why)) return;
    await tg.send(t.alerts, `⚠️ Ревью встало: ${esc(run.why)}`, [[{ label: "🔁 Ревью всем", data: "u:reviewall", style: "primary" }]], { html: true });
    state.reviewStop = run.ended;
    save();
  }

  /** Once a day: one card with what tripped agents and what grew too big. The Инфра agent starts on his press. */
  async function papercutsOnce(now = new Date()) {
    const day = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Vladivostok" });
    if (isOff() || !t.infra || state.infraDay === day) return;
    const lines = d.papercuts?.() ?? [];
    if (lines.length) await tg.send(t.infra, `🧰 Есть что разобрать:\n${lines.map((x) => `▫️ ${x}`).join("\n")}`, [[{ label: "▶️ Разобрать", data: "a:go:infra", style: "success" }]]);
    state.infraDay = day; // after the send: a failed card comes again
    save();
  }

  /** Hourly: what alert-watch still holds open goes to topic Алерты, once per signature. */
  async function alertsOnce() {
    if (isOff() || !d.alerts) return;
    const active = activeAlerts(await d.alerts());
    log("alerts: active", active.length);
    for (const a of active) {
      if (state.alerts[a.sig]) continue;
      state.alerts[a.sig] = Date.now();
      await tg.send(t.alerts, `🚨 <b>Нужен разбор</b>\n${esc(a.sig)} · ×${esc(a.count)}`, a.link.startsWith("http") ? [[{ label: "🌐 Открыть", url: a.link }]] : undefined, { html: true });
    }
    save();
  }

  /** Twice a day a card offers the sweep, one button per section. Nothing runs until he presses. A Mac that slept through 9:00 offers it on waking. */
  async function sweepOnce(now = new Date()) {
    const jira = jiraAgent();
    if (isOff() || !jira) return;
    const [date, hour] = now.toLocaleString("sv-SE", { timeZone: "Asia/Vladivostok" }).split(" ");
    const h = Number(hour!.slice(0, 2));
    if (h < SWEEP[0]! || state.sweep === `${date} ${h >= SWEEP[1]! ? 2 : 1}`) return;
    const rows = sweepRows(state.ticketList ?? []);
    if (rows.length) await tg.send(t[jira.id], "🎫 Пора обойти тикеты: что можно закрыть, что добить.", rows);
    state.sweep = `${date} ${h >= SWEEP[1]! ? 2 : 1}`; // after the send: a failed card comes again
    save();
  }

  /** Every 15 min: what people want from him. Only cards: nothing starts until he presses. */
  async function inboxOnce() {
    if (isOff() || !d.inbox) return;
    await addInbox(await d.inbox());
  }

  /** Every 15 min: the list in the Jira topic, and a card with a start button for each new ticket. Nothing starts until he presses.
   *  The first run only remembers what is already there. */
  async function ticketsOnce() {
    if (isOff() || !d.tickets) return;
    const read = await d.tickets().catch((e) => e as Error);
    if (read instanceof Error) { state.ticketsFailed = true; save(); await liveJira(); throw read; }
    const open = read.filter((x) => /^[A-Z][A-Z0-9]+-\d+$/.test(x.key));
    const before = new Map((state.ticketList ?? []).map((x) => [x.key, x.updated]));
    const moved = open.filter((x) => before.has(x.key) && before.get(x.key) !== x.updated).map((x) => x.key);
    Object.assign(state, { ticketList: open, ticketsAt: Date.now(), ticketsFailed: false });
    if (moved.length && d.jiraComments) await d.jiraComments(moved).then(addInbox, (e) => log("comments", String(e)));
    const known = new Set(state.tickets ?? open.map((x) => x.key));
    for (const x of open.filter((y) => !known.has(y.key))) {
      const s = sectionOf(x.key);
      await tg.send(t.tickets ?? t.work, `🆕 ${SECTIONS[s].icon} <b>${esc(x.key)}</b>\n${esc(x.summary)}`, [
        [{ label: s === "sd" ? "▶️ Решить" : "▶️ Взять", data: `t:go:${x.key}`, style: "success" }, { label: "🚫 Не брать", data: `t:skip:${x.key}` }],
        [{ label: "🌐 Открыть", url: browse(x.key) }],
      ], { html: true });
      known.add(x.key);
      state.tickets = [...known]; // after the send: a failed one gets its card next time
      save();
    }
    state.tickets = open.map((x) => x.key); // a ticket that left and came back is new again
    save();
    await liveJira();
  }

  const isSwitch = (u: any) => (allowed(cfg, u.message?.from, u.message?.chat) && SWITCH.test(u.message?.text ?? ""))
    || (allowed(cfg, u.callback_query?.from, u.callback_query?.message?.chat) && /^u:(on|off)$/.test(u.callback_query?.data ?? ""));
  const updates = (timeout: number) => tg.call<any[]>("getUpdates", { offset: state.offset, timeout, allowed_updates: ["message", "callback_query", "my_chat_member"] });

  /** The switch goes first: a /off sent while the Mac slept must land before anything starts. */
  async function boot() {
    const backlog: any[] = [];
    for (let batch = await updates(0); batch.length; batch = await updates(0)) {
      backlog.push(...batch);
      state.offset = batch.at(-1).update_id + 1;
      save();
    }
    // A restart stops work, and nothing restarts it without his press.
    for (const r of Object.values(state.sessions).filter((x) => x.busy && !x.closed)) {
      r.busy = false;
      await tg.send(r.thread, "Служба перезапустилась посреди работы.", [[{ label: "▶️ Продолжить", data: `s:${r.key}`, style: "success" }]]);
    }
    save();
    const last = backlog.filter(isSwitch).at(-1); // his last word on the switch is the one that counts
    if (last) await onUpdate(last);
    await chain;
    for (const u of backlog.filter((x) => !isSwitch(x))) await onUpdate(u).catch((e) => log("update", String(e)));
  }

  async function poll(stop: () => boolean = () => false) {
    while (!stop()) {
      try {
        for (const u of await updates(50)) {
          state.offset = u.update_id + 1;
          save();
          const done = onUpdate(u).catch((e) => log("update", String(e)));
          if (isSwitch(u)) await done; // a slow press never keeps /off waiting
        }
      } catch (e) { log("poll", String(e)); await Bun.sleep(3000); }
    }
  }

  return { tell, offer, boot, poll, onUpdate, tickOnce, alertsOnce, papercutsOnce, ticketsOnce, inboxOnce, sweepOnce, sameWork, status, startTask, sessions, cards, idle: () => chain, coordinator, menu };
}
export type App = ReturnType<typeof createApp>;

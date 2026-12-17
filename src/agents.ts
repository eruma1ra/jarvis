// Agents he starts by hand. Each has its own topic and brief. None starts by itself: a new ticket or the twice-a-day sweep
// only sends him a card with a start button, see ticketsOnce and sweepOnce.
import { CREW_KEYS } from "./crew";

export type Agent = { id: string; title: string; icon: string; brief: string; go: string; why: string; keys?: Record<string, string> }; // keys: bottom button text → what it starts

export const AGENTS: Agent[] = [
  { id: "factory", title: "AI Factory", icon: "🏭", brief: "factory.md", go: "Разбери две группы из Studio V2 за 7 дней: «Сбой» и «Отменено после начала работы». Найди причины и предложи, как починить каждую. Код не меняй: чинить будем после моего «давай».", why: "Разбирает сбои и отмены, предлагает починку. После твоего «давай» чинит драфт-PR до чистого ревью." },
  { id: "infra", title: "Инфра", icon: "🧰", brief: "infra.md", go: "Разбери ~/.claude/papercuts.md.", why: "Чинит хуки, скиллы и настройки там, где агенты спотыкаются." },
  { id: "tickets", title: "Jira", icon: "🎫", brief: "jira.md", go: "Сделай обход всех моих тикетов по своей инструкции.", why: "Обходит твои тикеты: что закрыть, что добить." },
  { id: "inbox", title: "Входящие", icon: "📥", brief: "inbox.md", go: "Разбери всё, что ждёт. Что кто хочет и что советуешь.", why: "Разбирает, что люди хотят от тебя." },
  { id: "finish", title: "Доводчик", icon: "🏁", brief: "finish.md", go: "Пройди по всем моим живым чатам: Claude Enterprise, Claude, Neuronet Desktop и Codex (chats с where=all). Найди недоделанное. Чаты, которые могут продолжить сами, пни. Пришли отчёт.", why: "Добивает твои чаты Claude Enterprise, Claude, Neuronet Desktop и Codex: открытые PR, флаги, тикеты.",
    keys: { "🏁 Добить Enterprise": "Пройди по моим живым чатам Claude Enterprise (chats с where=enterprise). Найди недоделанное. Чаты, которые могут продолжить сами, пни. Пришли отчёт.", "🏁 Добить Claude": "Пройди по моим живым чатам Claude (chats с where=claude). Найди недоделанное. Чаты, которые могут продолжить сами, пни. Пришли отчёт.", "🏁 Добить Desktop": "Пройди по моим живым чатам Neuronet Desktop (chats с where=desktop). Найди недоделанное. Чаты, которые могут продолжить сами, пни. Пришли отчёт.", "🏁 Добить Codex": "Пройди по моим чатам Codex за 3 дня (chats с where=codex). Найди недоделанное. Сам в них не пиши: на каждый дай команду, чтобы я продолжил, и что там осталось. Пришли отчёт." } },
  { id: "models", title: "Модели", icon: "🎚", brief: "models.md", go: "Покажи, на чём сейчас работают модели: кроны, чаты, пикер, агенты фабрики. Что сломано и что дорого. Ничего не меняй: пришли отчёт и предложи, что починить.", why: "Смотрит модели Neuronet: кроны, пикер, цена." },
];

/** What an agent can run on. The default is Opus: it does the work, the others are his choice per agent. */
export const MODELS: [string, string][] = [["claude-opus-5-5", "Opus 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"], ["claude-haiku-5-5", "Haiku 5.5"], ["claude-fable-5-1", "Fable 5.1"]];
export const modelName = (id: string) => MODELS.find((m) => m[0] === id)?.[1] ?? id;

const AGENT_KEYS = [["▶️ Запустить", "⏹ Остановить"]];
/** The bottom keyboard of each topic and the one line that installs it. Each topic has only its own buttons; a topic for talking has none. */
export const TOPICS: Record<string, { keys: string[][] | null; role: string }> = {
  general: { keys: [["📋 PR", "🎫 Jira"], ["🤖 Агенты", "🎛 Пульт"]], role: "Основной: чат с Jarvis. Пиши что угодно, он умеет менять сам себя." },
  work: { keys: [["🧭 Что дальше", "🥊 Разнести план"]], role: "Работа: задачи в коде, у каждой своя тема." },
  pr: { keys: [["📋 Все PR", "🔁 Ревью всем"]], role: "PR: чистые ревью и список." },
  tickets: { keys: [["🛟 Service Desk", "🗂 Всё остальное"]], role: "Jira: твои тикеты." },
  inbox: { keys: null, role: "Входящие: что люди хотят от тебя в Slack, GitHub и Jira." },
  questions: { keys: null, role: "Вопросы: сюда агенты приходят за решением." },
  alerts: { keys: null, role: "Алерты: что надо разобрать." },
  agents: { keys: null, role: "Агенты: кто что делает, зачем и на какой модели. Здесь же выбор модели." },
  crew: { keys: CREW_KEYS, role: "Бригада: днём с 8 до 22 раз в час берёт одну фоновую задачу и не трогает ветки и PR, где ты работаешь; в 22:00 ночь, все дорожки сразу. Отчёты в 8:00 и 21:00. Напиши сюда задачу, и она встанет в очередь." },
  cloud: { keys: null, role: "Neuronet: пиши сюда, работа идёт в облаке компании, сон Mac её не остановит. Только чтение. Итог придёт сюда." },
  factory: { keys: AGENT_KEYS, role: "AI Factory: причины сбоев и отмен после начала работы." },
  infra: { keys: AGENT_KEYS, role: "Инфра: хуки, скиллы, настройки." },
  models: { keys: AGENT_KEYS, role: "Модели: кроны, пикер, выбор моделей." },
  finish: { keys: [["🏁 Добить Enterprise", "🏁 Добить Claude"], ["🏁 Добить Desktop", "🏁 Добить Codex"], ["🏁 Добить всё", "⏹ Остановить"]], role: "Доводчик: добивает твои чаты Claude Enterprise, Claude, Neuronet Desktop и Codex до конца." },
};

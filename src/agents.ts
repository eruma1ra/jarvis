// Agents he starts by hand. Each has its own topic and brief. None starts by itself: a new ticket or the twice-a-day sweep
// only sends him a card with a start button, see ticketsOnce and sweepOnce.
export type Agent = { id: string; title: string; icon: string; brief: string; go: string };

export const AGENTS: Agent[] = [
  { id: "factory", title: "AI Factory", icon: "🏭", brief: "factory.md", go: "Разбери упавшие заказы за сутки. Найди причину, а не следствие. Ничего не меняй, пришли отчёт." },
  { id: "infra", title: "Инфра", icon: "🧰", brief: "infra.md", go: "Разбери ~/.claude/papercuts.md." },
  { id: "tickets", title: "Jira", icon: "🎫", brief: "jira.md", go: "Сделай обход всех моих тикетов по своей инструкции." },
  { id: "inbox", title: "Входящие", icon: "📥", brief: "inbox.md", go: "Разбери всё, что ждёт. Что кто хочет и что советуешь." },
  { id: "models", title: "Модели", icon: "🎚", brief: "models.md", go: "Покажи, на чём сейчас работают модели: кроны, чаты, пикер, агенты фабрики. Что сломано и что дорого. Ничего не меняй, пришли отчёт." },
];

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
  factory: { keys: AGENT_KEYS, role: "AI Factory: разбор упавших заказов." },
  infra: { keys: AGENT_KEYS, role: "Инфра: хуки, скиллы, настройки." },
  models: { keys: AGENT_KEYS, role: "Модели: кроны, пикер, выбор моделей." },
};

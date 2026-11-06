// Agents he starts by hand. Each has its own topic and brief. None starts by itself: a new ticket or the twice-a-day sweep
// only sends him a card with a start button, see ticketsOnce and sweepOnce.
export type Agent = { id: string; title: string; icon: string; brief: string; go: string };

export const AGENTS: Agent[] = [
  { id: "factory", title: "AI Factory", icon: "🏭", brief: "factory.md", go: "Разбери упавшие заказы за сутки. Найди причину, а не следствие. Ничего не меняй, пришли отчёт." },
  { id: "infra", title: "Инфра", icon: "🧰", brief: "infra.md", go: "Разбери ~/.claude/papercuts.md." },
  { id: "tickets", title: "Jira", icon: "🎫", brief: "jira.md", go: "Сделай обход всех моих тикетов по своей инструкции." },
  { id: "models", title: "Модели", icon: "🎚", brief: "models.md", go: "Покажи, на чём сейчас работают модели: кроны, чаты, пикер, агенты фабрики. Что сломано и что дорого. Ничего не меняй, пришли отчёт." },
];

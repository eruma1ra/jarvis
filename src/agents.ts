// Agents he starts by hand from the panel. Each has its own topic and brief. The one exception, his word on 2026-11-06:
// a new Service Desk ticket starts Тикеты by itself, see ticketsOnce.
export type Agent = { id: string; title: string; icon: string; brief: string; go: string };

export const AGENTS: Agent[] = [
  { id: "factory", title: "AI Factory", icon: "🏭", brief: "factory.md", go: "Разбери упавшие заказы за сутки. Найди причину, а не следствие. Ничего не меняй, пришли отчёт." },
  { id: "infra", title: "Инфра", icon: "🧰", brief: "infra.md", go: "Разбери ~/.claude/papercuts.md." },
  { id: "tickets", title: "Тикеты", icon: "🎫", brief: "tickets.md", go: "Покажи мои тикеты Service Desk списком: ключ, что дальше, чего ждём. Ничего не меняй." },
  { id: "models", title: "Модели", icon: "🎚", brief: "models.md", go: "Покажи, на чём сейчас работают модели: кроны, чаты, пикер, агенты фабрики. Что сломано и что дорого. Ничего не меняй, пришли отчёт." },
];

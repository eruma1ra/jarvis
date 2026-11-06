// Agents he starts by hand from the panel. Each has its own topic and brief; none starts by itself.
export type Agent = { id: string; title: string; icon: string; brief: string; go: string };

export const AGENTS: Agent[] = [
  { id: "factory", title: "AI Factory", icon: "🏭", brief: "factory.md", go: "Разбери упавшие заказы за сутки. Найди причину, а не следствие. Ничего не меняй, пришли отчёт." },
  { id: "infra", title: "Инфра", icon: "🧰", brief: "infra.md", go: "Разбери ~/.claude/papercuts.md." },
  { id: "models", title: "Модели", icon: "🎚", brief: "models.md", go: "Покажи, на чём сейчас работают модели: кроны, чаты, пикер, агенты фабрики. Что сломано и что дорого. Ничего не меняй, пришли отчёт." },
  { id: "tickets", title: "Тикеты", icon: "🎫", brief: "tickets.md", go: "Посмотри мои открытые тикеты. По каждому одна строка: что дальше. В Jira ничего не меняй." },
  { id: "sre", title: "SRE", icon: "🛰", brief: "sre.md", go: "Проверь Neuronet: гейтвей, кроны, алерты за сутки. Что сломано и почему. Ничего не меняй, пришли отчёт." },
];

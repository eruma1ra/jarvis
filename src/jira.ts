// The Jira topic: one pinned message, two sections, a card per ticket. Pure: tickets in, text and buttons out.
import { esc, short, type Btn } from "./conveyor";

export type Ticket = { key: string; summary: string; status?: string; category?: string };
export const SECTIONS = {
  sd: { icon: "🛟", title: "Service Desk", go: "Сделай обход тикетов Service Desk (проект XEN) по своей инструкции." },
  rest: { icon: "📋", title: "Задачи", go: "Сделай обход всех моих тикетов, кроме Service Desk (проект XEN), по своей инструкции." },
};
export type Section = keyof typeof SECTIONS;
export const sectionOf = (key: string): Section => (key.startsWith("XEN-") ? "sd" : "rest");
export const browse = (key: string) => `https://xsolla.atlassian.net/browse/${key}`;

const started = (x: Ticket) => x.category === "indeterminate";
const dot = (x: Ticket) => (started(x) ? "🔵" : "⚪️");
const inSection = (s: Section, list: Ticket[]) => list.filter((x) => sectionOf(x.key) === s);

export function jiraHome(list: Ticket[], when: string) {
  const line = (s: Section) => `${SECTIONS[s].icon} ${SECTIONS[s].title} · ${inSection(s, list).length}`;
  const head = `🎫 <b>Jira</b>\n${line("sd")}\n${line("rest")}\n\n🛟 Service Desk: тикеты XEN.\n📋 Задачи: фабрика и всё остальное.`;
  const rows: Btn[][] = [
    [{ label: line("sd"), data: "j:list:sd" }, { label: line("rest"), data: "j:list:rest" }],
    [{ label: "🔄 Обновить", data: "j:refresh" }],
  ];
  return { text: `${head}\n\n<i>Обновлено ${when}</i>`, rows, key: head + JSON.stringify(rows) };
}

export function jiraList(s: Section, list: Ticket[]) {
  const { icon, title } = SECTIONS[s];
  const mine = [...inSection(s, list)].sort((a, b) => Number(started(b)) - Number(started(a)));
  return {
    text: mine.length ? `${icon} <b>${title}: ${mine.length}</b>\n\n🔵 в работе · ⚪️ не начат\n\nНажми на тикет: там статус и кнопки.` : `${icon} <b>${title}</b>\nОткрытых тикетов нет.`,
    rows: [
      ...mine.map((x): Btn[] => [{ label: `${dot(x)} ${x.key} ${short(x.summary, 30)}`, data: `j:open:${x.key}` }]),
      ...(mine.length ? [[{ label: `▶️ Обойти: ${title}`, data: `j:sweep:${s}`, style: "success" }] as Btn[]] : []),
      [{ label: "⬅️ Назад", data: "j:home" }] as Btn[],
    ],
  };
}

export function jiraCard(x: Ticket, lockedBy: string | undefined, when: string) {
  const s = sectionOf(x.key), { icon, title } = SECTIONS[s], url = browse(x.key);
  const next = lockedBy ? `🔒 Над ним работает «${esc(lockedBy)}». Агент его не тронет.` : s === "sd" ? "▶️ Решить: агент Jira, скилл ticket." : "▶️ Взять: своя тема и своя сессия.";
  return {
    text: [`${dot(x)} <b><a href="${url}">${esc(x.key)}</a></b>`, esc(short(x.summary, 200)), "", `${icon} ${title}`, ...(x.status ? [`Статус: ${esc(x.status)}`] : []), "", `<b>${next}</b>`, "", `<i>Обновлено ${when}</i>`].join("\n"),
    rows: [
      ...(lockedBy ? [] : [[{ label: s === "sd" ? "▶️ Решить" : "▶️ Взять", data: `j:go:${x.key}`, style: "success" }] as Btn[]]),
      [{ label: "🌐 Открыть", url }, { label: `⬅️ ${title}`, data: `j:list:${s}` }] as Btn[],
    ],
  };
}

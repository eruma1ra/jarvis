// The Jira topic. Pure: tickets in, screens out. One message falls through: two sections, statuses, tickets, a card.
import { ME } from "./me";
import { esc, short, type Btn } from "./conveyor";

export type Ticket = { key: string; summary: string; status?: string; statusId?: string; category?: string; priority?: string; due?: string; updated?: string };
export type Screen = { text: string; rows: Btn[][] };
export const TICKET_FIELDS = "summary,status,priority,duedate,updated";

/** The raw neuronet_atlassian result: blocks of text, the JSON sits inside a security wrapper. */
export function parseTickets(raw: unknown): Ticket[] {
  const text = (Array.isArray(raw) ? raw : (raw as any)?.content ?? []).map((b: any) => b?.text ?? "").join("");
  // The JSON is the first line that starts with "{": Neuronet may wrap it in an untrusted-content notice and send it on one line.
  const d = JSON.parse(text.slice(text.search(/^\{/m), text.lastIndexOf("}") + 1));
  return d.issues.map((x: any) => ({
    key: x.key, summary: x.fields.summary, status: x.fields.status?.name, statusId: x.fields.status?.id, category: x.fields.status?.statusCategory?.key,
    priority: x.fields.priority?.name, due: x.fields.duedate ?? undefined, updated: x.fields.updated,
  }));
}

export const SECTIONS = {
  sd: { icon: "🛟", title: "Service Desk", go: `Сделай обход тикетов Service Desk (проект ${ME.serviceDesk}) по своей инструкции.` },
  rest: { icon: "🗂", title: "Всё остальное", go: `Сделай обход всех моих тикетов, кроме Service Desk (проект ${ME.serviceDesk}), по своей инструкции. Мои проекты: ${(ME.jiraProjects ?? []).join(", ")}.` },
};
export type Section = keyof typeof SECTIONS;
const ORDER: Section[] = ["sd", "rest"];
export const sectionOf = (key: string): Section => (!!ME.serviceDesk && key.startsWith(`${ME.serviceDesk}-`) ? "sd" : "rest");
export const browse = (key: string) => `${ME.jiraUrl}/browse/${key}`;

const started = (x: Ticket) => x.category === "indeterminate";
const dot = (x: Ticket) => (started(x) ? "🔵" : "🟡");
const inSection = (s: Section, list: Ticket[]) => list.filter((x) => sectionOf(x.key) === s);
const statusOf = (x: Ticket) => x.statusId ?? x.status ?? "?";
const LOW = /^(minor|low|lowest|trivial|medium|незнач|низк|средн)/i;
const big = (x: Ticket) => !!x.priority && !LOW.test(x.priority);
const label = (mark: string, x: Ticket) => `${mark} ${x.key} ${short(x.summary, Math.max(32 - x.key.length - 3, 10))}`;
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });

/** The statuses of a section, the started ones first, then the fullest. */
function statuses(mine: Ticket[]) {
  const by = new Map<string, Ticket[]>();
  for (const x of mine) by.set(statusOf(x), [...(by.get(statusOf(x)) ?? []), x]);
  return [...by.entries()].map(([id, items]) => ({ id, items, name: items[0]!.status ?? "Без статуса", head: items[0]! }))
    .sort((a, b) => Number(started(b.head)) - Number(started(a.head)) || b.items.length - a.items.length);
}

/** What he should see first in a status: what matters, what is due, what moved last. */
const byUrgency = (a: Ticket, b: Ticket) => Number(big(b)) - Number(big(a)) || (a.due ?? "9").localeCompare(b.due ?? "9") || (b.updated ?? "").localeCompare(a.updated ?? "");

export function jiraHome(list: Ticket[], when: string, failed = false) {
  const n = (s: Section) => inSection(s, list).length;
  const work = list.filter(started).length;
  const warn = failed ? `\n⚠️ Jira не ответила. Данные за ${when}` : "";
  const text = list.length
    ? `🎫 <b>Моя Jira: ${list.length}</b>\n🔵 в работе ${work} · 🟡 в очереди ${list.length - work}${warn}\n\n<i>Обновлено ${when}</i>`
    : `🎫 <b>Моя Jira: 0</b>\nОткрытых тикетов нет.${warn}\n\n<i>Обновлено ${when}</i>`;
  const rows: Btn[][] = [
    ...(list.length ? ORDER.map((s): Btn[] => [{ label: `${SECTIONS[s].icon} ${SECTIONS[s].title} · ${n(s)}`, data: `j:sec:${s}`, style: "primary" }]) : []),
    [{ label: "🔄 Обновить", data: "j:refresh" }],
  ];
  return { text, rows, key: text + JSON.stringify(rows) };
}

const sweep = (s: Section): Btn[] => [{ label: "▶️ Обойти", data: `j:sweep:${s}`, style: "success" }];

export function jiraStatuses(s: Section, list: Ticket[]): Screen {
  const mine = inSection(s, list), { icon, title } = SECTIONS[s];
  return {
    text: `${icon} <b>${title}: ${mine.length}</b>`,
    rows: [
      ...statuses(mine).map((g): Btn[] => [{ label: `${dot(g.head)} ${short(g.name, 22)} · ${g.items.length}`, data: `j:st:${s}:${g.id}` }]),
      sweep(s), [{ label: "⬅️ Назад", data: "j:home" }],
    ],
  };
}

export function jiraTickets(s: Section, statusId: string, list: Ticket[], locks: Map<string, string>): Screen {
  const mine = inSection(s, list), all = statuses(mine), g = all.find((x) => x.id === statusId);
  if (!g) return jiraStatuses(s, list);
  const only = all.length === 1; // the screen of statuses was skipped, so its buttons come here
  return {
    text: `${dot(g.head)} <b>${esc(g.name)}: ${g.items.length}</b> · ${SECTIONS[s].icon} ${SECTIONS[s].title}`,
    rows: [
      ...[...g.items].sort(byUrgency).map((x): Btn[] => [{ label: label(locks.has(x.key) ? "🔒" : dot(x), x), data: `j:open:${x.key}` }]),
      ...(only ? [sweep(s)] : []),
      [{ label: "⬅️ Назад", data: only ? "j:home" : `j:sec:${s}` }],
    ],
  };
}

/** Where ⬅️ goes from a card: the step that was not skipped on the way here. */
function back(x: Ticket, list: Ticket[]) {
  const s = sectionOf(x.key), mine = inSection(s, list), all = statuses(mine), g = all.find((y) => y.id === statusOf(x));
  return (g?.items.length ?? 0) > 1 ? `j:st:${s}:${statusOf(x)}` : all.length > 1 ? `j:sec:${s}` : "j:home";
}

export function jiraCard(x: Ticket, list: Ticket[], o: { locked?: string; taken?: boolean; today: string; note?: string }): Screen {
  const sd = sectionOf(x.key) === "sd", url = browse(x.key);
  const late = !!x.due && x.due < o.today;
  const mark = o.locked || o.taken ? "🔒" : late ? "🔴" : dot(x);
  const next = o.note ? esc(o.note) : o.taken ? (sd ? "▶️ Взято. Отчёт придёт в тему Jira." : "▶️ Взято. Откроется своя тема.")
    : o.locked ? `🔒 Над ним работает «${esc(o.locked)}». Агент его не тронет.`
    : sd ? "▶️ Решить: возьмётся агент Jira." : "▶️ Взять: откроется своя тема.";
  return {
    text: [
      `${mark} <b><a href="${url}">${esc(x.key)}</a></b>`, esc(short(x.summary, 300)), "",
      ...(x.status ? [`Статус: ${esc(x.status)}`] : []),
      ...(big(x) ? [`Важность: ${esc(x.priority!)}`] : []),
      ...(x.due ? [`Срок: ${day(x.due)}${late ? ", прошёл" : ""}`] : []),
      "", `<b>${next}</b>`,
    ].join("\n"),
    rows: [
      ...(o.locked || o.taken ? [] : [[{ label: sd ? "▶️ Решить" : "▶️ Взять", data: `j:go:${x.key}`, style: "success" }] as Btn[]]),
      [{ label: "🌐 Открыть", url }, { label: "⬅️ Назад", data: back(x, list) }],
    ],
  };
}

/** A section opened from the first screen: a step with one choice is skipped. Null when it is empty. */
export function jiraSection(s: Section, list: Ticket[]) {
  const mine = inSection(s, list), all = statuses(mine);
  return mine.length === 0 ? null : mine.length === 1 ? { card: mine[0]! } : all.length === 1 ? { status: all[0]!.id } : { statuses: true };
}

/** A status with one ticket opens that ticket. */
export const loneTicket = (s: Section, statusId: string, list: Ticket[]) => {
  const g = statuses(inSection(s, list)).find((x) => x.id === statusId);
  return g?.items.length === 1 ? g.items[0]! : undefined;
};

/** The offer of a sweep: one button per section that has tickets. */
export const sweepRows = (list: Ticket[]): Btn[][] => ORDER.filter((s) => inSection(s, list).length)
  .map((s): Btn[] => [{ label: `▶️ ${SECTIONS[s].icon} ${SECTIONS[s].title}`, data: `j:sweep:${s}`, style: "success" }]);

export const jiraCount = (list: Ticket[]) => `🛟 ${inSection("sd", list).length} · 🗂 ${inSection("rest", list).length}`;

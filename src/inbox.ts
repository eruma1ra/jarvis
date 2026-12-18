// Входящие: what people want from him, from Slack mentions (no DMs: the Neuronet search leaves them out), GitHub, Jira and Neuronet mail. Pure: raw answers in, items and screens out.
// Telegram is someone else's server, so an item carries who, where and a link, never the text of a message.
import { ME } from "./me";
import { esc, short, type Btn } from "./conveyor";

/** at: when it came, in seconds. done: he already answered it, so it leaves the list and never pings. */
export type Item = { id: string; source: "slack" | "github" | "jira" | "mail"; who: string; where: string; title?: string; url: string; at?: number; done?: boolean };
const ICON: Record<Item["source"], string> = { slack: "💬", github: "🐙", jira: "🎫", mail: "✉️" };
const NAME: Record<Item["source"], string> = { slack: "Slack", github: "GitHub", jira: "Jira", mail: "Почта Neuronet" };
const text = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as any)?.content ?? []).map((b: any) => b?.text ?? "").join("");

type Row = { who: string; uid: string; bot: boolean; ts: string; where: string; chan: string; root: string; url: string; text?: string };
/** A detailed Slack search result: blocks of "Channel:", "From:", "Message_ts:", "Permalink:". A reply carries its thread in the link. */
function rows(raw: unknown): Row[] {
  const t = text(raw);
  let json: any;
  try { json = JSON.parse(t); } catch {}
  if (Array.isArray(json?.messages)) return json.messages.flatMap(neuronetRow);
  const body = json?.results !== undefined ? String(json.results) : t;
  return body.split(/^### Result \d+ of \d+$/m).slice(1).flatMap((b: string): Row[] => {
    const from = /^From: (.+?)(?: <[^>]*>)? \(ID: (\w+)\)(.*)$/m.exec(b), ts = /^Message_ts: (\S+)/m.exec(b), url = /^Permalink: \[link\]\(([^)]+)\)/m.exec(b);
    const ch = /^Channel: (.+?) \(ID: (\w+)\)/m.exec(b);
    if (!from || !ts || !url) return [];
    const link = url[1]!.replace(/\\\//g, "/");
    const said = /^Text: ?([\s\S]*?)(?:\n---|$(?![\s\S]))/m.exec(b)?.[1]?.trim() ?? "";
    return [{ who: from[1]!, uid: from[2]!, bot: /\[BOT\]/.test(from[3]!), ts: ts[1]!, where: ch?.[1] ?? "?", chan: ch?.[2] ?? "", root: /[?&]thread_ts=([\d.]+)/.exec(link)?.[1] ?? ts[1]!, url: link, text: said.slice(0, 500) }];
  });
}
/** A `neuronet_slack search_mentions` match: `{ ts, channel: { id, name }, user, username, permalink, thread_ts }`; a `dms_list`
 *  (withinSeconds) message has `channel` as the bare DM id. No user = a bot post. */
const neuronetRow = (m: any): Row[] => !m?.ts || !m.permalink ? [] : [{
  who: String(m.username || m.user || "?"), uid: String(m.user ?? ""), bot: !m.user || !!m.bot_id, ts: String(m.ts),
  where: String(m.channel?.name ?? (typeof m.channel === "string" ? "DM" : "?")), chan: String(typeof m.channel === "string" ? m.channel : m.channel?.id ?? ""), root: String(m.thread_ts ?? /[?&]thread_ts=([\d.]+)/.exec(m.permalink)?.[1] ?? m.ts), url: String(m.permalink),
  text: String(m.text ?? "").slice(0, 500),
}];
/** What people wrote to him, from every search at once. Bots and his own messages are not for him. A message he already
 *  answered is `done`: in a DM any later message of his answers it, in a channel one in the same thread. */
export function slackItems(raws: unknown[], me: string): Item[] {
  const all = raws.flatMap(rows), mine = all.filter((r) => r.uid === me), seen = new Set<string>();
  const answered = (x: Row) => mine.some((m) => m.chan === x.chan && Number(m.ts) > Number(x.ts) && (/^D/.test(x.chan) || /DM/.test(x.where) || m.root === x.root));
  return all.filter((r) => r.uid !== me && !r.bot && !seen.has(r.ts) && !!seen.add(r.ts))
    .map((r): Item => ({ id: `slack-${r.ts}`, source: "slack", who: r.who, where: r.where, url: r.url, at: Number(r.ts), ...(answered(r) ? { done: true } : {}) }));
}
export const parseSlack = (raw: unknown, me: string) => slackItems([raw], me);

/** A Neuronet tool answer as JSON; Atlassian wraps it in an untrusted-content notice, the JSON sits after its "---" line. */
const json = (raw: unknown): any => {
  const t = text(raw), body = t.includes("<<<EXTERNAL_UNTRUSTED_CONTENT>>>") ? t.slice(t.indexOf("\n---\n") + 5) : t;
  try { return JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1)); } catch { return undefined; }
};
/** The crew's Jira mention feed (jira-feed.json): every comment since `since` (seconds) that tags him, by someone else. Built in
 *  code from the raw search and list-comments answers. The search runs oldest first; `cursor` is the update time (seconds) of
 *  the last issue in the unbroken run of issues whose comments were read, so the next poll starts there and every poll moves
 *  forward, whatever was cut short. ponytail: the first 100 comments of an issue. */
export type JiraRow = { id: string; kind: "jira-mention"; who: string; bot: boolean; where: string; title: string; text: string; url: string; at: number };
export function jiraFeed(raws: { action: string; input: any; raw: unknown }[], name: string, jiraUrl: string, since: number) {
  const issues = raws.filter((x) => x.action === "search").flatMap((r) => json(r.raw)?.issues ?? []).filter((i: any) => i?.key)
    .map((i: any) => ({ key: String(i.key), summary: String(i.fields?.summary ?? ""), updated: Date.parse(String(i.fields?.updated)) / 1000 }));
  const read = new Set<string>(), rows: JiraRow[] = [];
  for (const r of raws.filter((x) => x.action === "list-comments")) {
    const key = String(r.input?.issueKey ?? ""), got = json(r.raw);
    if (!key || !Array.isArray(got?.comments)) continue;
    read.add(key);
    for (const c of got.comments) {
      const at = Date.parse(String(c?.created)) / 1000, body = String(c?.body ?? "");
      if (!c?.id || c.author === name || !(at >= since) || !body.includes(`@${name}`)) continue;
      rows.push({ id: `jira-${key}-${c.id}`, kind: "jira-mention", who: String(c.author ?? "?"), bot: false, where: key, title: issues.find((i) => i.key === key)?.summary ?? "",
        text: body.slice(0, 500), url: `${jiraUrl}/browse/${key}?focusedCommentId=${c.id}`, at });
    }
  }
  let cursor: number | undefined;
  for (const i of issues) { if (!read.has(i.key) || !(i.updated > 0)) break; cursor = i.updated; }
  // done: the issues read within 3 minutes of the cursor (the search overlap is at most 2), left out of the next search
  const done = cursor === undefined ? [] : issues.filter((i) => read.has(i.key) && i.updated <= cursor! && i.updated > cursor! - 180).map((i) => i.key);
  return { rows, cursor, done };
}

/** The crew's Алерты feed (local file, read by ~/.local/share/crew src/jarvis.ts): every Slack mention and DM to him, bots
 *  included, with the text and Slack's own bot flag; who counts as a bot beyond that is the crew's call. Parsed here from the
 *  tools' raw answers, so no model decides what is in it. */
export type FeedRow = { id: string; kind: "slack-mention" | "slack-dm"; who: string; bot: boolean; where: string; text: string; url: string; at: number };
export function feedRows(raws: { action: string; raw: unknown }[], me: string): FeedRow[] {
  const seen = new Set<string>();
  return raws.flatMap(({ action, raw }) => rows(raw).map((r) => ({ r, dm: action === "dms_list" })))
    // ponytail: the id stays slack-<ts>, shared with the inbox items and the crew's triage keys; Slack ts carries microseconds,
    // so two channels sharing one is accepted. Repeats are matched on channel and ts.
    .filter(({ r }) => r.uid !== me && !seen.has(`${r.chan}:${r.ts}`) && !!seen.add(`${r.chan}:${r.ts}`))
    .map(({ r, dm }) => ({ id: `slack-${r.ts}`, kind: dm ? "slack-dm" : "slack-mention", who: r.who, bot: r.bot, where: dm ? "DM" : r.where, text: r.text ?? "", url: r.url, at: Number(r.ts) }));
}

const ASKS: Record<string, string> = { mention: "упомянули", assign: "назначили" };
/** `gh api notifications`, only on his own PRs: other people's PRs are not our work, review requests included. */
export function parseGithub(out: string, mine: Set<string>): Item[] {
  let list: any[];
  try { list = JSON.parse(out); } catch { return []; }
  return (Array.isArray(list) ? list : []).flatMap((n): Item[] => {
    const ask = ASKS[n.reason];
    if (!ask || !n.subject?.url) return [];
    const url = String(n.subject.url).replace("https://api.github.com/repos/", "https://github.com/").replace("/pulls/", "/pull/");
    return mine.has(url) ? [{ id: `gh-${n.id}-${n.reason}`, source: "github", who: ask, where: String(n.repository?.name ?? "?"), title: String(n.subject.title ?? ""), url, ...(n.updated_at ? { at: Date.parse(n.updated_at) / 1000 } : {}) }] : [];
  });
}

/** Neuronet mail between sessions and colleagues. The body is untrusted data and stays out. */
export const parseMail = (raw: unknown): Item[] =>
  [...String(text(raw) || raw || "").matchAll(/<message correlation_id="([^"]+)" from_email="([^"]+)" from_harness="([^"]+)"/g)]
    .map((m) => ({ id: `mail-${m[1]}`, source: "mail" as const, who: m[2]!, where: m[3]!, url: ME.neuronet?.web ?? "" }));

const line = (x: Item) => `${ICON[x.source]} ${short(x.title ? `${x.where} ${x.title}` : `${x.who} · ${x.where}`, 30)}`;

export function inboxHome(list: Item[], when: string) {
  const n = (s: Item["source"]) => list.filter((x) => x.source === s).length;
  const counts = (Object.keys(ICON) as Item["source"][]).filter((s) => n(s)).map((s) => `${ICON[s]} ${n(s)}`).join(" · ");
  const head = list.length ? `📥 <b>Входящие: ${list.length}</b>\n${counts}\n\nНажми: там кто, где и кнопки.` : "📥 <b>Входящие: 0</b>\nНичего не ждёт.";
  const rows: Btn[][] = list.slice(0, 20).map((x) => [{ label: line(x), data: `i:open:${x.id}` }]);
  return { text: `${head}\n\n<i>Обновлено ${when}</i>`, rows, key: head + JSON.stringify(rows) };
}

export function inboxCard(x: Item) {
  return {
    text: [`${ICON[x.source]} <b>${NAME[x.source]}</b>`, esc(`${x.who} · ${x.where}`), ...(x.title ? [esc(short(x.title, 200))] : []), "", "<b>▶️ Разобрать: агент прочитает и предложит ответ.</b>"].join("\n"),
    rows: [
      [{ label: "▶️ Разобрать", data: `i:go:${x.id}`, style: "success" }] as Btn[],
      [{ label: "🌐 Открыть", url: x.url }, { label: "🚫 Убрать", data: `i:skip:${x.id}` }] as Btn[],
      [{ label: "⬅️ Назад", data: "i:home" }] as Btn[],
    ],
  };
}

/** The job for the agent: a link and a kind, the text it reads itself, as data. */
export const inboxJob = (x: Item) => `Разбери входящее. Источник: ${NAME[x.source]}. От кого: ${x.who}. Где: ${x.where}. Ссылка: ${x.url}.`;

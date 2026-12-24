// Buttons that wait for a press. No timeouts: a card waits until pressed or cancelled.
import { md, type Button, type Tg } from "./tg";

type Card = { id: string; thread?: number; home?: number; question: boolean; msg: number; text: string; labels: string[]; done: (v: string | null) => void; desktop: boolean; md: boolean; key?: string };
export type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };
export type Where = { home?: number; link?: string; sent?: (msg: number) => void; key?: string }; // sent: the card is up, this is its message. key: whose card it is (a chat's session id)
const YES = "✅ Разрешить", NO = "⛔ Запретить";

export function cards(tg: Tg, chat: () => number) {
  const open = new Map<string, Card>();
  let n = 0;
  const seed = Date.now().toString(36).slice(-4); // a card from before a restart never matches

  async function close(c: Card, value: string | null, note: string) {
    open.delete(c.id);
    c.done(value);
    if (value === null && c.key) return void (await tg.call("deleteMessage", { chat_id: chat(), message_id: c.msg }).catch(() => {})); // he answered in the app: no dead card stays
    const text = `${c.text}\n\n→ ${note}`.slice(0, 4096);
    await tg.call("editMessageText", { chat_id: chat(), message_id: c.msg, ...(c.md ? { text: md(text), parse_mode: "HTML" } : { text }) }).catch(() => {});
  }

  /** home: the topic of the session that waits; the card itself may stand in Вопросы. link: a way back to that topic. */
  async function pick(thread: number | undefined, text: string, labels: string[], o: Where & { question?: boolean; desktop?: boolean } = {}) {
    const id = `${seed}${(++n).toString(36)}`;
    const rows: Button[][] = labels.map((label, i) => [{ label: label.slice(0, 60), data: `c:${id}:${i}` }]);
    if (o.link) rows.push([{ label: "💬 Тема", url: o.link }]);
    const m = await tg.send(thread, text, rows, { md: !!o.question });
    o.sent?.(m.message_id);
    return new Promise<string | null>((done) =>
      open.set(id, { id, thread, home: o.home ?? thread, question: !!o.question, msg: m.message_id, text: text.slice(-3500), labels, done, desktop: !!o.desktop, md: !!o.question, key: o.key }));
  }

  /** Every question in turn. null means the wait was cancelled. */
  async function ask(thread: number | undefined, questions: Question[], from = "", desktop = false, o: Where = {}) {
    const answers: Record<string, string> = {};
    for (const q of questions) {
      const opts = q.options.map((o) => (o.description ? `▫️ ${o.label}: ${o.description}` : "")).filter(Boolean).join("\n");
      const hint = q.multiSelect ? "✍️ Несколько вариантов напиши текстом." : "✍️ Или напиши свой вариант.";
      const a = await pick(thread, [`${from}❓ ${q.question}`, opts, hint].filter(Boolean).join("\n\n"), q.options.map((x) => x.label), { question: true, desktop, ...o });
      if (a === null) return null;
      answers[q.question] = a;
    }
    return answers;
  }

  /** yes only on ✅. His text instead of a press is a no with his words: the agent reads them and goes on. */
  async function approve(thread: number | undefined, text: string, o: Where & { desktop?: boolean } = {}): Promise<{ yes: boolean; said?: string }> {
    const a = await pick(thread, `🛡 ${text}`, [YES, NO], o);
    return { yes: a === YES, ...(a !== null && a !== YES && a !== NO ? { said: a } : {}) };
  }

  /** True when the press belonged to an open card. Stale cards get a note. */
  async function press(cb: { id: string; data?: string }) {
    const [, id, i] = (cb.data ?? "").split(":");
    const c = open.get(id!);
    await tg.call("answerCallbackQuery", { callback_query_id: cb.id, ...(c ? {} : { text: "Карточка устарела" }) }).catch(() => {});
    if (c) await close(c, c.labels[Number(i)]!, c.labels[Number(i)]!);
  }

  /** Text answers the card it replies to, else the oldest one waiting. A card waits in its own topic and in the topic of the session behind it. */
  function reply(thread: number | undefined, text: string, to?: number) {
    const waiting = [...open.values()].filter((x) => x.thread === thread || x.home === thread);
    const c = to === undefined ? waiting[0] : waiting.find((x) => x.msg === to);
    if (c) void close(c, text, text);
    return !!c;
  }

  const cancel = (which: (c: Card) => boolean = () => true) =>
    Promise.all([...open.values()].filter(which).map((c) => close(c, null, "отменено")));

  return { ask, approve, press, reply, cancel, count: () => open.size, waits: (thread?: number) => [...open.values()].some((c) => c.home === thread), cancelDesktop: () => cancel((c) => c.desktop), cancelThread: (t?: number) => cancel((c) => c.home === t) };
}
export type Cards = ReturnType<typeof cards>;

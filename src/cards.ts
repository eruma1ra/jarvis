// Buttons that wait for a press. No timeouts: a card waits until pressed or cancelled.
import { md, type Button, type Tg } from "./tg";

type Card = { id: string; thread?: number; question: boolean; msg: number; text: string; labels: string[]; done: (v: string | null) => void; desktop: boolean; md: boolean };
export type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };

export function cards(tg: Tg, chat: () => number) {
  const open = new Map<string, Card>();
  let n = 0;
  const seed = Date.now().toString(36).slice(-4); // a card from before a restart never matches

  async function close(c: Card, value: string | null, note: string) {
    open.delete(c.id);
    c.done(value);
    const text = `${c.text}\n\n→ ${note}`.slice(0, 4096);
    await tg.call("editMessageText", { chat_id: chat(), message_id: c.msg, ...(c.md ? { text: md(text), parse_mode: "HTML" } : { text }) }).catch(() => {});
  }

  async function pick(thread: number | undefined, text: string, labels: string[], o: { question?: boolean; desktop?: boolean } = {}) {
    const id = `${seed}${(++n).toString(36)}`;
    const rows: Button[][] = labels.map((label, i) => [{ label: label.slice(0, 60), data: `c:${id}:${i}` }]);
    const m = await tg.send(thread, text, rows, { md: !!o.question });
    return new Promise<string | null>((done) =>
      open.set(id, { id, thread, question: !!o.question, msg: m.message_id, text: text.slice(-3500), labels, done, desktop: !!o.desktop, md: !!o.question }));
  }

  /** Every question in turn. null means the wait was cancelled. */
  async function ask(thread: number | undefined, questions: Question[], from = "", desktop = false) {
    const answers: Record<string, string> = {};
    for (const q of questions) {
      const opts = q.options.map((o) => (o.description ? `▫️ ${o.label}: ${o.description}` : "")).filter(Boolean).join("\n");
      const hint = q.multiSelect ? "✍️ Несколько вариантов напиши текстом." : "✍️ Или напиши свой вариант.";
      const a = await pick(thread, [`${from}❓ ${q.question}`, opts, hint].filter(Boolean).join("\n\n"), q.options.map((o) => o.label), { question: true, desktop });
      if (a === null) return null;
      answers[q.question] = a;
    }
    return answers;
  }

  const approve = async (thread: number | undefined, text: string) => (await pick(thread, `🛡 ${text}`, ["✅ Разрешить", "⛔ Запретить"])) === "✅ Разрешить";

  /** True when the press belonged to an open card. Stale cards get a note. */
  async function press(cb: { id: string; data?: string }) {
    const [, id, i] = (cb.data ?? "").split(":");
    const c = open.get(id!);
    await tg.call("answerCallbackQuery", { callback_query_id: cb.id, ...(c ? {} : { text: "Карточка устарела" }) }).catch(() => {});
    if (c) await close(c, c.labels[Number(i)]!, c.labels[Number(i)]!);
  }

  /** A text reply in a topic answers the oldest waiting question there. */
  function reply(thread: number | undefined, text: string) {
    const c = [...open.values()].find((x) => x.question && x.thread === thread);
    if (c) void close(c, text, text);
    return !!c;
  }

  const cancel = (which: (c: Card) => boolean = () => true) =>
    Promise.all([...open.values()].filter(which).map((c) => close(c, null, "отменено")));

  return { ask, approve, press, reply, cancel, count: () => open.size, cancelDesktop: () => cancel((c) => c.desktop), cancelThread: (t?: number) => cancel((c) => c.thread === t) };
}
export type Cards = ReturnType<typeof cards>;

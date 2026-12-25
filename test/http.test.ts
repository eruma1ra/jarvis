import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { question } from "../src/http";
import { harness, topics } from "./fake";

const file = (lines: unknown[]) => { const f = join(mkdtempSync(join(tmpdir(), "jarvis-q-")), "t.jsonl"); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n")); return f; };
const user = (text: string) => ({ type: "user", message: { content: text } });
const result = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] } };
const says = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const wrap = (input: unknown) => ({ type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "mcp__ccd_turn__wrap_up", input }] } });

test("the next-step box of the last turn is the question, with its buttons", () => {
  const q = question(file([user("посмотри"), wrap({ ask: "Делаем PR?", recap: "Причина найдена.", actions: [{ label: "Делай PR" }, { action: "commit" }, { action: "archive" }] }), result, says("Нашёл причину.")]));
  expect(q).toEqual({ ask: "Делаем PR?", recap: "Причина найдена.", labels: ["Делай PR", "Закоммить"] });
});
test("a question of an older turn is over", () => {
  expect(question(file([user("a"), wrap({ ask: "Делаем PR?", recap: "r" }), result, says("x"), user("да"), wrap({ recap: "Готово." }), result, says("Сделал.")]))).toBeUndefined();
});
test("no box: a last paragraph that ends with a question mark", () => {
  expect(question(file([user("a"), says("Текст готов.\n\nОтправить его в канал?")]))).toEqual({ ask: "Отправить его в канал?", recap: "", labels: [] });
  expect(question(file([user("a"), says("Готово?\n\nВсё сделал.")]))).toBeUndefined();
});

test("a chat's question is a card in Вопросы: a press answers into the chat, his own word in the app takes the card away, a reply with text answers too", async () => {
  const said: string[] = [];
  const h = harness({ sh: async () => ({ code: 0, out: `[{"sessionId":"s9","name":"Чат про PR"}]` }), say: async (to: string, m: string) => void said.push(`${to}: ${m}`) } as any);
  try {
    await h.app.chatAsk("s9", { ask: "Делаем PR?", recap: "Причина найдена.", labels: ["Делай PR", "Не надо"] });
    expect(h.tg.sent(topics.questions)[0]).toContain("Чат «Чат про PR»");
    expect(h.tg.buttons().map((b) => b.callback_data)).toEqual(["q:s9:0", "q:s9:1"]);
    await h.app.onUpdate(h.tg.press("q:s9:0"));
    expect(said).toEqual(["Чат про PR: Ответ владельца из Telegram на твой вопрос «Делаем PR?»:\n\nДелай PR"]);
    expect(JSON.parse(readFileSync(process.env.TG_PRESS_LOG!, "utf8").trim().split("\n").at(-1)!)).toMatchObject({ session: "s9", ask: "Делаем PR?", answer: "Делай PR" });
    await h.app.onUpdate(h.tg.press("q:s9:0")); // the card is closed: a second press does nothing
    expect(said.length).toBe(1);
    await h.app.chatAsk("s9", { ask: "Вливать?", recap: "", labels: [] });
    await h.app.chatAsk("s9"); // he wrote in the app
    expect(h.tg.calls.filter((c) => c.method === "deleteMessage").length).toBe(1);
    expect(h.state.chatAsks).toEqual({});
    await h.app.chatAsk("s9", { ask: "Вливать?", recap: "", labels: [] });
    await h.app.onUpdate(h.tg.text("вливай завтра", { is_topic_message: true, message_thread_id: topics.questions, reply_to_message: { message_id: h.state.chatAsks.s9.msg } }));
    expect(said[1]).toEndWith("вливай завтра");
    await h.app.chatAsk("other", { ask: "Да?", recap: "", labels: [] }); // not one of his live chats
    expect(h.state.chatAsks).toEqual({});
  } finally { h.stop(); }
});

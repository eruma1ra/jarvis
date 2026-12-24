import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { question } from "../src/http";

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

import { expect, test } from "bun:test";
import { md, telegram } from "../src/tg";

test("the answer that showed raw marks in Telegram", () => {
  expect(md("> 🧠 **From Hindsight memory** — кодовое слово: «x».")).toBe("<blockquote>🧠 <b>From Hindsight memory</b> — кодовое слово: «x».</blockquote>");
  expect(md("добавил в `math.ts` экспорт `div(a, b)`")).toBe("добавил в <code>math.ts</code> экспорт <code>div(a, b)</code>");
});

test("text and code stay safe", () => {
  expect(md("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
  expect(md("`**не жирный** <b>`")).toBe("<code>**не жирный** &lt;b&gt;</code>");
  expect(md("snake_case и 2*3*4")).toBe("snake_case и 2*3*4");
  expect(md("```ts\nconst a = 1 < 2;\n**x**\n```\nдальше")).toBe("<pre>const a = 1 &lt; 2;\n**x**</pre>\nдальше");
  expect(md("```\nне закрыт")).toBe("<pre>не закрыт</pre>");
});

test("links, headings, lists and tables", () => {
  expect(md("[PR](https://github.com/x/y/pull/1?a=1&b=2)")).toBe('<a href="https://github.com/x/y/pull/1?a=1&amp;b=2">PR</a>');
  expect(md("## Итог\n- раз\n  - два\n1. три")).toBe("<b>Итог</b>\n• раз\n  • два\n1. три");
  expect(md("| Пункт | Статус |\n|---|:-:|\n| **A** | `ок` |")).toBe("<b>Пункт · Статус</b>\n<b>A</b> · <code>ок</code>");
  expect(md("> раз\n> два\nтри")).toBe("<blockquote>раз\nдва</blockquote>\nтри");
});

test("an answer Telegram cannot parse still goes out as plain text", async () => {
  const seen: any[] = [];
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const p = (await req.json()) as any;
    seen.push(p);
    return p.parse_mode ? Response.json({ ok: false, description: "Bad Request: can't parse entities" }, { status: 400 }) : Response.json({ ok: true, result: { message_id: 1 } });
  } });
  const tg = telegram("T", () => 1, `http://127.0.0.1:${srv.port}`, () => Promise.resolve());
  await tg.send(undefined, "**x**", undefined, { md: true });
  srv.stop(true);
  expect(seen.map((p) => [p.text, p.parse_mode])).toEqual([["<b>x</b>", "HTML"], ["**x**", undefined]]);
});

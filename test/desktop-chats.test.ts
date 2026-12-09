import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTabs, tail } from "../src/desktop-chats";

test("open tabs: session tabs of every window, once each", () => {
  const app = mkdtempSync(join(tmpdir(), "nn-"));
  const tabs = [{ type: "session", sessionId: "ses_a" }, { type: "settings" }, { type: "session", sessionId: "ses_b" }];
  writeFileSync(join(app, "neuronet.window.x.dat"), JSON.stringify({ tabs: JSON.stringify(tabs) }));
  writeFileSync(join(app, "neuronet.window.y.dat"), JSON.stringify({ tabs: JSON.stringify([{ type: "session", sessionId: "ses_a" }]) }));
  expect(openTabs(app)).toEqual(["ses_a", "ses_b"]);
});

test("tail: his last words and the chat's last answer", () => {
  const ev = (type: string, data: object) => ({ type, data: { timestamp: 5, ...data } });
  const t = tail(JSON.stringify({ session: { title: "Чат" }, events: [
    ev("session.next.prompted", { prompt: { text: "первое" } }), ev("session.next.text.ended", { text: "ответ 1" }),
    ev("session.next.prompted", { prompt: { text: "второе" } }), ev("session.next.text.ended", { text: " " }), ev("session.next.text.ended", { text: "ответ 2" }),
  ] }));
  expect(t).toEqual({ title: "Чат", user: "второе", answer: "ответ 2", at: 5 });
});

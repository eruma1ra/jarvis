import { expect, test } from "bun:test";
import { digest, newGraph, parseFixes, read, worthALook } from "../src/reflect";

const at = (min: number) => new Date(Date.UTC(2026, 10, 7, 0, min)).toISOString();
const call = (id: string, name: string, min = 1) => JSON.stringify({ type: "assistant", timestamp: at(min), message: { content: [{ type: "tool_use", id, name, input: {} }] } });
const back = (id: string, text: string, is_error = true, min = 2) => JSON.stringify({ type: "user", timestamp: at(min), message: { content: [{ type: "tool_result", tool_use_id: id, is_error, content: text }] } });
const him = (text: string, min = 0) => JSON.stringify({ type: "user", timestamp: at(min), message: { content: text } });

test("a transcript becomes a graph: tools, outcomes, his corrections, and only what is new", () => {
  const g = newGraph();
  read(g, "PR", [
    him("старое", -30), him("разбери PR"), him("нет, не то, смотри 974"), him("Служба перезапустилась посреди работы."),
    call("a", "Bash"), back("a", "ok", false), call("b", "Bash"), back("b", "PreToolUse:Bash hook error: Свою службу token=abc123 не меняет."),
    call("c", "mcp__neuronet__neuronet_github"), back("c", "ECONNRESET: closed"), call("d", "AskUserQuestion"), back("d", "ok", false),
  ], Date.UTC(2026, 10, 7, 0, 0));
  expect(g.agents.PR).toEqual({ turns: 2, asks: 1, tools: { Bash: { ok: 1, error: 0, stopped: 1 }, neuronet_github: { ok: 0, error: 1, stopped: 0 }, AskUserQuestion: { ok: 1, error: 0, stopped: 0 } } });
  expect(g.samples).toEqual(["PR · Bash · стоп: Свою службу <secret> не меняет."]);
  expect(g.corrections).toEqual(["PR: нет, не то, смотри 974"]);
  expect(worthALook(g)).toBe(true);
  expect(digest(g)).toContain("Bash ok 1, стоп 1");
});

test("a clean half-day needs no model", () => {
  const g = newGraph();
  read(g, "Инфра", [him("разбери"), call("a", "Read"), back("a", "ok", false), call("b", "Bash"), back("b", "socket connection was closed")], 0);
  expect(worthALook(g)).toBe(false);
  read(g, "Спит", [], 0);
  expect(g.agents["Спит"]).toBeUndefined();
});

test("a broken answer is no proposal, and there are never more than three", () => {
  expect(parseFixes("не знаю")).toEqual([]);
  expect(parseFixes("[{}]")).toEqual([]);
  const one = { agent: "PR", problem: "p", fix: "f", file: "brief/worker.md" };
  expect(parseFixes(`вот: ${JSON.stringify([one, one, one, one])}`).length).toBe(3);
});

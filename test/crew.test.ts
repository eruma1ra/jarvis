import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { crew, CREW, crewSlots, crewWord } from "../src/crew";

// crew.ts resolves its switch files on every call: a fresh CREW_CONFIG_DIR per test (the preload already keeps them off the real one)
const before = process.env.CREW_CONFIG_DIR;
beforeEach(() => { process.env.CREW_CONFIG_DIR = mkdtempSync(`${tmpdir()}/crew-cfg-`); });
afterEach(() => { process.env.CREW_CONFIG_DIR = before; });

test("/crew parses a sub-command and free text", () => {
  expect(CREW.exec("/crew add look into the flaky shard")?.slice(1, 3)).toEqual(["add", "look into the flaky shard"]);
  expect(CREW.exec("/crew")?.[1]).toBeUndefined();
});

test("on writes the switch and starts the crew at once; off pauses it and writes the stop", async () => {
  const calls: string[][] = [];
  const sh = async (c: string[]) => { calls.push(c); return { code: 0, out: "" }; };
  expect(await crew(sh, "on")).toContain("работает");
  expect(existsSync(`${process.env.CREW_CONFIG_DIR}/on`)).toBe(true);
  expect(calls[0]!.slice(0, 4)).toEqual(["t3", "workflow", "start", "crew-shift"]);
  expect(await crew(sh, "off")).toContain("на паузе");
  expect(existsSync(`${process.env.CREW_CONFIG_DIR}/on`)).toBe(false);
  expect(existsSync(`${process.env.CREW_CONFIG_DIR}/stop`)).toBe(true);
  expect(calls).toHaveLength(1);
  await crew(sh, "on"); // a quick resume clears the stop, so a run still finishing keeps going
  expect(existsSync(`${process.env.CREW_CONFIG_DIR}/stop`)).toBe(false);
});

test("stop only writes the stop file the crew checks; it needs no T3 call", async () => {
  const calls: string[][] = [];
  expect(await crew(async (c) => { calls.push(c); return { code: 0, out: "" }; }, "stop")).toContain("Остановится");
  expect(existsSync(`${process.env.CREW_CONFIG_DIR}/stop`)).toBe(true);
  expect(calls).toEqual([]);
});

test("a failed keep-alive start is retried on the next tick", async () => {
  await crew(async () => ({ code: 0, out: "" }), "on");
  const state: { crewDay?: string } = {};
  let code = 1;
  const sh = async () => ({ code, out: "T3 down" });
  await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-17T11:05:00Z"));
  expect(state.crewDay).toBeUndefined();
  code = 0;
  await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-17T11:20:00Z"));
  expect(state.crewDay).toBe("2026-12-17 22:1");
});

test("a failing crew CLI shows as unavailable, not as counts", async () => {
  const sh = async (c: string[]) => ({ code: c[0] === "bun" ? 1 : 0, out: c[0] === "bun" ? "error: Module not found" : "" });
  expect(await crew(sh, "status")).toContain("Бригада недоступна");
});

test("stop never throws, even when the crew dir is a file", async () => {
  const { writeFileSync } = await import("node:fs");
  const file = `${process.env.CREW_CONFIG_DIR}/not-a-dir`;
  writeFileSync(file, "");
  process.env.CREW_CONFIG_DIR = file;
  const { stopShifts } = await import("../src/crew");
  expect(stopShifts()).toContain("Не смог");
});

test("status says T3 is down instead of showing an empty list", async () => {
  const sh = async (c: string[]) => ({ code: c[0] === "t3" ? 1 : 0, out: c[0] === "t3" ? "connection refused" : "" });
  expect(await crew(sh, "status")).toContain("Бригада недоступна");
});

test("a message in the crew topic: keys and /crew are actions, any other text is a task", () => {
  expect(crewWord("▶️ Работает")).toEqual(["on", ""]);
  expect(crewWord("⏸ Пауза")).toEqual(["off", ""]);
  expect(crewWord("🌙 Ночь сейчас")).toEqual(["on", ""]); // an old key still on the phone
  expect(crewWord("/crew status")).toEqual(["status", ""]);
  expect(crewWord("/prs")).toEqual(["help", ""]);
  expect(crewWord("  разберись, почему падает шард 3 ")).toEqual(["add", "разберись, почему падает шард 3"]);
});

test("one keep-alive a quarter hour round the clock, a morning and an evening digest once each", async () => {
  await crew(async () => ({ code: 0, out: "" }), "on");
  const calls: string[][] = [];
  const sh = async (c: string[]) => { calls.push(c); return { code: 0, out: c.includes("digest") ? `digest ${c.at(-2)}` : "" }; };
  const state = {};
  const at = (h: string) => new Date(`2026-12-17T${h}Z`); // Sydney is UTC+11
  const tick = async (d: Date) => { const ls = await crewSlots(sh, "Australia/Sydney", state, d); for (const l of ls) l.sent?.(); return ls.map((l) => l.text); };
  expect(await tick(at("15:30:00"))).toEqual([]); // 02:30: keep-alive only, no digest
  expect(await tick(at("22:15:00"))).toEqual([`digest @${Date.parse("2026-12-16T22:15:00Z")}`]); // 09:15 Dec 18: no digest yet, so the last day
  expect(await tick(at("22:20:00"))).toEqual([]); // same quarter: no second keep-alive, no second digest
  await tick(at("23:05:00")); // 10:05
  expect(calls.filter((c) => c[0] === "t3").map((c) => c.at(-1))).toEqual(["work-2026-12-18-2-2", "work-2026-12-18-9-1", "work-2026-12-18-10-0"]);
  expect(await tick(new Date("2026-12-18T10:30:00Z"))).toEqual([`digest @${Date.parse("2026-12-17T22:15:00Z")}`]); // 21:30: everything since the morning one
  await crew(async () => ({ code: 0, out: "" }), "off");
  expect(await crewSlots(sh, "Australia/Sydney", {}, new Date("2026-12-19T00:05:00Z"))).toEqual([]); // paused: nothing at all
});

test("a digest whose post failed is offered again on the next tick", async () => {
  await crew(async () => ({ code: 0, out: "" }), "on");
  const sh = async (c: string[]) => ({ code: 0, out: c.includes("digest") ? "утро" : "" });
  const state: { crewMorning?: string } = {};
  const first = await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-17T22:15:00Z"));
  expect(first.map((l) => l.text)).toEqual(["утро"]); // not sent: the post failed
  const again = await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-17T22:30:00Z"));
  expect(again.map((l) => l.text)).toEqual(["утро"]);
  again[0]!.sent!();
  expect(state.crewMorning).toBe("2026-12-18");
  expect(await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-17T22:45:00Z"))).toEqual([]);
});

test("an evening digest missed before 22:00 still goes out late, and the next one starts where it ended", async () => {
  await crew(async () => ({ code: 0, out: "" }), "on");
  const spans: string[] = [];
  const sh = async (c: string[]) => { if (c.includes("digest")) spans.push(c.at(-2)!); return { code: 0, out: c.includes("digest") ? "отчёт" : "" }; };
  const state = { crewMorning: "2026-12-18", crewDigestAt: Date.parse("2026-12-17T22:00:00Z") }; // morning went out at 09:00
  const late = await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-18T11:30:00Z")); // 22:30: Mac slept through 21:00
  expect(late.map((l) => l.text)).toContain("отчёт");
  late.find((l) => l.text === "отчёт")!.sent!();
  expect(spans).toEqual([`@${Date.parse("2026-12-17T22:00:00Z")}`]);
  await crewSlots(sh, "Australia/Sydney", state, new Date("2026-12-18T21:00:00Z")); // 08:00 Dec 19
  expect(spans.at(-1)).toBe(`@${Date.parse("2026-12-18T11:30:00Z")}`); // from 22:30, not from a fixed 22:00
});

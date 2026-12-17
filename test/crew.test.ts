import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { crew, CREW, shiftSlot } from "../src/crew";

// crew.ts resolves its switch files on every call: a fresh CREW_CONFIG_DIR per test (the preload already keeps them off the real one)
const before = process.env.CREW_CONFIG_DIR;
beforeEach(() => { process.env.CREW_CONFIG_DIR = mkdtempSync(`${tmpdir()}/crew-cfg-`); });
afterEach(() => { process.env.CREW_CONFIG_DIR = before; });

test("/crew parses a sub-command and free text", () => {
  expect(CREW.exec("/crew add look into the flaky shard")?.slice(1, 3)).toEqual(["add", "look into the flaky shard"]);
  expect(CREW.exec("/crew")?.[1]).toBeUndefined();
});

test("shift starts once a day at the hour, only while on", async () => {
  const calls: string[][] = [];
  const sh = async (c: string[]) => { calls.push(c); return { code: 0, out: "" }; };
  const state: { crewShift?: string } = {};
  const at = (iso: string) => new Date(iso);
  expect(await shiftSlot(sh, "Australia/Sydney", state, at("2026-12-17T11:30:00Z"))).toBeUndefined(); // off
  expect(await crew(sh, "start")).toContain("выключена");
  await crew(sh, "on");
  expect(await shiftSlot(sh, "Australia/Sydney", state, at("2026-12-17T10:30:00Z"))).toBeUndefined(); // 21:30 Sydney
  expect(await shiftSlot(sh, "Australia/Sydney", state, at("2026-12-17T11:05:00Z"))).toContain("по расписанию"); // 22:05
  expect(await shiftSlot(sh, "Australia/Sydney", state, at("2026-12-17T12:05:00Z"))).toBeUndefined(); // same night
  expect(calls.filter((c) => c[0] === "t3")).toHaveLength(1);
  expect(calls.find((c) => c[0] === "t3")!.slice(0, 4)).toEqual(["t3", "workflow", "start", "crew-shift"]);
  expect(calls.find((c) => c[0] === "t3")!.at(-1)).toBe("shift-2026-12-17"); // stable key: a retry cannot double-start
  await crew(sh, "off");
  expect(await shiftSlot(sh, "Australia/Sydney", {}, at("2026-12-18T11:05:00Z"))).toBeUndefined();
});

test("stop only writes the stop file the crew checks; it needs no T3 call", async () => {
  const calls: string[][] = [];
  expect(await crew(async (c) => { calls.push(c); return { code: 0, out: "" }; }, "stop")).toContain("остановится");
  expect(existsSync(`${process.env.CREW_CONFIG_DIR}/stop`)).toBe(true);
  expect(calls).toEqual([]);
});

test("a failed scheduled start is retried on the next tick", async () => {
  await crew(async () => ({ code: 0, out: "" }), "on");
  const state: { crewShift?: string } = {};
  let code = 1;
  const sh = async () => ({ code, out: "T3 down" });
  expect(await shiftSlot(sh, "Australia/Sydney", state, new Date("2026-12-17T11:05:00Z"))).toBeUndefined();
  expect(state.crewShift).toBeUndefined();
  code = 0;
  expect(await shiftSlot(sh, "Australia/Sydney", state, new Date("2026-12-17T11:20:00Z"))).toContain("по расписанию");
  expect(state.crewShift).toBe("2026-12-17");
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

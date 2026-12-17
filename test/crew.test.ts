import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { crew, CREW, shiftSlot } from "../src/crew";

// crew.ts resolves its switch file under HOME on every call: point HOME at a temp dir for each test, then restore it
const realHome = process.env.HOME;
beforeEach(() => { process.env.HOME = mkdtempSync(`${tmpdir()}/crew-home-`); });
afterEach(() => { process.env.HOME = realHome; });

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
  expect(await shiftSlot(sh, "Australia/Sydney", state, at("2026-12-17T11:05:00Z"))).toContain("Смена запущена"); // 22:05
  expect(await shiftSlot(sh, "Australia/Sydney", state, at("2026-12-17T12:05:00Z"))).toBeUndefined(); // same night
  expect(calls.filter((c) => c[0] === "t3")).toHaveLength(1);
  expect(calls.find((c) => c[0] === "t3")!.slice(0, 4)).toEqual(["t3", "workflow", "start", "crew-shift"]);
  await crew(sh, "off");
  expect(await shiftSlot(sh, "Australia/Sydney", {}, at("2026-12-18T11:05:00Z"))).toBeUndefined();
});

test("stop cancels live crew runs before restarting T3", async () => {
  const calls: string[][] = [];
  const list = [
    "aaaa1111aaaa1111aaaa1111aaaa1111  running    crew-shift  Смена",
    "bbbb2222bbbb2222bbbb2222bbbb2222  completed  crew-run    done",
    "cccc3333cccc3333cccc3333cccc3333  paused     crew-run    stuck",
    "dddd4444dddd4444dddd4444dddd4444  running    other       not ours",
  ].join("\n");
  const sh = async (c: string[]) => { calls.push(c); return { code: 0, out: c[2] === "list" ? list : "" }; };
  expect(await crew(sh, "stop")).toContain("отменено запусков 2");
  const t3 = calls.filter((c) => c[0] === "t3").map((c) => c.slice(1).join(" "));
  expect(t3).toEqual(["workflow list", "workflow cancel aaaa1111aaaa1111aaaa1111aaaa1111", "workflow cancel cccc3333cccc3333cccc3333cccc3333", "service restart"]);
});

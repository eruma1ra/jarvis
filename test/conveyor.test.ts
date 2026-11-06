import { expect, test } from "bun:test";
import { decide, tick, type Pr } from "../src/conveyor";

const pr = (o: Partial<Pr> = {}): Pr => ({
  url: "https://github.com/xsolla/ai-task-factory/pull/1", repo: "xsolla/ai-task-factory", number: 1, title: "t", isDraft: false,
  isInMergeQueue: false, mergeable: "MERGEABLE", ci: "SUCCESS", reviewDecision: null, baseRefName: "main", head: "abc",
  state: "clean", rounds: 1, busy: null, jobFailed: false, ...o,
});
const facts = { id: "PR_1", sensitive: false, needsHuman: false };
const kinds = (p: Pr, f?: typeof facts) => decide(p, f).map((a) => (a.do === "card" ? `card:${a.kind}` : a.do === "worker" ? `worker:${a.kind}` : a.do));
const NN = { repo: "xsolla/neuronet" };

test("decide table", () => {
  const table: [Partial<Pr>, typeof facts | undefined, string[]][] = [
    [{ isInMergeQueue: true }, facts, []],
    [{ state: "running" }, facts, []],
    [{ state: "fixq" }, facts, []],
    [{ busy: "другая сессия" }, facts, []],
    [{ state: "none" }, undefined, ["reviews"]],
    [{ state: "stale", repo: "xsolla/mini-apps" }, undefined, ["reviews"]],
    [{ state: "none", ...NN }, undefined, ["card:review"]],
    [{ state: "findings", ...NN }, undefined, ["card:review"]],
    [{ state: "findings" }, undefined, ["reviews"]],
    [{ state: "findings", jobFailed: true }, undefined, ["worker:fix"]],
    [{ state: "clean", mergeable: "CONFLICTING" }, undefined, ["worker:conflict"]],
    [{ state: "clean", ci: "FAILURE" }, undefined, ["worker:ci"]],
    [{ state: "clean", ci: "PENDING" }, undefined, []],
    [{ state: "clean", ci: null }, undefined, []],
    [{ state: "clean", mergeable: "UNKNOWN" }, undefined, []],
    [{ state: "error" }, undefined, ["card:error"]],
    [{ state: "ask" }, undefined, ["card:ask"]],
    [{ ...NN }, undefined, []], // no facts, no queue
    [{ ...NN }, facts, ["enqueue"]],
    [{ ...NN }, { ...facts, sensitive: true }, ["card:sensitive"]],
    [{ ...NN }, { ...facts, needsHuman: true }, ["card:human"]],
    [{ ...NN, isDraft: true }, facts, ["card:draft"]],
    [{}, facts, ["card:approve"]],
    [{ reviewDecision: "APPROVED" }, facts, ["enqueue"]],
    [{ repo: "xsolla/neuronet-automations" }, facts, ["card:report"]],
    [{ repo: "xsolla/mini-apps" }, facts, ["card:report"]],
    [{ repo: "xsolla/other" }, facts, ["card:ready"]],
    [{ paperclip: true, state: "none" }, undefined, []],
    [{ paperclip: true, state: "findings" }, undefined, []],
    [{ paperclip: true, ci: "FAILURE" }, undefined, []],
    [{ paperclip: true, isDraft: true }, facts, ["card:draft"]],
    [{ rounds: 6, state: "none" }, undefined, ["card:rounds", "reviews"]],
    [{ rounds: 6, ...NN }, facts, ["card:rounds", "enqueue"]],
  ];
  for (const [o, f, want] of table) expect([o, kinds(pr(o), f)]).toEqual([o, want]);
});

test("tick: one card per head, a new head resets, closed PR is reported", async () => {
  const hits: string[] = [];
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (r) => {
    const u = new URL(r.url);
    if (u.pathname === "/reviews/state.json") return Response.json({ prs: list });
    hits.push(`${u.pathname} ${await r.text()}`);
    return Response.json({ ok: true });
  } });
  let list: Pr[] = [pr({ state: "none", ...NN, url: "u1" }), pr({ state: "none", url: "u2" })];
  const cards: string[] = [], reports: string[] = [];
  const d = {
    paperclip: `http://127.0.0.1:${srv.port}`, seen: {}, known: {}, log() {},
    sh: async (c: string[]) => ({ code: 0, out: c.includes("state") ? "MERGED\n" : "{}" }),
    card: async (t: string) => cards.push(t), report: async (t: string) => reports.push(t), worker: async () => {},
  };
  await tick(d); await tick(d);
  expect(cards.length).toBe(1);
  expect(hits).toEqual([`/reviews/one {"urls":["u2"]}`]);
  list = [pr({ state: "none", ...NN, url: "u1", head: "def" })];
  await tick(d);
  expect(cards.length).toBe(2);
  expect(reports[0]).toContain("Влит");
  srv.stop(true);
});

test("tick: facts failure never queues", async () => {
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ prs: [pr(NN)] }) });
  const calls: string[][] = [];
  await tick({
    paperclip: `http://127.0.0.1:${srv.port}`, seen: {}, known: {}, log() {},
    sh: async (c) => { calls.push(c); return { code: 1, out: "boom" }; },
    card: async () => {}, report: async () => {}, worker: async () => {},
  });
  expect(calls.some((c) => c.includes("graphql"))).toBe(false);
  srv.stop(true);
});

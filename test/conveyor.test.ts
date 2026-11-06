import { expect, test } from "bun:test";
import { board, bucket, decide, tick, type Pr } from "../src/conveyor";

const pr = (o: Partial<Pr> = {}): Pr => ({
  url: "https://github.com/xsolla/ai-task-factory/pull/1", repo: "xsolla/ai-task-factory", number: 1, title: "t", isDraft: false,
  isInMergeQueue: false, mergeable: "MERGEABLE", ci: "SUCCESS", reviewDecision: null, baseRefName: "main", head: "abc",
  state: "clean", rounds: 1, busy: null, jobFailed: false, ...o,
});
const facts = { id: "PR_1", sensitive: false, needsHuman: false };
const kinds = (p: Pr, f?: typeof facts) => decide(p, f).map((a) => (a.do === "card" ? `card:${a.kind}${a.button ? `:${a.button.label}` : ""}` : a.do === "worker" ? `worker:${a.kind}` : a.do));
const NN = { repo: "xsolla/neuronet" };
const QUEUE = "card:ready:🚀 В очередь";

test("decide table: quiet unless a PR is ready or needs him", () => {
  const table: [Partial<Pr>, typeof facts | undefined, string[]][] = [
    [{ isInMergeQueue: true }, facts, []],
    [{ state: "running" }, facts, []],
    [{ state: "fixq" }, facts, []],
    [{ busy: "другая сессия" }, facts, []],
    [{ state: "none" }, undefined, ["reviews"]],
    [{ state: "stale", repo: "xsolla/mini-apps" }, undefined, ["reviews"]],
    [{ state: "none", ...NN }, undefined, ["reviews"]],
    [{ state: "stale", ...NN }, undefined, ["reviews"]],
    [{ state: "findings", ...NN }, undefined, ["reviews"]],
    [{ state: "findings" }, undefined, ["reviews"]],
    [{ state: "findings", jobFailed: true }, undefined, ["worker:fix"]],
    [{ state: "clean", mergeable: "CONFLICTING" }, undefined, ["worker:conflict"]],
    [{ state: "clean", ci: "FAILURE" }, undefined, ["worker:ci"]],
    [{ state: "clean", ci: "PENDING" }, undefined, []],
    [{ state: "clean", ci: null }, undefined, []],
    [{ state: "clean", mergeable: "UNKNOWN" }, undefined, []],
    [{ state: "error" }, undefined, []],
    [{ state: "ask" }, undefined, ["card:ask"]],
    [{ ...NN }, undefined, []], // no facts, no card
    [{ ...NN }, facts, [QUEUE]],
    [{ ...NN }, { ...facts, sensitive: true }, [QUEUE]],
    [{ ...NN }, { ...facts, needsHuman: true }, [QUEUE]],
    [{ ...NN, isDraft: true }, facts, ["card:ready:📂 Из драфта"]],
    [{}, facts, ["card:ready"]],
    [{ reviewDecision: "APPROVED" }, facts, [QUEUE]],
    [{ repo: "xsolla/neuronet-automations" }, facts, ["card:ready"]],
    [{ repo: "xsolla/neuronet-automations", title: "[no auto-merge] x" }, facts, ["card:ready:🔀 Влить в main"]],
    [{ repo: "xsolla/mini-apps" }, facts, ["card:ready"]],
    [{ repo: "xsolla/other" }, facts, ["card:ready"]],
    [{ paperclip: true, state: "none" }, undefined, []],
    [{ paperclip: true, state: "findings" }, undefined, []],
    [{ paperclip: true, ci: "FAILURE" }, undefined, []],
    [{ paperclip: true, isDraft: true }, facts, ["card:ready:📂 Из драфта"]],
    [{ rounds: 6, state: "none" }, undefined, ["reviews"]],
    [{ rounds: 6, ...NN }, facts, [QUEUE]],
  ];
  for (const [o, f, want] of table) expect([o, kinds(pr(o), f)]).toEqual([o, want]);
});

test("the sensitive warning reaches the card text, titles are escaped", () => {
  const a = decide(pr({ ...NN, title: "a <b> & c" }), { ...facts, sensitive: true })[0] as any;
  expect(a.text).toContain("Трогает чувствительное");
  expect(a.text).toContain("a &lt;b&gt; &amp; c");
});

test("bucket table", () => {
  const table: [Partial<Pr>, string][] = [
    [{}, "ready"], [{ isInMergeQueue: true }, "queue"], [{ state: "running" }, "work"], [{ state: "fixing", ci: "FAILURE" }, "work"],
    [{ state: "findings" }, "work"], [{ state: "none" }, "work"], [{ ci: "PENDING" }, "work"], [{ state: "error" }, "stuck"], [{ state: "ask" }, "stuck"],
    [{ ci: "FAILURE" }, "stuck"], [{ mergeable: "CONFLICTING" }, "stuck"], [{ state: "findings", jobFailed: true }, "stuck"],
  ];
  for (const [o, want] of table) expect([o, bucket(pr(o))]).toEqual([o, want]);
});

test("board: link and status per PR, open and restart buttons, the next step on ready ones, a key without the clock", () => {
  const prs = [pr({ ...NN, number: 7, url: "https://github.com/xsolla/neuronet/pull/7", title: "готов" }), pr({ number: 8, state: "findings", url: "https://github.com/xsolla/ai-task-factory/pull/8", title: "в работе" })];
  const a = board(prs, "12:00"), b = board(prs, "12:05");
  expect(a.text).toContain(`<a href="https://github.com/xsolla/neuronet/pull/7">neuronet#7</a>`);
  expect(a.text).toContain("ревью: есть замечания");
  expect(a.text.indexOf("Готовы")).toBeLessThan(a.text.indexOf("В работе"));
  expect(a.rows[0]!.map((x) => x.label)).toEqual(["🌐 neuronet#7", "🔁 Ревью", "🚀 В очереди".replace("В очереди", "В очередь")]);
  expect(a.rows[0]![0]!.url).toBe("https://github.com/xsolla/neuronet/pull/7");
  expect(a.rows[1]!.map((x) => x.label)).toEqual(["🌐 ai-task-factory#8", "🔁 Ревью"]);
  expect(a.key).toBe(b.key);
  expect(board([], "12:00").text).toContain("Открытых PR нет");
  const many = Array.from({ length: 30 }, (_, i) => pr({ number: i, title: "т".repeat(200) }));
  expect(board(many, "12:00").text.length).toBeLessThan(4096);
});

test("tick: one action per head, a new head resets, no status chatter, the list refreshes, closed PR is reported", async () => {
  const hits: string[] = [];
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (r) => {
    const u = new URL(r.url);
    if (u.pathname === "/reviews/state.json") return Response.json({ prs: list, conveyorOn: true });
    hits.push(`${u.pathname} ${await r.text()}`);
    return Response.json({ ok: true });
  } });
  let list: Pr[] = [pr({ state: "none", ...NN, url: "u1" }), pr({ state: "none", url: "u2" }), pr({ state: "findings", title: "x (AIF-7)", url: "u3" })];
  const cards: string[] = [], reports: string[] = [], boards: number[] = [];
  const d = {
    paperclip: `http://127.0.0.1:${srv.port}`, seen: {}, known: {}, log() {},
    sh: async (c: string[]) => ({ code: 0, out: c.includes("state") ? "MERGED\n" : "{}" }),
    card: async (t: string) => cards.push(t), report: async (t: string) => reports.push(t), worker: async () => {},
    board: async (p: Pr[]) => boards.push(p.length),
  };
  await tick(d); await tick(d);
  expect(cards.length).toBe(0);
  expect(hits).toEqual([`/reviews/one {"urls":["u1"]}`, `/reviews/one {"urls":["u2"]}`]); // the AIF PR is Paperclip's
  expect(reports).toEqual([]);
  expect(boards).toEqual([3, 3]);
  list = [pr({ state: "none", ...NN, url: "u1", head: "def" })];
  await tick(d);
  expect(hits.length).toBe(3);
  expect(reports.some((r) => r.includes("Влит"))).toBe(true);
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

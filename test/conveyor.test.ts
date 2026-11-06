import { expect, test } from "bun:test";
import { board, bucket, decide, gateOf, moves, tick, type Pr } from "../src/conveyor";

const pr = (o: Partial<Pr> = {}): Pr => ({
  url: "https://github.com/xsolla/ai-task-factory/pull/1", repo: "xsolla/ai-task-factory", number: 1, title: "t", isDraft: false,
  isInMergeQueue: false, mergeable: "MERGEABLE", ci: "SUCCESS", reviewDecision: null, baseRefName: "main", head: "abc",
  state: "clean", rounds: 1, busy: null, jobFailed: false, ...o,
});
const facts = { id: "PR_1", sensitive: false, needsHuman: false };
const kinds = (p: Pr, f?: typeof facts) => decide(p, f).map((a) => (a.do === "card" ? `card:${a.kind}${a.buttons?.length ? `:${a.buttons.map((b) => b.label).join("+")}` : ""}` : a.do));
const NN = { repo: "xsolla/neuronet", baseRefName: "staging" };
const LAND = "🚀 Merge when ready";
const QUEUE = `card:ready:${LAND}`;
const DRAFT = `card:ready:📂 Из драфта+${LAND}`;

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
    [{ state: "findings", jobFailed: true }, undefined, []],
    [{ state: "clean", mergeable: "CONFLICTING" }, undefined, []],
    [{ state: "clean", ci: "FAILURE" }, undefined, []],
    [{ state: "clean", ci: "PENDING" }, undefined, []],
    [{ state: "clean", ci: null }, undefined, []],
    [{ state: "clean", mergeable: "UNKNOWN" }, undefined, []],
    [{ state: "error" }, undefined, []],
    [{ state: "ask" }, undefined, []],
    [{ ...NN }, undefined, []], // no facts, no card
    [{ ...NN }, facts, [QUEUE]],
    [{ ...NN }, { ...facts, sensitive: true }, [QUEUE]],
    [{ ...NN }, { ...facts, needsHuman: true }, [QUEUE]],
    [{ ...NN, isDraft: true }, facts, [DRAFT]],
    [{ gate: "approval" }, facts, [QUEUE]],
    [{ repo: "xsolla/ai-task-factory", gate: "pass" }, facts, [QUEUE]],
    [{ repo: "xsolla/neuronet-automations" }, facts, ["card:ready"]],
    [{ repo: "xsolla/neuronet-automations", title: "[no auto-merge] x" }, facts, [QUEUE]],
    [{ repo: "xsolla/neuronet", baseRefName: "main" }, facts, ["card:ready"]],
    [{ repo: "xsolla/mini-apps" }, facts, ["card:ready"]],
    [{ repo: "xsolla/other" }, facts, [QUEUE]],
    [{ paperclip: true, state: "none" }, undefined, []],
    [{ paperclip: true, state: "findings" }, undefined, []],
    [{ paperclip: true, ci: "FAILURE" }, undefined, []],
    [{ paperclip: true, isDraft: true }, facts, [DRAFT]],
    [{ rounds: 6, state: "none" }, undefined, ["reviews"]],
    [{ rounds: 6, ...NN }, facts, [QUEUE]],
  ];
  for (const [o, f, want] of table) expect([o, kinds(pr(o), f)]).toEqual([o, want]);
});

test("gate: only required and security checks count", () => {
  const c = (name: string, bucket: string) => ({ name, bucket });
  const table: [ReturnType<typeof c>[], string[], string][] = [
    [[c("lint", "pass"), c("Aikido scan (advisory)", "fail")], ["lint"], "pass"],
    [[c("lint", "pass"), c("xcr/merge-gate", "fail")], ["lint"], "pass"],
    [[c("lint", "pass"), c("xcr/merge-gate", "fail")], ["lint", "xcr/merge-gate"], "noise"],
    [[c("lint", "pending"), c("xcr/merge-gate", "fail")], ["lint", "xcr/merge-gate"], "pending"],
    [[c("lint", "fail")], ["lint"], "fail"],
    [[c("lint", "pending"), c("Aikido", "fail")], ["lint"], "pending"],
    [[c("lint", "pass"), c("Wiz SAST Scanner", "fail")], ["lint"], "fail"],
    [[c("lint", "pass"), c("Wiz SAST Scanner", "pending")], ["lint"], "pending"],
    [[c("Secret scan", "pass"), c("Code WorkType review", "fail")], ["Secret scan", "Code WorkType review"], "approval"],
    [[c("Runtime unit", "fail"), c("Code WorkType review", "fail")], ["Runtime unit", "Code WorkType review"], "fail"],
    [[c("Type-check (pnpm build)", "pass"), c("All PR checks green", "skipping")], ["Type-check (pnpm build)", "All PR checks green"], "pass"],
    [[c("optional", "fail")], [], "pass"],
  ];
  for (const [all, req, want] of table) expect([all, gateOf(all, req.map((n) => c(n, ""))).gate]).toEqual([all, want]);
});

test("gate drives the decision: approval is a card, red says nothing, junk and CI repairs offer a bypass", () => {
  const atf = { ci: "FAILURE", gate: "approval" as const };
  expect(kinds(pr(atf), facts)).toEqual([QUEUE]);
  expect((decide(pr(atf), facts)[0] as any).text).toContain("апрув CODEOWNER");
  expect(kinds(pr({ ...NN, ci: "FAILURE", gate: "pass" }), facts)).toEqual([QUEUE]);
  expect(kinds(pr({ ...NN, ci: "FAILURE", gate: "noise" }), facts)).toEqual(["card:bypass:⚡ Байпас"]);
  expect(kinds(pr({ ...NN, ci: "FAILURE", gate: "fail" }), { ...facts, ciFix: true })).toEqual(["card:bypass:⚡ Байпас"]);
  expect(kinds(pr({ ...NN, ci: "FAILURE", gate: "fail" }), facts)).toEqual([]);
  expect(kinds(pr({ ...NN, ci: "PENDING", gate: "pending" }), facts)).toEqual([]);
  expect(bucket(pr(atf))).toBe("ready");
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
  expect(a.text).toContain("тесты 🟢");
  expect(a.text.indexOf("Готовы")).toBeLessThan(a.text.indexOf("В работе"));
  expect(a.rows[0]!.map((x) => x.label)).toEqual(["🌐 neuronet#7", "🔁 Ревью"]);
  expect(a.rows[1]!.map((x) => x.label)).toEqual([LAND]);
  expect(a.rows[0]![0]!.url).toBe("https://github.com/xsolla/neuronet/pull/7");
  expect(a.rows[2]!.map((x) => x.label)).toEqual(["🌐 ai-task-factory#8", "🔁 Ревью"]);
  expect(a.rows[3]!.map((x) => x.label)).toEqual([LAND]);
  expect(a.key).toBe(b.key);
  expect(board([], "12:00").text).toContain("Открытых PR нет");
  const many = Array.from({ length: 30 }, (_, i) => pr({ number: i, title: "т".repeat(200) }));
  expect(board(many, "12:00").text.length).toBeLessThan(4096);
});

test("tick: one action per head, a new head resets, no chatter at all, the list refreshes", async () => {
  const hits: string[] = [];
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (r) => {
    const u = new URL(r.url);
    if (u.pathname === "/reviews/state.json") return Response.json({ prs: list, conveyorOn: true });
    hits.push(`${u.pathname} ${await r.text()}`);
    return Response.json({ ok: true });
  } });
  let list: Pr[] = [pr({ state: "none", ...NN, url: "u1" }), pr({ state: "none", url: "u2" }), pr({ state: "findings", title: "x (AIF-7)", url: "u3" })];
  const cards: string[] = [], boards: number[] = [];
  const d = {
    paperclip: `http://127.0.0.1:${srv.port}`, seen: {}, log() {},
    sh: async () => ({ code: 0, out: "x" }),
    card: async (t: string) => cards.push(t),
    board: async (p: Pr[]) => boards.push(p.length),
  };
  await tick(d); await tick(d);
  expect(cards.length).toBe(0);
  expect(hits).toEqual([`/reviews/one {"urls":["u1"]}`, `/reviews/one {"urls":["u2"]}`]); // the AIF PR is Paperclip's
  expect(boards).toEqual([3, 3]);
  list = [pr({ state: "none", ...NN, url: "u1", head: "def" })];
  await tick(d);
  expect(hits.length).toBe(3);
  expect(Object.keys(d.seen)).toEqual(["u1"]);
  srv.stop(true);
});

test("tick: facts failure never queues", async () => {
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ prs: [pr(NN)] }) });
  const calls: string[][] = [];
  await tick({
    paperclip: `http://127.0.0.1:${srv.port}`, seen: {}, log() {},
    sh: async (c) => { calls.push(c); return { code: 1, out: "boom" }; },
    card: async () => {},
  });
  expect(calls.some((c) => c.includes("graphql"))).toBe(false);
  srv.stop(true);
});

test("moves: 🚀 on every PR that can land, his buttons only, a broken PR offers a fix", () => {
  const labels = (o: Partial<Pr>, waiting = false) => moves(pr(o), waiting, "u").map((b) => b.label);
  expect(labels({ ...NN, state: "running", ci: "PENDING" })).toEqual([LAND]);
  expect(labels({ ...NN, isDraft: true, state: "none" })).toEqual(["📂 Из драфта", LAND]);
  expect(labels({ ...NN }, true)).toEqual(["✖️ Не вливать"]);
  expect(labels({ ...NN, isInMergeQueue: true })).toEqual([]);
  expect(labels({ ...NN, mergeable: "CONFLICTING" })).toEqual(["🛠 Починить"]);
  expect(labels({ ...NN, ci: "FAILURE" })).toEqual([LAND, "🛠 Починить"]);
  expect(labels({ repo: "xsolla/neuronet", baseRefName: "main" })).toEqual([]);
  expect(labels({ repo: "xsolla/mini-apps" })).toEqual([]);
  expect(labels({ ...NN, gate: "noise" })).toEqual([LAND, "⚡ Байпас"]);
  expect(labels({ paperclip: true, ci: "FAILURE" })).toEqual([LAND]);
});

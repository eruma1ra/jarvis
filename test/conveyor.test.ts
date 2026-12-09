import { expect, test } from "bun:test";
import { board, bucket, canBypass, decide, gateOf, moves, phase, prCard, tick, type Pr } from "../src/conveyor";

const pr = (o: Partial<Pr> = {}): Pr => ({
  url: "https://github.com/acme/factory/pull/1", repo: "acme/factory", number: 1, title: "t", isDraft: false,
  isInMergeQueue: false, mergeable: "MERGEABLE", ci: "SUCCESS", reviewDecision: null, baseRefName: "main", head: "abc",
  state: "clean", rounds: 1, busy: null, jobFailed: false, ...o,
});
const facts = { id: "PR_1", sensitive: false, needsHuman: false };
const kinds = (p: Pr, f?: typeof facts) => decide(p, f).map((a) => (a.do === "card" ? `card:${a.kind}${a.buttons?.length ? `:${a.buttons.map((b) => b.label).join("+")}` : ""}` : a.do));
const NN = { repo: "acme/core", baseRefName: "staging" };
const LAND = "🚀 Merge when ready";
const QUEUE = `card:ready:${LAND}`;
const DRAFT = `card:ready:📂 Из драфта+${LAND}`;

const quiet = { read: async () => new Map(), ready: async () => ({ ok: true, out: "" }), enqueue: async () => ({ ok: true, out: "" }) };

test("decide table: quiet unless a PR is ready or needs him", () => {
  const table: [Partial<Pr>, typeof facts | undefined, string[]][] = [
    [{ isInMergeQueue: true }, facts, []],
    [{ state: "running" }, facts, []],
    [{ state: "fixq" }, facts, []],
    [{ busy: "другая сессия" }, facts, []],
    [{ state: "none" }, undefined, ["reviews"]],
    [{ state: "stale", repo: "acme/apps" }, undefined, ["reviews"]],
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
    [{ repo: "acme/factory", gate: "pass" }, facts, [QUEUE]],
    [{ repo: "acme/automations" }, facts, ["card:ready"]],
    [{ repo: "acme/automations", title: "[no auto-merge] x" }, facts, [QUEUE]],
    [{ repo: "acme/core", baseRefName: "main" }, facts, ["card:ready"]],
    [{ repo: "acme/apps" }, facts, ["card:ready"]],
    [{ repo: "acme/other" }, facts, [QUEUE]],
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
    [[c("Secret scan", "pass"), c("Code owner review", "fail")], ["Secret scan", "Code owner review"], "approval"],
    [[c("Runtime unit", "fail"), c("Code owner review", "fail")], ["Runtime unit", "Code owner review"], "fail"],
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
  expect(kinds(pr({ ...NN, ci: "FAILURE", gate: "fail", red: ["lint"] }), { ...facts, ciFix: true })).toEqual(["card:bypass:⚡ Байпас"]);
  expect(kinds(pr({ ...NN, ci: "FAILURE", gate: "fail" }), { ...facts, ciFix: true })).toEqual([]); // an unknown red refuses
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

test("board: one button per PR with its number and title, a key without the clock", () => {
  const prs = [pr({ number: 8, state: "findings", url: "https://github.com/acme/factory/pull/8", title: "чинит", isDraft: true }), pr({ ...NN, number: 7, url: "https://github.com/acme/core/pull/7", title: "готов" })];
  const a = board(prs, "12:00", ["https://github.com/acme/core/pull/7"]), b = board(prs, "12:05", ["https://github.com/acme/core/pull/7"]);
  expect(a.text).toContain("Мои PR: 2");
  expect(a.rows.map((r) => r[0]!.label)).toEqual(["🟢⏳ core#7 готов", "🔵📂 factory#8 чинит", "🔄 Обновить"]);
  expect(a.rows[0]![0]!.data).toBe("u:open:acme/core#7");
  expect(new TextEncoder().encode(board([pr({ repo: "acme/automations", number: 16024 })], "x").rows[0]![0]!.data!).length).toBeLessThan(64);
  expect(a.key).toBe(b.key);
  expect(board([], "12:00").text).toContain("Открытых PR нет");
  expect(board(Array.from({ length: 30 }, (_, i) => pr({ number: i, title: "т".repeat(200) })), "12:00").rows[0]![0]!.label.length).toBeLessThan(90);
});

test("card: what it is, where it stands, what to press", () => {
  const c = (o: Partial<Pr>, waiting = false) => prCard(pr({ ...NN, number: 7, url: "https://github.com/acme/core/pull/7", title: "a <b>", ...o }), waiting, "12:00");
  const labels = (x: ReturnType<typeof c>) => x.rows.flat().map((b) => b.label);
  expect(c({}).text).toContain("a &lt;b&gt;");
  expect(c({}).text).toContain("Можно в очередь.");
  expect(labels(c({}))).toEqual([LAND, "🔁 Ревью", "🌐 GitHub", "⬅️ Все PR", "🔄 Обновить"]);
  expect(c({ isDraft: true }).text).toContain("📂 Драфт → staging");
  expect(labels(c({ isDraft: true })).slice(0, 2)).toEqual(["📂 Из драфта", LAND]);
  expect(c({}, true).text).toContain("Вольётся сам");
  expect(labels(c({}, true))[0]).toBe("✖️ Не вливать");
  expect(c({ mergeable: "CONFLICTING" }).text).toContain("Конфликт с базой");
  expect(c({ ci: "FAILURE", gate: "fail", red: ["lint"] }).text).toContain("Красные: lint");
  expect(labels(c({ isInMergeQueue: true }))[0]).toBe("🔁 Ревью");
  expect(c({ state: "running" }).text).toContain("Идёт ревью");
  expect(c({ state: "fixing" }).text).toContain("Codex чинит");
  expect(c({ state: "none" }).text).toContain("Ревью скоро запустится");
  expect(c({ state: "error", jobFailed: true }).text).toContain("Ревью упало");
  expect(labels(c({ state: "error", jobFailed: true }))).not.toContain("🛠 Починить");
  expect(c({ state: "ask", ask: "Менять API?" }).text).toContain("Codex не закрыл замечание: Менять API?");
  expect(labels(c({ state: "ask", ask: "Менять API?" }))).toContain("🛠 Починить");
  expect(c({ reviewDecision: "CHANGES_REQUESTED" }).text).toContain("Человек просит правки");
  expect(labels(c({ reviewDecision: "CHANGES_REQUESTED" }))).toContain(LAND);
  expect(c({ mergeable: "CONFLICTING" }, true).text).toContain("Конфликт с базой"); // a pressed 🚀 does not hide what is broken
  expect(c({ paperclip: true, state: "findings" }).text).toContain("Paperclip");
  expect(c({ gate: "noise", red: ["xcr/review"] }).text).toContain("Блокирует только XCR");
  expect(c({ repo: "acme/core", baseRefName: "main", isDraft: true }).text).toContain("Можно открывать из драфта");
  expect(prCard(pr({ repo: "acme/apps", isDraft: true }), false, "12:00").text).toContain("вольётся сам");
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
    hub: quiet,
    card: async (t: string) => cards.push(t),
    board: async (p: Pr[]) => boards.push(p.length),
  };
  await tick(d); await tick(d);
  expect(cards.length).toBe(0);
  expect(hits).toEqual([`/reviews/one {"urls":["u1"],"force":false}`, `/reviews/one {"urls":["u2"],"force":false}`]); // the AIF PR is Paperclip's
  expect(boards).toEqual([3, 3]);
  list = [pr({ state: "none", ...NN, url: "u1", head: "def" })];
  await tick(d);
  expect(hits.length).toBe(3);
  expect(Object.keys(d.seen)).toEqual(["u1"]);
  srv.stop(true);
});

test("tick: GitHub down never queues and never cards", async () => {
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ prs: [pr(NN)] }) });
  const cards: string[] = [];
  let queued = 0;
  await tick({
    paperclip: `http://127.0.0.1:${srv.port}`, seen: {}, log() {},
    hub: { ...quiet, read: async () => { throw new Error("boom"); }, enqueue: async () => { queued++; return { ok: true, out: "" }; } },
    card: async (t) => void cards.push(t),
  });
  expect(queued).toBe(0);
  expect(cards).toEqual([]);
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
  expect(labels({ repo: "acme/core", baseRefName: "main" })).toEqual([]);
  expect(labels({ repo: "acme/apps" })).toEqual([]);
  expect(labels({ ...NN, gate: "noise" })).toEqual(["⚡ Байпас"]);
  expect(labels({ ...NN, gate: "noise", isDraft: true })).toEqual(["📂 Из драфта", LAND]);
  expect(moves(pr({ ...NN, gate: "noise", head: "abcdef1234" }), false, "u")[0]!.data).toBe("u:bypass:acme/core#1:abcdef1");
  expect(labels({ repo: "acme/apps", isDraft: true, state: "running" })).toEqual([]); // leaving draft there is the merge
  expect(labels({ repo: "acme/apps", isDraft: true })).toEqual(["📂 Из драфта"]);
  expect(labels({ paperclip: true, ci: "FAILURE" })).toEqual([LAND]);
});

test("⚡ only where he allowed it, never past a red security check, and the list shows XCR-only as ready", () => {
  const fix = { sensitive: false, needsHuman: false, ciFix: true };
  expect(canBypass(pr({ ...NN, gate: "noise" }))).toBe(true);
  expect(bucket(pr({ ...NN, gate: "noise" }))).toBe("ready");
  expect(canBypass(pr({ ...NN, gate: "noise", isDraft: true }))).toBe(false);
  expect(canBypass(pr({ ...NN, gate: "noise", state: "findings" }))).toBe(false);
  expect(canBypass(pr({ repo: "acme/core", baseRefName: "main", gate: "noise" }))).toBe(false);
  expect(canBypass(pr({ ...NN, gate: "fail", red: ["lint"] }), fix)).toBe(true);
  expect(canBypass(pr({ ...NN, gate: "fail", red: ["lint"] }), { ...fix, ciFix: false })).toBe(false);
  expect(canBypass(pr({ ...NN, gate: "fail", red: ["lint"] }))).toBe(false);
  expect(canBypass(pr({ ...NN, gate: "fail", red: ["Secret scan"] }), fix)).toBe(false);
});

test("what a PR is really waiting on: approvals and scans stay visible, tags mean something only where they work", () => {
  const c = (name: string, bucket: string) => ({ name, bucket });
  expect(gateOf([c("lint", "fail"), c("Secret scan", "pending")], [c("lint", "")]).red).toEqual(["lint", "Secret scan"]);
  expect(gateOf([c("lint", "fail"), c("Code owner review", "fail")], [c("lint", ""), c("Code owner review", "")]).red).toEqual(["lint", "Code owner review"]);
  expect(canBypass(pr({ ...NN, gate: "fail", red: ["lint", "Code owner review"] }), { sensitive: false, needsHuman: false, ciFix: true })).toBe(false);
  expect(canBypass(pr({ ...NN, gate: "noise", reviewDecision: "CHANGES_REQUESTED" }))).toBe(false);
  expect(moves(pr({ repo: "acme/apps", title: "[no auto-merge] x" }), false, "u").map((b) => b.label)).toEqual([]);
  expect(bucket(pr({ ...NN, reviewDecision: "CHANGES_REQUESTED" }))).toBe("stuck");
  expect(bucket(pr({ ...NN, jobFailed: true }))).toBe("ready");
  expect(prCard(pr({ ...NN, state: "clean", ci: null, gate: undefined }), false, "12:00").text).toContain("Проверок нет");
  const github = { sensitive: true, needsHuman: false, github: true };
  expect(decide(pr({ repo: "acme/automations", title: "t" }), github)[0]).toMatchObject({ do: "card", text: expect.stringContaining("Сам не вольётся") });
});

test("many rounds are a mark, nothing more", () => {
  expect(board([pr({ ...NN, rounds: 6, number: 3 })], "12:00").rows[0]![0]!.label).toContain("🔂");
  expect(board([pr({ ...NN, rounds: 5, number: 3 })], "12:00").rows[0]![0]!.label).not.toContain("🔂");
  expect(prCard(pr({ ...NN, rounds: 7 }), false, "12:00").text).toContain("Много раундов");
});

test("a warned card lands with the head he saw; a plain one keeps 🚀", () => {
  const data = (f: any) => (decide(pr({ ...NN, head: "abcdef1234" }), f)[0] as any).buttons[0].data;
  expect(data({ sensitive: true, needsHuman: false })).toBe("pr:go:acme/core#1:abcdef1");
  expect(data({ sensitive: false, needsHuman: false })).toBe("pr:land:acme/core#1");
});

test("a PR a person approved says who approved and what stays open, not «ревью чистое»", () => {
  const pr: any = { url: "https://github.com/acme/factory/pull/7", repo: "acme/factory", number: 7, title: "t", state: "clean", mergeable: "MERGEABLE", ci: "SUCCESS", rounds: 9, baseRefName: "main", head: "abc", isDraft: false, isInMergeQueue: false, busy: null, jobFailed: false, reviewDecision: null, gate: "pass", approved: "reviewer1", open: 2 };
  const [card] = decide(pr, { sensitive: false, needsHuman: false }) as any[];
  expect(card.text).toContain("одобрил reviewer1");
  expect(card.text).toContain("Открытых замечаний: 2");
  expect(card.text).not.toContain("ревью чистое");
  expect(phase(pr)).toContain("одобрил reviewer1");
  expect((decide({ ...pr, approved: null, open: 0 }, { sensitive: false, needsHuman: false }) as any[])[0].text).toContain("ревью чистое");
});

test("a security check is never junk, whatever the junk pattern says", () => {
  const red = { name: "xcr/security scan", bucket: "fail" };
  expect(gateOf([red], [red]).gate).toBe("fail");
  expect(gateOf([{ name: "xcr/review", bucket: "fail" }], [{ name: "xcr/review", bucket: "" }]).gate).toBe("noise");
});

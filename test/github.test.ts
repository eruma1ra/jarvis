import { afterEach, expect, test } from "bun:test";
import { bucketOf, github, parsePr } from "../src/github";

const run = (name: string, conclusion: string | null, startedAt: string, isRequired = false, workflow = "CI") =>
  ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt, isRequired, checkSuite: { workflowRun: { event: "pull_request", workflow: { name: workflow } } } });
const pr = (nodes: any[], more = false) => ({
  id: "PR_1", state: "OPEN", headRefOid: "abc", labels: { nodes: [{ name: "needs-human" }] }, files: { pageInfo: { hasNextPage: false }, nodes: [{ path: "src/a.ts" }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: more }, nodes } } } }] },
});

let srv: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => srv?.stop(true));

test("the buckets are those of gh pr checks", () => {
  const table: [string, string][] = [["SUCCESS", "pass"], ["SKIPPED", "skipping"], ["NEUTRAL", "skipping"], ["FAILURE", "fail"], ["ERROR", "fail"], ["TIMED_OUT", "fail"], ["ACTION_REQUIRED", "fail"], ["CANCELLED", "cancel"], ["QUEUED", "pending"], ["IN_PROGRESS", "pending"], ["", "pending"]];
  for (const [state, bucket] of table) expect([state, bucketOf(state)]).toEqual([state, bucket]);
});

test("a rerun counts, not the run before it; statuses and required checks are read", () => {
  const r = parsePr(pr([
    run("test", "FAILURE", "2026-11-07T00:00:00Z", true), run("test", "SUCCESS", "2026-11-07T01:00:00Z", true), run("test", "FAILURE", "2026-11-07T00:30:00Z", false, "Other"),
    run("lint", null, "2026-11-07T01:00:00Z"), { __typename: "StatusContext", context: "xcr/review", state: "FAILURE", createdAt: "2026-11-07T01:00:00Z", isRequired: true },
  ]));
  expect(r.checks.map((c) => `${c.name}=${c.bucket}`).sort()).toEqual(["lint=pending", "test=fail", "test=pass", "xcr/review=fail"]);
  expect(r.required.sort()).toEqual(["test", "xcr/review"]);
  expect(r).toMatchObject({ id: "PR_1", head: "abc", labels: ["needs-human"], files: ["src/a.ts"], moreChecks: false, moreFiles: false });
  expect(parsePr(pr([], true)).moreChecks).toBe(true);
  expect(parsePr({ ...pr([]), commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }).checks).toEqual([]);
});

test("one request reads every PR, one that fails leaves the others, a new login is asked for once", async () => {
  const bodies: string[] = [], seen: string[] = [];
  let tokens = 0, reject = true;
  srv = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    seen.push(req.headers.get("authorization") ?? "");
    if (reject) { reject = false; return new Response("no", { status: 401 }); }
    const { query } = (await req.json()) as { query: string };
    bodies.push(query);
    if (query.startsWith("mutation")) return Response.json(query.includes("BAD") ? { errors: [{ message: "nope" }] } : { data: {} });
    return Response.json({ data: { p0: { pullRequest: pr([]) }, p1: null }, errors: [{ message: "not found" }] });
  } });
  const hub = github(async () => `t${++tokens}`, `http://127.0.0.1:${srv.port}`);
  const got = await hub.read(["https://github.com/xsolla/a/pull/1", "https://github.com/xsolla/b/pull/2"]);
  expect([...got.keys()]).toEqual(["https://github.com/xsolla/a/pull/1"]);
  expect(bodies.length).toBe(1);
  expect(bodies[0]).toContain(`p1:repository(owner:"xsolla",name:"b")`);
  expect(seen).toEqual(["bearer t1", "bearer t2"]);
  expect(await hub.ready("PR_1")).toEqual({ ok: true, out: "" });
  expect(await hub.enqueue("BAD", "abc")).toEqual({ ok: false, out: "nope" });
  expect(bodies.at(-1)).toContain(`expectedHeadOid:"abc"`);
});

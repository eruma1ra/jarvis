// GitHub over one warm connection. From this Mac a cold `gh` costs 2 to 3.5 s, a warm request 0.45 s, so what a press waits for goes here.
import type { Check } from "./conveyor";

/** moreChecks, moreFiles: a list was cut, so it cannot be trusted. */
export type PrRead = { id: string; state: string; head: string; checks: Check[]; required: string[]; labels: string[]; files: string[]; moreChecks: boolean; moreFiles: boolean };
export type Done = { ok: boolean; out: string };
export type Hub = {
  /** One request for all of them. A PR that could not be read is missing from the answer. */
  read: (urls: string[]) => Promise<Map<string, PrRead>>;
  ready: (id: string) => Promise<Done>;
  enqueue: (id: string, head: string) => Promise<Done>;
};

const PR_URL = /github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/;
const fields = (n: number) => `pullRequest(number:${n}){id state headRefOid labels(first:50){nodes{name}} files(first:100){pageInfo{hasNextPage} nodes{path}}
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{__typename
    ...on CheckRun{name status conclusion startedAt isRequired(pullRequestNumber:${n}) checkSuite{workflowRun{event workflow{name}}}}
    ...on StatusContext{context state createdAt isRequired(pullRequestNumber:${n})}}}}}}}}`;

/** The buckets of `gh pr checks`, word for word: what is not known to be over is pending. */
export function bucketOf(state: string) {
  if (state === "SUCCESS") return "pass";
  if (state === "SKIPPED" || state === "NEUTRAL") return "skipping";
  if (["ERROR", "FAILURE", "TIMED_OUT", "ACTION_REQUIRED"].includes(state)) return "fail";
  return state === "CANCELLED" ? "cancel" : "pending";
}

/** A rerun leaves the old run in the list: the newest one per check counts, as in `gh pr checks`. */
function latest(nodes: any[]) {
  const seen = new Set<string>();
  const when = (n: any) => Date.parse(n.startedAt ?? n.createdAt ?? "") || 0;
  return [...nodes].sort((a, b) => when(b) - when(a)).filter((n) => {
    const run = n.checkSuite?.workflowRun;
    const key = n.context ?? `${n.name}/${run?.workflow?.name}/${run?.event}`;
    return !seen.has(key) && !!seen.add(key);
  });
}

export function parsePr(p: any): PrRead {
  const rollup = p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  const checks = latest(rollup?.nodes ?? []).map((n) => ({
    name: String(n.name ?? n.context), bucket: bucketOf(n.state ?? (n.status === "COMPLETED" ? n.conclusion : n.status) ?? ""), required: !!n.isRequired,
  }));
  return {
    id: p.id, state: p.state, head: p.headRefOid, checks: checks.map(({ name, bucket }) => ({ name, bucket })), required: checks.filter((c) => c.required).map((c) => c.name),
    labels: p.labels.nodes.map((l: any) => l.name), files: p.files.nodes.map((f: any) => f.path),
    moreChecks: !!rollup?.pageInfo?.hasNextPage, moreFiles: !!p.files.pageInfo.hasNextPage,
  };
}

export function github(token: () => Promise<string>, base = "https://api.github.com"): Hub {
  let key: string | undefined;
  async function call(query: string, again = true): Promise<any> {
    key ??= await token();
    const res = await fetch(`${base}/graphql`, { method: "POST", headers: { Authorization: `bearer ${key}`, "Content-Type": "application/json", "User-Agent": "jarvis" }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(20_000) });
    if (res.status === 401 && again) { key = undefined; return call(query, false); } // the login changed: ask gh once more
    if (!res.ok) throw new Error(`GitHub: ${res.status}`); // never the headers: they hold the token
    return res.json();
  }
  const change = async (query: string): Promise<Done> => {
    const j = await call(query).catch((e) => ({ errors: [{ message: String(e) }] }));
    return j.errors?.length ? { ok: false, out: String(j.errors[0].message) } : { ok: true, out: "" };
  };
  return {
    async read(urls) {
      const parts = urls.flatMap((url, i) => { const m = PR_URL.exec(url); return m ? [{ url, alias: `p${i}`, text: `p${i}:repository(owner:"${m[1]}",name:"${m[2]}"){${fields(Number(m[3]))}}` }] : []; });
      const j = parts.length ? await call(`query{${parts.map((p) => p.text).join("\n")}}`) : {};
      const out = new Map<string, PrRead>();
      for (const p of parts) { const pr = j.data?.[p.alias]?.pullRequest; if (pr) out.set(p.url, parsePr(pr)); } // one bad PR leaves the others readable
      return out;
    },
    ready: (id) => change(`mutation{markPullRequestReadyForReview(input:{pullRequestId:"${id}"}){pullRequest{isDraft}}}`),
    enqueue: (id, head) => change(`mutation{enqueuePullRequest(input:{pullRequestId:"${id}",expectedHeadOid:"${head}"}){mergeQueueEntry{position}}}`),
  };
}

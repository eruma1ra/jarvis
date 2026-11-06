// PR conveyor. decide() is pure; tick() turns its answers into actions.
export type Pr = {
  url: string; repo: string; number: number; title: string; isDraft: boolean; isInMergeQueue: boolean;
  mergeable: string; ci: string | null; reviewDecision: string | null; baseRefName: string; head: string;
  state: string; rounds: number; busy: string | null; jobFailed: boolean;
  paperclip?: boolean; // ai-task-factory while the Paperclip conveyor is on: its agents own review and fixes
};
export type Facts = { id?: string; sensitive: boolean; needsHuman: boolean };
export type Act =
  | { do: "reviews" }
  | { do: "enqueue" }
  | { do: "worker"; kind: "ci" | "conflict" | "fix" }
  | { do: "card"; kind: string; text: string; button?: { label: string; data: string } };

const BUSY_STATES = new Set(["running", "fixing", "queued", "fixq"]);
const RED = new Set(["FAILURE", "ERROR"]);
const NEURONET = "xsolla/neuronet";
const ATF = "xsolla/ai-task-factory";
const SELF_MERGING = new Set(["xsolla/neuronet-automations", "xsolla/mini-apps"]);
export const SENSITIVE = /^(\.deploy\/|\.github\/)|whitelist|secret/i;

const prId = (pr: Pr) => `${pr.repo}#${pr.number}`;
const card = (pr: Pr, kind: string, what: string, button?: { label: string; data: string }): Act => ({
  do: "card", kind, text: `${prId(pr)} ${pr.title}\n${what}\n${pr.url}`, ...(button ? { button } : {}),
});

/** Needs Facts only when the PR is clean and green, see wantsFacts. */
export function decide(pr: Pr, facts?: Facts): Act[] {
  if (pr.isInMergeQueue || BUSY_STATES.has(pr.state) || pr.busy) return [];
  const acts: Act[] = pr.rounds > 5 ? [card(pr, "rounds", `Уже ${pr.rounds} раундов ревью. Проверь подход или размер PR. Конвейер продолжает.`)] : [];
  if (pr.paperclip && !(pr.state === "clean" && pr.mergeable !== "CONFLICTING" && !(pr.ci && RED.has(pr.ci)))) return acts; // two fixers on one PR fight
  if (pr.jobFailed) return [...acts, { do: "worker", kind: "fix" }];
  // Every PR of his, xsolla/neuronet too: his standing request of 2026-11-06, made knowing its AGENTS.md rule.
  if (pr.state === "findings" || pr.state === "none" || pr.state === "stale") return [...acts, { do: "reviews" }];
  if (pr.mergeable === "CONFLICTING") return [...acts, { do: "worker", kind: "conflict" }];
  if (pr.ci && RED.has(pr.ci)) return [...acts, { do: "worker", kind: "ci" }];
  if (pr.state === "error") return [...acts, card(pr, "error", "Ревью упало.", { label: "Запустить снова", data: `pr:review:${prId(pr)}` })];
  if (pr.state === "ask") return [...acts, card(pr, "ask", "В комментариях нужно твоё решение.")];
  if (pr.state !== "clean" || pr.ci !== "SUCCESS" || pr.mergeable !== "MERGEABLE") return acts; // wait for CI
  if (!facts) return acts;
  if (facts.sensitive) return [...acts, card(pr, "sensitive", "Чистый и зелёный, но трогает чувствительное. В очередь не ставлю.")];
  if (pr.isDraft) return [...acts, card(pr, "draft", "Чистый и зелёный, но draft.", { label: "Открыть и в очередь", data: `pr:ready:${prId(pr)}` })];
  if (SELF_MERGING.has(pr.repo)) return [...acts, card(pr, "report", "Чистый и зелёный, вольётся сам.")];
  if (facts.needsHuman) return [...acts, card(pr, "human", "На PR метка needs-human. В очередь не ставлю.")];
  if (pr.repo === NEURONET) return [...acts, { do: "enqueue" }];
  if (pr.repo === ATF) return [...acts, pr.reviewDecision === "APPROVED" ? { do: "enqueue" } : card(pr, "approve", "Чистый и зелёный. Нужен апрув CODEOWNER.")];
  return [...acts, card(pr, "ready", "Чистый и зелёный. Этот репозиторий конвейер сам не вливает.")];
}

/** The status line in the PR topic; "" means nothing to tell. */
export function phase(pr: Pr): string {
  if (pr.isInMergeQueue) return "";
  if (pr.state === "running") return "ревью идёт";
  if (pr.state === "fixing") return "Codex чинит";
  if (pr.state === "findings") return "есть замечания";
  if (pr.mergeable === "CONFLICTING") return "конфликт с базой";
  if (pr.ci && RED.has(pr.ci)) return "CI красный";
  if (pr.state === "clean") return pr.ci === "SUCCESS" ? "ревью чистое, CI зелёный" : "ревью чистое, ждём CI";
  return "";
}

export const wantsFacts = (pr: Pr) => pr.state === "clean" && pr.ci === "SUCCESS" && pr.mergeable === "MERGEABLE" && !pr.isInMergeQueue;

export type TickDeps = {
  paperclip: string;
  sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  seen: Record<string, string[]>;            // url -> `${kind}@${head}` already done, one per PR head
  known: Record<string, string>;             // url -> title of PRs seen open last tick
  phases: Record<string, string>;            // url -> last status line sent
  card: (text: string, button?: { label: string; data: string }) => Promise<unknown>;
  report: (text: string) => Promise<unknown>;
  worker: (pr: Pr, kind: string) => Promise<unknown>;
  log: (...a: unknown[]) => void;
};

const WEB = { "X-AIF": "1", "Content-Type": "application/json" };
export const reviewsOne = (paperclip: string, url: string) =>
  fetch(`${paperclip}/reviews/one`, { method: "POST", headers: WEB, body: JSON.stringify({ urls: [url] }) });
export const reviewsAll = (paperclip: string) => fetch(`${paperclip}/reviews/run`, { method: "POST", headers: WEB, body: "{}" });

async function facts(pr: Pr, d: TickDeps): Promise<Facts | undefined> {
  const r = await d.sh(["gh", "pr", "view", pr.url, "--json", "id,labels,files"]);
  if (r.code !== 0) return undefined; // fail closed: no facts, no queue
  const j = JSON.parse(r.out);
  return {
    id: j.id,
    sensitive: j.files.some((f: { path: string }) => SENSITIVE.test(f.path)),
    needsHuman: j.labels.some((l: { name: string }) => l.name === "needs-human"),
  };
}

export async function enqueue(pr: Pr, id: string, d: TickDeps) {
  return d.sh(["gh", "api", "graphql", "-f",
    "query=mutation($id:ID!,$oid:GitObjectID){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$oid}){mergeQueueEntry{position}}}",
    "-f", `id=${id}`, "-f", `oid=${pr.head}`]);
}

export async function tick(d: TickDeps) {
  const res = await fetch(`${d.paperclip}/reviews/state.json`);
  if (!res.ok) throw new Error(`reviews/state.json: ${res.status}`);
  const { prs, error, conveyorOn } = (await res.json()) as { prs: Pr[]; error?: string | null; conveyorOn?: boolean };
  if (error) d.log("reviews state:", error); // the list is the last good copy, safe to act on
  for (const pr of prs) {
    pr.paperclip = !!conveyorOn && pr.repo === ATF && /\bAIF-\d+/.test(pr.title); // only the PRs its coder opened
    d.seen[pr.url] = (d.seen[pr.url] ?? []).filter((k) => k.endsWith(`@${pr.head}`));
    const f = wantsFacts(pr) ? await facts(pr, d) : undefined;
    for (const a of decide(pr, f)) {
      const key = `${a.do === "card" ? a.kind : a.do === "worker" ? `worker-${a.kind}` : a.do}@${pr.head}`;
      if (d.seen[pr.url]!.includes(key)) continue;
      d.seen[pr.url]!.push(key);
      if (a.do === "card") await d.card(a.text, a.button);
      else if (a.do === "reviews") await reviewsOne(d.paperclip, pr.url);
      else if (a.do === "worker") await d.worker(pr, a.kind);
      else {
        const r = await enqueue(pr, f!.id!, d);
        await d.report(r.code === 0 ? `В очереди: ${pr.repo}#${pr.number} ${pr.url}` : `Не поставил в очередь ${pr.url}: ${r.out.slice(0, 300)}`);
      }
    }
    const now = phase(pr);
    if (now && d.phases[pr.url] !== now) {
      d.phases[pr.url] = now;
      await d.report(`${pr.repo.split("/")[1]}#${pr.number}: ${now}\n${pr.url}`);
    }
  }
  const open = new Set(prs.map((p) => p.url));
  for (const [url, title] of Object.entries(d.known)) {
    if (open.has(url)) continue;
    const r = await d.sh(["gh", "pr", "view", url, "--json", "state", "-q", ".state"]);
    await d.report(`${r.out.trim() === "MERGED" ? "Влит" : "Закрыт"}: ${title} ${url}`);
    delete d.known[url];
    delete d.seen[url];
    delete d.phases[url];
  }
  for (const pr of prs) d.known[pr.url] = pr.title;
}

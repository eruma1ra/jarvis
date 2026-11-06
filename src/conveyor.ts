// PR conveyor. decide() and board() are pure; tick() turns the answers into actions. Quiet by design:
// reviews and fixes run in the background, a message goes out only when a PR is ready or needs him.
export type Pr = {
  url: string; repo: string; number: number; title: string; isDraft: boolean; isInMergeQueue: boolean;
  mergeable: string; ci: string | null; reviewDecision: string | null; baseRefName: string; head: string;
  state: string; rounds: number; busy: string | null; jobFailed: boolean;
  paperclip?: boolean; // a PR its coder opened, while the Paperclip conveyor is on: its agents own review and fixes
};
export type Facts = { sensitive: boolean; needsHuman: boolean };
export type Btn = { label: string; data?: string; url?: string };
export type Act = { do: "reviews" } | { do: "worker"; kind: "ci" | "conflict" | "fix" } | { do: "card"; kind: string; text: string; button?: Btn };

const BUSY_STATES = new Set(["running", "fixing", "queued", "fixq"]);
const RED = new Set(["FAILURE", "ERROR"]);
const NEURONET = "xsolla/neuronet";
const ATF = "xsolla/ai-task-factory";
const AUTOMATIONS = "xsolla/neuronet-automations";
const SELF_MERGING = new Set([AUTOMATIONS, "xsolla/mini-apps"]);
export const SENSITIVE = /^(\.deploy\/|\.github\/)|whitelist|secret/i;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const name = (pr: Pr) => `${pr.repo.split("/")[1]}#${pr.number}`;
const ref = (pr: Pr) => `${pr.repo}#${pr.number}`;
const link = (pr: Pr) => `<a href="${esc(pr.url)}">${esc(name(pr))}</a>`;
export const isReady = (pr: Pr) => pr.state === "clean" && pr.ci === "SUCCESS" && pr.mergeable === "MERGEABLE" && !pr.isInMergeQueue;

/** What a clean, green PR can do next, by repository. */
export function nextStep(pr: Pr): { what: string; label?: string; verb?: string } {
  if (pr.isDraft) return { what: "Можно открывать из драфта.", label: "📂 Из драфта", verb: "ready" };
  if (pr.repo === NEURONET) return { what: "Можно в очередь.", label: "🚀 В очередь", verb: "queue" };
  if (pr.repo === ATF) return pr.reviewDecision === "APPROVED" ? { what: "Можно в очередь.", label: "🚀 В очередь", verb: "queue" } : { what: "Нужен апрув CODEOWNER." };
  if (pr.repo === AUTOMATIONS && /\[no auto-merge\]/i.test(pr.title)) return { what: "Можно вливать в main.", label: "🔀 Влить в main", verb: "merge" };
  return { what: SELF_MERGING.has(pr.repo) ? "Вольётся сам." : "Вливай на GitHub." };
}

/** Needs Facts only when the PR is ready, see isReady. */
export function decide(pr: Pr, facts?: Facts): Act[] {
  if (pr.isInMergeQueue || BUSY_STATES.has(pr.state) || pr.busy) return [];
  if (pr.paperclip && !isReady(pr)) return []; // two fixers on one PR fight
  if (pr.jobFailed) return [{ do: "worker", kind: "fix" }];
  // Every PR of his, xsolla/neuronet too: his standing request of 2026-11-06, made knowing its AGENTS.md rule.
  if (pr.state === "findings" || pr.state === "none" || pr.state === "stale") return [{ do: "reviews" }];
  if (pr.mergeable === "CONFLICTING") return [{ do: "worker", kind: "conflict" }];
  if (pr.ci && RED.has(pr.ci)) return [{ do: "worker", kind: "ci" }];
  if (pr.state === "ask") return [{ do: "card", kind: "ask", text: `🙋 <b>Нужно твоё решение</b>\n${link(pr)} ${esc(short(pr.title, 80))}\nВ комментариях вопрос к тебе.` }];
  if (!isReady(pr) || !facts) return []; // waiting for CI, or no facts: no card
  const step = nextStep(pr);
  const warn = facts.sensitive ? "\n⚠️ Трогает чувствительное: посмотри глазами." : facts.needsHuman ? "\n⚠️ На PR метка needs-human." : "";
  const text = `✅ <b>PR чистый</b>\n${link(pr)} ${esc(short(pr.title, 80))}\nРевью чистое, CI зелёный. ${step.what}${warn}`;
  return [{ do: "card", kind: "ready", text, ...(step.verb ? { button: { label: step.label!, data: `pr:${step.verb}:${ref(pr)}` } } : {}) }];
}

const REVIEW: Record<string, string> = {
  none: "ещё не было", stale: "устарело", running: "идёт", queued: "ждёт Codex", fixq: "ждёт правки", fixing: "Codex чинит",
  findings: "есть замечания", clean: "чистое", error: "упало", ask: "нужен ты",
};
const ciIcon = (ci: string | null) => (ci === "SUCCESS" ? "🟢" : ci && RED.has(ci) ? "🔴" : ci ? "⏳" : "—");
export const phase = (pr: Pr) => `ревью: ${REVIEW[pr.state] ?? pr.state}, CI ${ciIcon(pr.ci)}${pr.mergeable === "CONFLICTING" ? ", конфликт" : ""}`;

type Bucket = "ready" | "queue" | "work" | "stuck";
export function bucket(pr: Pr): Bucket {
  if (pr.isInMergeQueue) return "queue";
  if (isReady(pr)) return "ready";
  if (BUSY_STATES.has(pr.state)) return "work";
  if (pr.state === "error" || pr.state === "ask" || pr.jobFailed || pr.mergeable === "CONFLICTING" || (pr.ci && RED.has(pr.ci))) return "stuck";
  return "work";
}
const SECTIONS: [Bucket, string][] = [["ready", "🟢 Готовы"], ["stuck", "🔴 Застряли"], ["work", "🟡 В работе"], ["queue", "🚀 В очереди"]];
const line = (pr: Pr, title: number) => {
  const tail = [`ревью: ${REVIEW[pr.state] ?? pr.state}`, `CI ${ciIcon(pr.ci)}`, pr.rounds ? `раунд ${pr.rounds}` : "", pr.mergeable === "CONFLICTING" ? "конфликт" : "", pr.isDraft ? "draft" : "", pr.paperclip ? "Paperclip" : ""].filter(Boolean).join(" · ");
  return `${link(pr)}${title ? ` ${esc(short(pr.title, title))}` : ""}\n└ ${tail}`;
};

/** The PR list: one message, a link and a status per PR, buttons to open, restart and move on. */
export function board(prs: Pr[], when: string): { text: string; rows: Btn[][]; key: string } {
  const render = (title: number) => {
    const parts = [`📋 <b>Мои PR: ${prs.length}</b>`];
    for (const [b, head] of SECTIONS) {
      const list = prs.filter((p) => bucket(p) === b);
      if (list.length) parts.push(`<b>${head}</b>\n${list.map((p) => line(p, title)).join("\n")}`);
    }
    if (!prs.length) parts.push("Открытых PR нет.");
    return parts.join("\n\n");
  };
  const body = [render(46), render(0)].find((t) => t.length < 3900) ?? render(0).slice(0, 3900);
  const rows: Btn[][] = prs.map((p) => {
    const step = isReady(p) ? nextStep(p) : {};
    return [{ label: `🌐 ${name(p)}`, url: p.url }, { label: "🔁 Ревью", data: `u:review:${ref(p)}` }, ...(step.verb ? [{ label: step.label!, data: `u:${step.verb}:${ref(p)}` }] : [])];
  });
  rows.push([{ label: "🔄 Обновить", data: "u:refresh" }, { label: "🎛 Пульт", data: "u:panel" }]);
  return { text: `${body}\n\n<i>Обновлено ${when}</i>`, rows, key: body + JSON.stringify(rows) };
}

export type TickDeps = {
  paperclip: string;
  sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  seen: Record<string, string[]>;            // url -> `${kind}@${head}` already done, one per PR head
  known: Record<string, string>;             // url -> title of PRs seen open last tick
  card: (text: string, url: string, button?: Btn) => Promise<unknown>;
  report: (text: string) => Promise<unknown>;
  worker: (pr: Pr, kind: string) => Promise<unknown>;
  board?: (prs: Pr[]) => Promise<unknown>;
  log: (...a: unknown[]) => void;
};

const WEB = { "X-AIF": "1", "Content-Type": "application/json" };
export const reviewsOne = (paperclip: string, url: string) =>
  fetch(`${paperclip}/reviews/one`, { method: "POST", headers: WEB, body: JSON.stringify({ urls: [url] }) });
export const reviewsAll = (paperclip: string) => fetch(`${paperclip}/reviews/run`, { method: "POST", headers: WEB, body: "{}" });

export async function openPrs(paperclip: string) {
  const res = await fetch(`${paperclip}/reviews/state.json`);
  if (!res.ok) throw new Error(`reviews/state.json: ${res.status}`);
  const j = (await res.json()) as { prs: Pr[]; error?: string | null; conveyorOn?: boolean };
  for (const pr of j.prs) pr.paperclip = !!j.conveyorOn && pr.repo === ATF && /\bAIF-\d+/.test(pr.title);
  return j;
}

async function facts(pr: Pr, d: TickDeps): Promise<Facts | undefined> {
  const r = await d.sh(["gh", "pr", "view", pr.url, "--json", "labels,files"]);
  if (r.code !== 0) return undefined; // fail closed: no facts, no card
  const j = JSON.parse(r.out);
  return {
    sensitive: j.files.some((f: { path: string }) => SENSITIVE.test(f.path)),
    needsHuman: j.labels.some((l: { name: string }) => l.name === "needs-human"),
  };
}

export async function enqueue(pr: Pr, id: string, sh: TickDeps["sh"]) {
  return sh(["gh", "api", "graphql", "-f",
    "query=mutation($id:ID!,$oid:GitObjectID){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$oid}){mergeQueueEntry{position}}}",
    "-f", `id=${id}`, "-f", `oid=${pr.head}`]);
}

export async function tick(d: TickDeps) {
  const { prs, error } = await openPrs(d.paperclip);
  if (error) d.log("reviews state:", error); // the list is the last good copy, safe to act on
  for (const pr of prs) {
    d.seen[pr.url] = (d.seen[pr.url] ?? []).filter((k) => k.endsWith(`@${pr.head}`));
    const f = isReady(pr) ? await facts(pr, d) : undefined;
    for (const a of decide(pr, f)) {
      const key = `${a.do === "card" ? a.kind : a.do === "worker" ? `worker-${a.kind}` : a.do}@${pr.head}`;
      if (d.seen[pr.url]!.includes(key)) continue;
      d.seen[pr.url]!.push(key);
      if (a.do === "card") await d.card(a.text, pr.url, a.button);
      else if (a.do === "reviews") await reviewsOne(d.paperclip, pr.url);
      else await d.worker(pr, a.kind);
    }
  }
  const open = new Set(prs.map((p) => p.url));
  for (const [url, title] of Object.entries(d.known)) {
    if (open.has(url)) continue;
    const r = await d.sh(["gh", "pr", "view", url, "--json", "state", "-q", ".state"]);
    await d.report(`${r.out.trim() === "MERGED" ? "🎉 Влит" : "Закрыт"}: ${title}\n${url}`);
    delete d.known[url];
    delete d.seen[url];
  }
  for (const pr of prs) d.known[pr.url] = pr.title;
  await d.board?.(prs);
}

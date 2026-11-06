// PR conveyor. decide() and board() are pure; tick() turns the answers into actions. Quiet by design:
// reviews and fixes run in the background. The only message is "this PR is clean". Everything else lives in the list.
export type Pr = {
  url: string; repo: string; number: number; title: string; isDraft: boolean; isInMergeQueue: boolean;
  mergeable: string; ci: string | null; reviewDecision: string | null; baseRefName: string; head: string;
  state: string; rounds: number; busy: string | null; jobFailed: boolean;
  paperclip?: boolean; // a PR its coder opened, while the Paperclip conveyor is on: its agents own review and fixes
  gate?: Gate; red?: string[]; // from the checks that count, see gateOf; missing = read the overall rollup
};
export type Facts = { sensitive: boolean; needsHuman: boolean; ciFix?: boolean };
/** pass: can merge. approval: only an owner's approval is missing. noise: only a junk check blocks. */
export type Gate = "pass" | "pending" | "fail" | "approval" | "noise";
export type Check = { name: string; bucket: string };
export type Btn = { label: string; data?: string; url?: string };
export type Act = { do: "reviews" } | { do: "worker"; kind: "ci" | "conflict" | "fix" } | { do: "card"; kind: string; text: string; button?: Btn };

const BUSY_STATES = new Set(["running", "fixing", "queued", "fixq"]);
const RED = new Set(["FAILURE", "ERROR"]);
const NEURONET = "xsolla/neuronet";
const ATF = "xsolla/ai-task-factory";
const AUTOMATIONS = "xsolla/neuronet-automations";
const SELF_MERGING = new Set([AUTOMATIONS, "xsolla/mini-apps"]);
export const SENSITIVE = /^(\.deploy\/|\.github\/)|whitelist|secret/i;
const CI_PATH = /^(\.github\/|scripts\/ci\/)/;
const JUNK = /^xcr\/|xsolla code review/i;              // budget of $100 per repo runs out: red means nothing
const SECURITY = /secret scan|wiz .*scanner|security/i;  // counts even when GitHub does not require it
const APPROVAL = /^Code WorkType review$/;               // not a test: waits for an independent CODEOWNER approval

/** Only required and security checks count. Aikido and the like are advisory; red there means nothing. */
export function gateOf(all: Check[], required: Check[]): { gate: Gate; red: string[] } {
  const need = new Set(required.map((c) => c.name));
  const counted = all.filter((c) => need.has(c.name) || SECURITY.test(c.name));
  const red = counted.filter((c) => c.bucket === "fail" || c.bucket === "cancel");
  const real = red.filter((c) => !JUNK.test(c.name) && !APPROVAL.test(c.name));
  const names = red.map((c) => c.name);
  if (real.length) return { gate: "fail", red: real.map((c) => c.name) };
  if (counted.some((c) => c.bucket === "pending" && !JUNK.test(c.name))) return { gate: "pending", red: names };
  if (red.some((c) => APPROVAL.test(c.name))) return { gate: "approval", red: names };
  return { gate: red.length ? "noise" : "pass", red: names };
}
const gate = (pr: Pr): Gate => pr.gate ?? (pr.ci === "SUCCESS" ? "pass" : pr.ci && RED.has(pr.ci) ? "fail" : "pending");

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const name = (pr: Pr) => `${pr.repo.split("/")[1]}#${pr.number}`;
const ref = (pr: Pr) => `${pr.repo}#${pr.number}`;
const link = (pr: Pr) => `<a href="${esc(pr.url)}">${esc(name(pr))}</a>`;
export const isReady = (pr: Pr) => pr.state === "clean" && (gate(pr) === "pass" || gate(pr) === "approval") && pr.mergeable === "MERGEABLE" && !pr.isInMergeQueue;
/** A clean PR that only a bypass can land: a junk check blocks, or it repairs CI itself. */
const wantsFacts = (pr: Pr) => isReady(pr) || (pr.state === "clean" && pr.mergeable === "MERGEABLE" && !pr.isInMergeQueue && (gate(pr) === "noise" || gate(pr) === "fail"));

/** What a clean, green PR can do next, by repository. */
export function nextStep(pr: Pr): { what: string; label?: string; verb?: string } {
  if (pr.isDraft) return { what: "Можно открывать из драфта.", label: "📂 Из драфта", verb: "ready" };
  if (pr.repo === NEURONET) return { what: "Можно в очередь.", label: "🚀 В очередь", verb: "queue" };
  if (pr.repo === ATF) return gate(pr) === "approval" ? { what: "Нужен апрув CODEOWNER." } : { what: "Можно в очередь.", label: "🚀 В очередь", verb: "queue" };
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
  const why = gate(pr) === "noise" ? "Блокирует только XCR." : facts?.ciFix ? "Это починка CI/CD, а красный обязательный тест." : "";
  if (why && pr.state === "clean" && pr.mergeable === "MERGEABLE")
    return [{ do: "card", kind: "bypass", text: `✅ ${link(pr)} ревью чистое\n${esc(short(pr.title, 80))}\n${why} Можно байпас.`, button: { label: "⚡ Байпас", data: `pr:bypass:${ref(pr)}` } }];
  if (gate(pr) === "fail") return [{ do: "worker", kind: "ci" }];
  if (!isReady(pr) || !facts) return []; // waiting for CI, or no facts: no card
  const step = nextStep(pr);
  const warn = facts.sensitive ? "\n⚠️ Трогает чувствительное: посмотри глазами." : facts.needsHuman ? "\n⚠️ На PR метка needs-human." : "";
  const text = `✅ ${link(pr)} ревью чистое\n${esc(short(pr.title, 80))}\n${step.what}${warn}`;
  return [{ do: "card", kind: "ready", text, ...(step.verb ? { button: { label: step.label!, data: `pr:${step.verb}:${ref(pr)}` } } : {}) }];
}

const REVIEW: Record<string, string> = {
  none: "ещё не было", stale: "устарело", running: "идёт", queued: "ждёт Codex", fixq: "ждёт правки", fixing: "Codex чинит",
  findings: "есть замечания", clean: "чистое", error: "упало", ask: "нужен ты",
};
const ICON: Record<Gate, string> = { pass: "🟢", pending: "⏳", fail: "🔴", approval: "🟢 нужен апрув", noise: "🟡 только XCR" };
const ciIcon = (pr: Pr) => ICON[gate(pr)];
export const phase = (pr: Pr) => `ревью: ${REVIEW[pr.state] ?? pr.state}, тесты ${ciIcon(pr)}${pr.mergeable === "CONFLICTING" ? ", конфликт" : ""}`;

type Bucket = "ready" | "queue" | "work" | "stuck";
export function bucket(pr: Pr): Bucket {
  if (pr.isInMergeQueue) return "queue";
  if (isReady(pr)) return "ready";
  if (BUSY_STATES.has(pr.state)) return "work";
  if (pr.state === "error" || pr.state === "ask" || pr.jobFailed || pr.mergeable === "CONFLICTING" || gate(pr) === "fail") return "stuck";
  return "work";
}
const SECTIONS: [Bucket, string][] = [["ready", "🟢 Готовы"], ["stuck", "🔴 Застряли"], ["work", "🟡 В работе"], ["queue", "🚀 В очереди"]];
const line = (pr: Pr, title: number) => {
  const tail = [`ревью: ${REVIEW[pr.state] ?? pr.state}`, `тесты ${ciIcon(pr)}`, pr.rounds ? `раунд ${pr.rounds}` : "", pr.mergeable === "CONFLICTING" ? "конфликт" : "", pr.isDraft ? "draft" : "", pr.paperclip ? "Paperclip" : ""].filter(Boolean).join(" · ");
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
    const step = isReady(p) ? nextStep(p) : gate(p) === "noise" && p.state === "clean" ? { label: "⚡ Байпас", verb: "bypass" } : {};
    return [{ label: `🌐 ${name(p)}`, url: p.url }, { label: "🔁 Ревью", data: `u:review:${ref(p)}` }, ...(step.verb ? [{ label: step.label!, data: `u:${step.verb}:${ref(p)}` }] : [])];
  });
  rows.push([{ label: "🔄 Обновить", data: "u:refresh" }, { label: "🎛 Пульт", data: "u:panel" }]);
  return { text: `${body}\n\n<i>Обновлено ${when}</i>`, rows, key: body + JSON.stringify(rows) };
}

export type TickDeps = {
  paperclip: string;
  sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  seen: Record<string, string[]>;            // url -> `${kind}@${head}` already done, one per PR head
  card: (text: string, url: string, button?: Btn) => Promise<unknown>;
  worker: (pr: Pr, kind: string) => Promise<unknown>;
  board?: (prs: Pr[]) => Promise<unknown>;
  log: (...a: unknown[]) => void;
};

const WEB = { "X-AIF": "1", "Content-Type": "application/json" };
export const reviewsOne = (paperclip: string, url: string) =>
  fetch(`${paperclip}/reviews/one`, { method: "POST", headers: WEB, body: JSON.stringify({ urls: [url] }) });
export const reviewsAll = (paperclip: string) => fetch(`${paperclip}/reviews/run`, { method: "POST", headers: WEB, body: "{}" });

const gates = new Map<string, { head: string; ci: string | null; gate: Gate; red: string[] }>();
const parse = (r: { out: string }): Check[] | null => { try { return JSON.parse(r.out); } catch { return null; } };

/** Open PRs with their real gate. Settled answers are kept per head; a pending one is read again. */
export async function openPrs(paperclip: string, sh: TickDeps["sh"]) {
  const res = await fetch(`${paperclip}/reviews/state.json`);
  if (!res.ok) throw new Error(`reviews/state.json: ${res.status}`);
  const j = (await res.json()) as { prs: Pr[]; error?: string | null; conveyorOn?: boolean };
  await Promise.all(j.prs.map(async (pr) => {
    pr.paperclip = !!j.conveyorOn && pr.repo === ATF && /\bAIF-\d+/.test(pr.title);
    const old = gates.get(pr.url);
    if (old && old.head === pr.head && old.ci === pr.ci && old.gate !== "pending") return void Object.assign(pr, { gate: old.gate, red: old.red });
    const [a, b] = await Promise.all([sh(["gh", "pr", "checks", pr.url, "--json", "name,bucket"]), sh(["gh", "pr", "checks", pr.url, "--required", "--json", "name,bucket"])]);
    const all = parse(a), required = parse(b) ?? [];
    if (!all) return; // unknown: fall back to the rollup
    Object.assign(pr, gateOf(all, required));
    gates.set(pr.url, { head: pr.head, ci: pr.ci, gate: pr.gate!, red: pr.red! });
  }));
  return j;
}

async function facts(pr: Pr, d: TickDeps): Promise<Facts | undefined> {
  const r = await d.sh(["gh", "pr", "view", pr.url, "--json", "labels,files"]);
  if (r.code !== 0) return undefined; // fail closed: no facts, no card
  const j = JSON.parse(r.out);
  return {
    sensitive: j.files.some((f: { path: string }) => SENSITIVE.test(f.path)),
    needsHuman: j.labels.some((l: { name: string }) => l.name === "needs-human"),
    ciFix: j.files.length > 0 && j.files.every((f: { path: string }) => CI_PATH.test(f.path)),
  };
}

export async function enqueue(pr: Pr, id: string, sh: TickDeps["sh"]) {
  return sh(["gh", "api", "graphql", "-f",
    "query=mutation($id:ID!,$oid:GitObjectID){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$oid}){mergeQueueEntry{position}}}",
    "-f", `id=${id}`, "-f", `oid=${pr.head}`]);
}

export async function tick(d: TickDeps) {
  const { prs, error } = await openPrs(d.paperclip, d.sh);
  if (error) d.log("reviews state:", error); // the list is the last good copy, safe to act on
  for (const pr of prs) {
    d.seen[pr.url] = (d.seen[pr.url] ?? []).filter((k) => k.endsWith(`@${pr.head}`));
    const f = wantsFacts(pr) ? await facts(pr, d) : undefined;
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
  for (const url of Object.keys(d.seen)) if (!open.has(url)) delete d.seen[url];
  await d.board?.(prs);
}

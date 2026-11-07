// PR conveyor. decide() and board() are pure; tick() turns the answers into actions. Quiet by design:
// reviews and fixes run in the background. The only message is "this PR is clean". Everything else lives in the list.
import { esc } from "./tg";

export type Pr = {
  url: string; repo: string; number: number; title: string; isDraft: boolean; isInMergeQueue: boolean;
  mergeable: string; ci: string | null; reviewDecision: string | null; baseRefName: string; head: string;
  state: string; rounds: number; busy: string | null; jobFailed: boolean;
  paperclip?: boolean; // a PR its coder opened, while the Paperclip conveyor is on: its agents own review and fixes
  gate?: Gate; red?: string[]; // from the checks that count, see gateOf; missing = read the overall rollup
  ask?: string; // what Codex wants him to decide, while state is "ask"
};
export type Facts = { sensitive: boolean; needsHuman: boolean; ciFix?: boolean; github?: boolean };
/** pass: can merge. approval: only an owner's approval is missing. noise: only a junk check blocks. */
export type Gate = "pass" | "pending" | "fail" | "approval" | "noise";
export type Check = { name: string; bucket: string };
export type Btn = { label: string; data?: string; url?: string; style?: "success" | "danger" | "primary" };
export type Act = { do: "reviews" } | { do: "card"; kind: string; text: string; buttons?: Btn[] };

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
  // A red test does not hide what else stands in the way: ⚡ reads this list.
  if (real.length) return { gate: "fail", red: [...names.filter((n) => !JUNK.test(n)), ...counted.filter((c) => c.bucket === "pending" && SECURITY.test(c.name)).map((c) => c.name)] };
  if (counted.some((c) => c.bucket === "pending" && !JUNK.test(c.name))) return { gate: "pending", red: names };
  if (red.some((c) => APPROVAL.test(c.name))) return { gate: "approval", red: names };
  return { gate: red.length ? "noise" : "pass", red: names };
}
const gate = (pr: Pr): Gate => pr.gate ?? (pr.ci === "SUCCESS" ? "pass" : pr.ci && RED.has(pr.ci) ? "fail" : "pending");

export { esc };
export const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const name = (pr: Pr) => `${pr.repo.split("/")[1]}#${pr.number}`;
const ref = (pr: Pr) => `${pr.repo}#${pr.number}`;
export const link = (pr: Pr) => `<a href="${esc(pr.url)}">${esc(name(pr))}</a>`;
export const isReady = (pr: Pr) => pr.state === "clean" && (gate(pr) === "pass" || gate(pr) === "approval") && pr.mergeable === "MERGEABLE" && !pr.isInMergeQueue && pr.reviewDecision !== "CHANGES_REQUESTED";
/** A clean PR that only a bypass can land: a junk check blocks, or it repairs CI itself. */
const wantsFacts = (pr: Pr) => isReady(pr) || (pr.state === "clean" && pr.mergeable === "MERGEABLE" && !pr.isInMergeQueue && (gate(pr) === "noise" || gate(pr) === "fail"));

/** How a PR gets into its base. null: it lands by itself, or by hand on GitHub (a release to main is a merge commit). */
export function landing(pr: Pr): "queue" | "merge" | null {
  if (pr.repo === ATF || (pr.repo === NEURONET && pr.baseRefName === "staging")) return "queue";
  if (pr.repo === NEURONET || pr.repo === "xsolla/mini-apps" || (pr.repo === AUTOMATIONS && !/\[no auto-merge\]/i.test(pr.title))) return null; // the tag means something only in automations
  return "merge";
}
export const canLand = (pr: Pr) => isReady(pr) && !pr.isDraft && gate(pr) !== "approval";
/** Clean and mergeable, and only XCR stands in the way: 🚀 can never land it, ⚡ can. */
export const onlyXcr = (pr: Pr) => pr.state === "clean" && pr.mergeable === "MERGEABLE" && gate(pr) === "noise" && !!landing(pr) && !pr.isDraft && !pr.isInMergeQueue && pr.reviewDecision !== "CHANGES_REQUESTED";
/** The two cases he allowed: only XCR blocks, or a CI repair with a red test. Never past a red security check. */
export const canBypass = (pr: Pr, f?: Facts) => onlyXcr(pr) || (!!f?.ciFix && pr.state === "clean" && pr.mergeable === "MERGEABLE" && gate(pr) === "fail" && !!landing(pr) && !pr.isDraft
  && pr.reviewDecision !== "CHANGES_REQUESTED" && !!pr.red && !pr.red.some((c) => SECURITY.test(c) || APPROVAL.test(c))); // an unknown red refuses

/** What is broken for a worker to fix. A worker starts only on his press. */
export const stuck = (pr: Pr) => pr.paperclip || pr.isInMergeQueue || BUSY_STATES.has(pr.state) || pr.busy ? null
  : pr.state === "ask" ? "ask" : pr.jobFailed && pr.state !== "error" && pr.state !== "clean" ? "fix" : pr.mergeable === "CONFLICTING" ? "conflict" : gate(pr) === "fail" ? "ci" : pr.reviewDecision === "CHANGES_REQUESTED" ? "human" : null;

/** What he can press on a PR. Every move is his: nothing lands or starts on its own. */
export function moves(pr: Pr, waiting: boolean, ns: "u" | "pr"): Btn[] {
  if (pr.isInMergeQueue) return [];
  const b = (label: string, verb: string, style?: Btn["style"]) => ({ label, data: `${ns}:${verb}:${ref(pr)}`, ...(style ? { style } : {}) });
  const out: Btn[] = [];
  // On a repo that merges by itself, leaving draft is the merge: it is offered only once the PR is clean and green.
  if (pr.isDraft && (landing(pr) || isReady(pr))) out.push(b("📂 Из драфта", "ready", "primary"));
  if (waiting) out.push(b("✖️ Не вливать", "unland"));
  else if (landing(pr) && pr.mergeable !== "CONFLICTING" && !onlyXcr(pr)) out.push(b("🚀 Merge when ready", "land", "success"));
  if (onlyXcr(pr)) out.push({ label: "⚡ Байпас", data: bypassData(pr, ns), style: "danger" });
  if (stuck(pr)) out.push(b("🛠 Починить", "fix", "danger"));
  return out;
}
const bypassData = (pr: Pr, ns: string) => `${ns}:bypass:${ref(pr)}:${pr.head.slice(0, 7)}`; // the head he saw: a later push makes the button stale
const warning = (f?: Facts) => (f?.sensitive ? "⚠️ Трогает чувствительное: посмотри глазами." : f?.needsHuman ? "⚠️ На PR метка needs-human." : "");
/** He saw the warning on this card, so its 🚀 does not ask again. The button carries the head he saw. */
const seenWarning = (btns: Btn[], pr: Pr, ns: string, warn: string) => btns.map((b) => (warn && b.data?.startsWith(`${ns}:land:`) ? { ...b, data: `${ns}:go:${ref(pr)}:${pr.head.slice(0, 7)}` } : b));

/** What a clean, green PR can do next, in words. */
export function nextStep(pr: Pr) {
  if (pr.isDraft) return SELF_MERGING.has(pr.repo) && !landing(pr) ? "Откроешь из драфта, и он вольётся сам." : "Можно открывать из драфта.";
  if (gate(pr) === "approval") return "Нужен апрув CODEOWNER.";
  const how = landing(pr);
  return how === "queue" ? "Можно в очередь." : how === "merge" ? "Можно вливать." : SELF_MERGING.has(pr.repo) ? "Вольётся сам." : "Вливай на GitHub.";
}

/** Needs Facts only when the PR is ready, see isReady. A broken PR says nothing: it waits in the list for his 🛠. */
export function decide(pr: Pr, facts?: Facts): Act[] {
  if (pr.isInMergeQueue || BUSY_STATES.has(pr.state) || pr.busy || pr.jobFailed) return [];
  if (pr.paperclip && !isReady(pr)) return []; // two fixers on one PR fight
  // Every PR of his, xsolla/neuronet too: his standing request of 2026-11-06, made knowing its AGENTS.md rule.
  if (pr.state === "findings" || pr.state === "none" || pr.state === "stale") return [{ do: "reviews" }];
  if (pr.state === "ask") return [{ do: "card", kind: "ask", text: `❓ ${link(pr)} Codex спрашивает:\n${esc(short(pr.ask || "нужно твоё решение", 700))}\n\n🛠 отдаст вопрос рабочему.`, buttons: [{ label: "🛠 Починить", data: `pr:fix:${ref(pr)}`, style: "danger" }] }];
  if (pr.mergeable === "CONFLICTING") return [];
  const line = warning(facts), warn = line ? `\n${line}` : "";
  if (canBypass(pr, facts)) {
    const why = gate(pr) === "noise" ? "Блокирует только XCR." : "Это починка CI/CD, а красный обязательный тест.";
    return [{ do: "card", kind: "bypass", text: `✅ ${link(pr)} ревью чистое\n${esc(short(pr.title, 80))}\n${why} Можно байпас.${warn}`, buttons: [{ label: "⚡ Байпас", data: bypassData(pr, "pr"), style: "danger" }] }];
  }
  if (!isReady(pr) || !facts) return []; // waiting for CI, or no facts: no card
  const step = facts.github && !landing(pr) && pr.repo === AUTOMATIONS ? "Сам не вольётся: .github идёт только руками. Вливай на GitHub." : nextStep(pr);
  const buttons = seenWarning(moves(pr, false, "pr"), pr, "pr", warn);
  return [{ do: "card", kind: "ready", text: `✅ ${link(pr)} ревью чистое\n${esc(short(pr.title, 80))}\n${step}${warn}`, buttons }];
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
  if (isReady(pr) || onlyXcr(pr)) return "ready";
  if (BUSY_STATES.has(pr.state)) return "work";
  if (pr.state === "error" || pr.state === "ask" || (pr.jobFailed && pr.state !== "clean") || pr.mergeable === "CONFLICTING" || gate(pr) === "fail" || pr.reviewDecision === "CHANGES_REQUESTED") return "stuck";
  return "work";
}
const ORDER: Bucket[] = ["ready", "stuck", "work", "queue"];
const MANY_ROUNDS = 5; // Anton: three rounds are usually enough, more than five is a signal. A mark only: nothing stops.
const BADGE: Record<Bucket, string> = { ready: "🟢", stuck: "🔴", work: "🔵", queue: "🟡" };

/** The PR list: one button per PR with its number and title. Status and moves live on the PR's own card. */
export function board(prs: Pr[], when: string, waiting: string[] = [], stale = false): { text: string; rows: Btn[][]; key: string } {
  const count = (b: Bucket) => prs.filter((p) => bucket(p) === b).length;
  const head = prs.length
    ? `📋 <b>Мои PR: ${prs.length}</b>\n${ORDER.map((b) => `${BADGE[b]} ${count(b)}`).join(" · ")}\n\n🟢 готов · 🔴 застрял · 🔵 в работе · 🟡 в очереди\n📂 драфт · ⏳ вольётся сам · 🔂 много раундов\n\nНажми на PR: там статус и кнопки.`
    : "📋 <b>Мои PR: 0</b>\nОткрытых PR нет.";
  const rows: Btn[][] = ORDER.flatMap((b) => prs.filter((p) => bucket(p) === b)).map((p) =>
    [{ label: `${BADGE[bucket(p)]}${p.isDraft ? "📂" : ""}${waiting.includes(p.url) ? "⏳" : ""}${p.rounds > MANY_ROUNDS ? "🔂" : ""} ${name(p)} ${short(p.title, 30)}`, data: `u:open:${ref(p)}` }]);
  rows.push([{ label: "🔄 Обновить", data: "u:refresh" }, { label: "🎛 Пульт", data: "u:panel" }]);
  const warn = stale ? "\n\n⚠️ GitHub не ответил: список старый." : "";
  return { text: `${head}${warn}\n\n<i>Обновлено ${when}</i>`, rows, key: head + warn + JSON.stringify(rows) };
}

/** What a PR is waiting for, in one line. What is broken comes first: a pressed 🚀 does not fix it. */
function hint(pr: Pr, waiting: boolean) {
  const broken = stuck(pr);
  if (pr.isInMergeQueue) return "Стоит в очереди на мерж.";
  if (pr.busy) return `Сейчас занят: ${pr.busy}.`;
  if (pr.paperclip && !isReady(pr)) return "Этим PR занимается Paperclip.";
  if (pr.state === "error") return "Ревью упало. Жми 🔁 Ревью.";
  if (pr.state === "ask") return pr.ask ? `Codex спрашивает: ${pr.ask}` : "Codex ждёт твоего решения.";
  if (broken) return `${broken === "conflict" ? "Конфликт с базой" : broken === "ci" ? "Тесты красные" : broken === "human" ? "Человек просит правки" : "Codex не закрыл замечания"}. Жми 🛠 Починить.`;
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "Человек просит правки.";
  if (onlyXcr(pr)) return "Блокирует только XCR. Жми ⚡ Байпас.";
  if (waiting) return "Вольётся сам, когда будет готов.";
  if (isReady(pr)) return nextStep(pr);
  if (pr.state === "fixing" || pr.state === "fixq") return "Codex чинит замечания.";
  if (BUSY_STATES.has(pr.state)) return "Идёт ревью.";
  if (pr.state === "none" || pr.state === "stale" || pr.state === "findings") return "Ревью скоро запустится.";
  return gate(pr) === "pending" ? (pr.ci ? "Ждём тесты." : "Проверок нет: вливай на GitHub.") : phase(pr);
}

/** One PR opened from the list: what it is, where it stands, one button per move. */
export function prCard(pr: Pr, waiting: boolean, when: string, o: { note?: string; facts?: Facts; topic?: string } = {}): { text: string; rows: Btn[][] } {
  const warn = warning(o.facts);
  const text = [
    `${BADGE[bucket(pr)]} <b>${link(pr)}</b>`, esc(short(pr.title, 200)), "",
    `${pr.isDraft ? "📂 Драфт" : "📬 Не драфт"} → ${esc(pr.baseRefName)}`,
    `Ревью: ${REVIEW[pr.state] ?? esc(pr.state)}${pr.rounds ? `, раунд ${pr.rounds}` : ""}`,
    ...(pr.rounds > MANY_ROUNDS ? ["🔂 Много раундов: проверь подход или размер."] : []),
    `Тесты: ${ciIcon(pr)}`,
    ...(pr.red?.length ? [`Красные: ${esc(pr.red.slice(0, 3).join(", "))}`] : []), "",
    `<b>${esc(hint(pr, waiting))}</b>`, ...(warn ? [warn] : []), ...(o.note ? ["", `→ <b>${esc(o.note)}</b>`] : []), "", `<i>Обновлено ${when}</i>`,
  ].join("\n");
  return { text, rows: [
    ...seenWarning(moves(pr, waiting, "u"), pr, "u", warn).map((b) => [b]),
    ...(o.topic ? [[{ label: "💬 Рабочий", url: o.topic }]] : []),
    [{ label: "🔁 Ревью", data: `u:review:${ref(pr)}` }, { label: "🌐 GitHub", url: pr.url }],
    [{ label: "⬅️ Все PR", data: "u:refresh" }, { label: "🔄 Обновить", data: `u:open:${ref(pr)}` }],
  ] };
}

export type Run = { on?: boolean; ended?: string; why?: string };
export type TickDeps = {
  paperclip: string;
  sh: (cmd: string[]) => Promise<{ code: number; out: string }>;
  seen: Record<string, string[]>;            // url -> `${kind}@${head}` already done, one per PR head
  asked?: Record<string, string>;            // url -> the Codex question he already got: the same words on a new head are no news
  card: (text: string, url: string, buttons?: Btn[], kind?: string) => Promise<unknown>;
  run?: (run: Run) => Promise<unknown>;      // the review conveyor's own state: it can stop by itself
  waiting?: string[];                        // PRs he pressed 🚀 on: they land by themselves, no clean card
  stopped?: () => boolean;                   // /off while this tick runs: no further side effect
  board?: (prs: Pr[], stale: boolean) => Promise<unknown>;
  log: (...a: unknown[]) => void;
};

const WEB = { "X-AIF": "1", "Content-Type": "application/json" };
export const reviewsOne = (paperclip: string, url: string) =>
  fetch(`${paperclip}/reviews/one`, { method: "POST", headers: WEB, body: JSON.stringify({ urls: [url] }) });
export const reviewsAll = (paperclip: string) => fetch(`${paperclip}/reviews/run`, { method: "POST", headers: WEB, body: "{}" });

const gates = new Map<string, { head: string; ci: string | null; gate: Gate; red: string[] }>();
const parseJson = (r: { out: string }) => { try { return JSON.parse(r.out); } catch { return null; } };
const parse = (r: { out: string }): Check[] | null => parseJson(r);

/** cached: a screen, no GitHub at all. fresh: only these PRs, read anew, before anything lands. Neither: the tick. */
export type Read = { cached?: boolean; fresh?: string[] };
/** Open PRs with their real gate. Settled answers are kept per head; a pending one is read again. */
export async function openPrs(paperclip: string, sh: TickDeps["sh"], read: Read = {}) {
  const res = await fetch(`${paperclip}/reviews/state.json`);
  if (!res.ok) throw new Error(`reviews/state.json: ${res.status}`);
  const j = (await res.json()) as { prs: Pr[]; error?: string | null; conveyorOn?: boolean; run?: Run };
  await Promise.all(j.prs.map(async (pr) => {
    pr.paperclip = !!j.conveyorOn && pr.repo === ATF && /\bAIF-\d+/.test(pr.title);
    const old = gates.get(pr.url), fresh = !!read.fresh?.includes(pr.url), quick = read.cached || (read.fresh && !fresh);
    const same = old && old.head === pr.head && old.ci === pr.ci;
    if (!fresh && same && (quick || old.gate !== "pending")) return void Object.assign(pr, { gate: old.gate, red: old.red });
    if (quick) return; // nothing known for this head: the overall rollup speaks
    const [a, b] = await Promise.all([sh(["gh", "pr", "checks", pr.url, "--json", "name,bucket"]), sh(["gh", "pr", "checks", pr.url, "--required", "--json", "name,bucket"])]);
    const all = parse(a), required = parse(b), none = /no required checks/i.test(b.out);
    if (fresh && !all) return void (pr.gate = "pending"); // about to land on it: unknown is not green
    if (!all || (!required?.length && !none && pr.ci !== "SUCCESS")) return; // unknown or not reported yet: the rollup never says green early
    Object.assign(pr, gateOf(all, required ?? []));
    gates.set(pr.url, { head: pr.head, ci: pr.ci, gate: pr.gate!, red: pr.red! });
  }));
  return j;
}

const knownFacts = new Map<string, { head: string; f: Facts }>();
/** What was read last for this head: a card shows it at once, without GitHub. */
export const seenFacts = (pr: Pr) => { const k = knownFacts.get(pr.url); return k?.head === pr.head ? k.f : undefined; };
export async function facts(pr: Pr, sh: TickDeps["sh"]): Promise<Facts | undefined> {
  const r = await sh(["gh", "pr", "view", pr.url, "--json", "labels,files"]);
  const j = r.code === 0 ? parseJson(r) : null;
  if (!j?.files) return undefined; // fail closed: no facts, no card
  const f = {
    sensitive: j.files.some((f: { path: string }) => SENSITIVE.test(f.path)),
    needsHuman: j.labels.some((l: { name: string }) => l.name === "needs-human"),
    ciFix: j.files.length > 0 && j.files.every((f: { path: string }) => CI_PATH.test(f.path)),
    github: j.files.some((f: { path: string }) => f.path.startsWith(".github/")),
  };
  knownFacts.set(pr.url, { head: pr.head, f });
  return f;
}

export async function enqueue(pr: Pr, id: string, sh: TickDeps["sh"]) {
  return sh(["gh", "api", "graphql", "-f",
    "query=mutation($id:ID!,$oid:GitObjectID){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$oid}){mergeQueueEntry{position}}}",
    "-f", `id=${id}`, "-f", `oid=${pr.head}`]);
}

export async function tick(d: TickDeps) {
  const { prs, error, run } = await openPrs(d.paperclip, d.sh);
  if (error) d.log("reviews state:", error); // the list is the last good copy: fine for cards, not for landing
  if (run) await d.run?.(run);
  if (error && !prs.length) return; // an empty failed read says nothing about any PR
  for (const pr of prs) {
    if (d.stopped?.()) return;
    d.seen[pr.url] = (d.seen[pr.url] ?? []).filter((k) => k.endsWith(`@${pr.head}`));
    const f = wantsFacts(pr) ? await facts(pr, d.sh) : undefined;
    for (const a of decide(pr, f)) {
      const key = `${a.do === "card" ? a.kind : a.do}@${pr.head}`;
      if (d.stopped?.() || d.seen[pr.url]?.includes(key) || (a.do === "card" && a.kind !== "bypass" && d.waiting?.includes(pr.url))) continue;
      const repeat = a.do === "card" && a.kind === "ask" && !!d.asked && d.asked[pr.url] === pr.ask;
      if (repeat) { /* the card he has still stands */ }
      else if (a.do === "card") await d.card(a.text, pr.url, a.buttons, a.kind);
      else if (!(await reviewsOne(d.paperclip, pr.url)).ok) continue;
      if (a.do === "card" && a.kind === "ask" && d.asked) d.asked[pr.url] = pr.ask ?? "";
      (d.seen[pr.url] ??= []).push(key); // after the send: a failed one is tried again next tick
    }
  }
  const open = new Set(prs.map((p) => p.url));
  for (const url of Object.keys(d.seen)) if (!open.has(url)) { delete d.seen[url]; if (d.asked) delete d.asked[url]; }
  await d.board?.(prs, !!error);
}

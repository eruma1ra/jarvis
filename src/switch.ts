// /off and /on. Everything is injected so tests never touch the real services.
import type { Sessions } from "./sessions";

export type Snapshot = {
  at: number; sessions: string[]; conveyorOn: boolean | null; reviewsRun: { on: boolean; only?: string[] | null } | null;
  bg: string[]; crons: Record<string, boolean>;
};
export type CronResult = Record<string, { was: boolean; ok: boolean; note?: string }>;
export type SwitchDeps = {
  paperclip: string; sessions: Sessions; say: (text: string) => Promise<unknown>;
  getSnapshot: () => Snapshot | null; setSnapshot: (s: Snapshot | null) => void;
  resume: (keys: string[]) => void;
  claude: (args: string[]) => Promise<{ code: number; out: string }>;
  stopCodex: () => Promise<unknown>;
  crons: (on: boolean, ids?: string[]) => Promise<CronResult>;
};

const WEB = { "X-AIF": "1", "Content-Type": "application/json" };
export const post = async (base: string, path: string, body: unknown = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: WEB, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
};
const line = async (name: string, f: () => Promise<unknown>) => {
  try { await f(); return `✓ ${name}`; } catch (e) { return `✗ ${name}: ${String(e).slice(0, 160)}`; }
};

export async function off(d: SwitchDeps) {
  if (d.getSnapshot()) return void (await d.say("Уже выключено."));
  // The flag goes first: nothing starts while the rest is stopping.
  const snap: Snapshot = { at: Date.now(), sessions: [], conveyorOn: null, reviewsRun: null, bg: [], crons: {} };
  d.setSnapshot(snap);
  snap.sessions = await d.sessions.abortAll();
  d.setSnapshot(snap);
  const out = [`✓ Сессии: прервано ${snap.sessions.length}`, await line("Рабочие Codex", d.stopCodex)];
  try {
    const st = (await (await fetch(`${d.paperclip}/reviews/state.json`, { signal: AbortSignal.timeout(30_000) })).json()) as any;
    snap.conveyorOn = st.conveyorOn ?? null;
    snap.reviewsRun = st.run ?? null;
    const queued = (st.prs ?? []).filter((p: any) => p.isInMergeQueue).map((p: any) => `${String(p.repo).split("/")[1]}#${p.number}`);
    if (queued.length) out.push(`⚠️ Уже в очереди GitHub, вольются сами: ${queued.join(", ")}`);
  } catch (e) { out.push(`✗ Состояние Paperclip: ${String(e).slice(0, 120)}`); }
  out.push(await line("PR-конвейер", () => post(d.paperclip, "/reviews/stop")));
  out.push(await line("Paperclip", () => post(d.paperclip, "/conveyor/power", { on: false })));
  const agents = await d.claude(["agents", "--json"]);
  try {
    for (const a of JSON.parse(agents.out) as { id?: string; kind: string; state?: string }[])
      if (a.kind === "background" && a.id && !/failed|stopped|exited|completed|done/.test(a.state ?? "")) {
        const r = await d.claude(["stop", a.id]);
        if (r.code === 0) snap.bg.push(a.id);
        else out.push(`✗ Фоновая ${a.id}: ${r.out.slice(0, 120)}`);
      }
    out.push(`✓ Фоновые сессии: остановлено ${snap.bg.length}`);
  } catch (e) { out.push(`✗ Фоновые сессии: ${String(e).slice(0, 120)}`); }
  d.setSnapshot(snap);
  await d.say(`Выключено.\n${out.join("\n")}`);
  try {
    const r = await d.crons(false);
    snap.crons = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.was]));
    d.setSnapshot(snap);
    await d.say(`Кроны:\n${report(r)}`);
  } catch (e) { await d.say(`✗ Кроны на гейтвее не выключены: ${String(e).slice(0, 200)}`); }
}

const report = (r: CronResult) => Object.entries(r).map(([id, v]) => `${v.ok ? "✓" : "✗"} ${id.slice(0, 8)}${v.note ? ` ${v.note}` : ""}`).join("\n");

export async function on(d: SwitchDeps) {
  const snap = d.getSnapshot();
  if (!snap) return void (await d.say("Уже включено."));
  d.setSnapshot(null);
  const out: string[] = [];
  if (snap.conveyorOn) out.push(await line("Paperclip", () => post(d.paperclip, "/conveyor/power", { on: true })));
  else if (snap.conveyorOn === null) out.push("✗ Paperclip: состояние до /off неизвестно, включи на его странице");
  if (snap.reviewsRun?.on) out.push(await line("PR-конвейер", () => post(d.paperclip, "/reviews/run", { urls: snap.reviewsRun!.only ?? [] })));
  d.resume(snap.sessions);
  out.push(`✓ Сессии: продолжают ${snap.sessions.length}`);
  for (const id of snap.bg) {
    const r = await d.claude(["respawn", id]);
    out.push(r.code === 0 ? `✓ Фоновая ${id}` : `✗ Фоновая ${id}: ${r.out.slice(0, 120)}`);
  }
  await d.say(`Включено.\n${out.join("\n")}`);
  const ids = Object.entries(snap.crons).filter(([, was]) => was).map(([id]) => id);
  if (!ids.length) return;
  try { await d.say(`Кроны:\n${report(await d.crons(true, ids))}`); }
  catch (e) { await d.say(`✗ Кроны на гейтвее не включены: ${String(e).slice(0, 200)}`); }
}

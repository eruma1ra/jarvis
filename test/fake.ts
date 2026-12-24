// A fake Telegram, a fake Paperclip and a scripted query for end-to-end tests.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, newState, type AppDeps } from "../src/app";
import type { Hub } from "../src/github";
import { telegram } from "../src/tg";

export const OWNER = 7, GROUP = -100, STRANGER = 9;
export const topics = { work: 2, pr: 3, questions: 4, alerts: 5, factory: 6, infra: 7, models: 8, tickets: 9, inbox: 10, cloud: 12, finish: 13 };

export function fakeTelegram() {
  const calls: { method: string; p: any }[] = [];
  let updates: any[] = [], msg = 100, topic = 50, fail429 = 0;
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.includes("/file/bot")) return new Response("image"); // the file itself
    const method = url.pathname.split("/").pop()!;
    const p = (await req.json()) as any;
    if (method === "getUpdates") {
      const out = updates.filter((u) => u.update_id >= (p.offset ?? 0));
      updates = out;
      return Response.json({ ok: true, result: out });
    }
    if (fail429 > 0) { fail429--; return Response.json({ ok: false, description: "Too Many Requests", parameters: { retry_after: 0 } }, { status: 429 }); }
    calls.push({ method, p });
    if (method === "getFile") return Response.json({ ok: true, result: { file_path: "photos/shot.jpg" } });
    if (method === "createForumTopic") return Response.json({ ok: true, result: { message_thread_id: ++topic, name: p.name } });
    return Response.json({ ok: true, result: { message_id: ++msg } });
  } });
  let id = 1;
  const text = (t: string, o: any = {}) => ({ update_id: id++, message: { from: { id: OWNER }, chat: { id: GROUP }, text: t, ...o } });
  return {
    base: `http://127.0.0.1:${srv.port}`, calls, stop: () => srv.stop(true), text,
    push: (...u: any[]) => updates.push(...u),
    tooMany: (n: number) => { fail429 = n; },
    press: (data: string, from = OWNER) => ({ update_id: id++, callback_query: { id: "cb", from: { id: from }, data, message: { message_id: 1, chat: { id: GROUP } } } }),
    sent: (thread?: number) => calls.filter((c) => c.method === "sendMessage" && c.p.message_thread_id === thread).map((c) => c.p.text as string),
    buttons: () => calls.filter((c) => c.p.reply_markup && !String(c.p.text).startsWith("⏸")).at(-1)?.p.reply_markup.inline_keyboard.flat() as any[],
  };
}

/** The warm GitHub client for tests: answers through the same `sh` the test scripted. The id of a PR is its url. */
export function shHub(sh: AppDeps["sh"], prs: () => any[]): Hub {
  const json = (r: { out: string }) => { try { return JSON.parse(r.out); } catch { return null; } };
  return {
    async read(urls) {
      const out: Awaited<ReturnType<Hub["read"]>> = new Map();
      await Promise.all(urls.map(async (url) => {
        const [a, b, f] = await Promise.all([sh(["gh", "pr", "checks", url, "--json", "name,bucket"]), sh(["gh", "pr", "checks", url, "--required", "--json", "name,bucket"]), sh(["gh", "pr", "view", url, "--json", "labels,files"])]);
        const all = json(a), info = json(f);
        if (all) out.set(url, { id: url, state: prs().find((p) => p.url === url)?.prState ?? "OPEN", head: prs().find((p) => p.url === url)?.head, checks: all, required: (json(b) ?? []).map((c: any) => c.name), labels: (info?.labels ?? []).map((l: any) => l.name), files: (info?.files ?? []).map((x: any) => x.path), moreChecks: false, moreFiles: false });
      }));
      return out;
    },
    ready: async (id) => { const r = await sh(["gh", "pr", "ready", id]); return { ok: r.code === 0, out: r.out }; },
    enqueue: async (id, head) => { const r = await sh(["gh", "api", "graphql", id, head]); return { ok: r.code === 0, out: r.out }; },
  };
}

export function fakePaperclip(prs: any[] = []) {
  const hits: string[] = [];
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const u = new URL(req.url);
    if (req.method === "GET") return Response.json({ prs, run: { on: false }, conveyorOn: true });
    if (req.headers.get("X-AIF") !== "1") return new Response("forbidden", { status: 403 });
    hits.push(`${u.pathname} ${await req.text()}`);
    return Response.json({ ok: true });
  } });
  return { base: `http://127.0.0.1:${srv.port}`, hits, stop: () => srv.stop(true) };
}

/** Each user message runs the handler; what it yields goes to the session loop. */
export function fakeQuery(turn: (text: string, options: any) => AsyncGenerator<any> | any[]) {
  const started: any[] = [];
  const query = ({ prompt, options }: any) => {
    started.push(options);
    return (async function* () {
      yield { type: "system", subtype: "init", session_id: options.resume ?? `s${started.length}` };
      for await (const m of prompt) {
        if (options.abortController.signal.aborted) throw new Error("aborted");
        const text = m.message.content;
        for await (const out of turn(text, options) as any) yield out;
      }
    })();
  };
  return { query, started };
}

export const result = (text: string) => ({ type: "result", subtype: "success", result: text });

export function harness(o: { turn?: (text: string, options: any) => any; prs?: any[]; crons?: AppDeps["crons"]; sh?: AppDeps["sh"]; signedIn?: AppDeps["signedIn"]; spare?: AppDeps["spare"]; forget?: AppDeps["forget"]; state?: any; alerts?: AppDeps["alerts"]; tickets?: AppDeps["tickets"]; papercuts?: AppDeps["papercuts"]; said?: AppDeps["said"]; exit?: AppDeps["exit"]; booted?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-"));
  mkdirSync(join(dir, "Job/core"), { recursive: true });
  mkdirSync(join(dir, "brief"));
  writeFileSync(join(dir, "brief/coordinator.md"), "c");
  writeFileSync(join(dir, "brief/worker.md"), "w");
  writeFileSync(join(dir, "brief/factory.md"), "причину");
  writeFileSync(join(dir, "brief/control.md"), "контроль");
  for (const f of ["infra", "models", "tickets", "inbox", "finish"]) writeFileSync(join(dir, `brief/${f}.md`), f);
  writeFileSync(join(dir, "brief/jira.md"), "jira");
  writeFileSync(join(dir, "brief/jarvis.md"), "jarvis");
  const tgFake = fakeTelegram(), pc = fakePaperclip(o.prs);
  const tg = telegram("TOKEN", () => GROUP, tgFake.base, () => Promise.resolve());
  const q = fakeQuery(o.turn ?? (async function* (t) { yield result(`эхо: ${t}`); }));
  const state = { ...newState(), ...o.state };
  let away = false;
  const cronCalls: any[] = [], shCalls: string[][] = [];
  const sh: AppDeps["sh"] = o.sh ?? (async (c) => { shCalls.push(c); return { code: 0, out: c.includes("agents") ? "[]" : "" }; });
  const app = createApp({
    cfg: { ownerId: OWNER, groupId: GROUP, topics, timeZone: "Asia/Vladivostok" }, state, save() {}, tg, query: q.query as any, env: () => ({}), briefDir: join(dir, "brief"),
    jobDir: join(dir, "Job"), idleMs: 60_000, paperclip: pc.base, log() {}, ...((o as any).files ? { files: (o as any).files } : {}), ...((o as any).hear ? { hear: (o as any).hear } : {}), ...((o as any).inbox ? { inbox: (o as any).inbox } : {}), ...((o as any).jiraComments ? { jiraComments: (o as any).jiraComments } : {}),
    sh, signedIn: o.signedIn ?? (async () => true), spare: o.spare ?? (() => false), forget: o.forget, hub: shHub(sh, () => o.prs ?? []),
    crons: o.crons ?? (async (on, ids) => { cronCalls.push({ on, ids }); return { aaaaaaaa: { was: true, ok: true } }; }),
    away: { get: () => away, set: (v) => { away = v; } }, ...(o.alerts ? { alerts: o.alerts } : {}), ...((o as any).reflect ? { reflect: (o as any).reflect } : {}), ...((o as any).chat ? { chat: (o as any).chat } : {}), ...((o as any).say ? { say: (o as any).say } : {}), ...((o as any).judge ? { judge: (o as any).judge } : {}), ...((o as any).cloud ? { cloud: (o as any).cloud } : {}), ...(o.tickets ? { tickets: o.tickets } : {}), ...(o.papercuts ? { papercuts: o.papercuts } : {}), ...(o.said ? { said: o.said } : {}), ...(o.exit ? { exit: o.exit } : {}), ...(o.booted ? { booted: o.booted } : {}),
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await Bun.sleep(5); await app.idle(); };
  return { app, tg: tgFake, pc, q, state, cronCalls, shCalls, settle, dir, jobDir: join(dir, "Job"), stop() { tgFake.stop(); pc.stop(); } };
}

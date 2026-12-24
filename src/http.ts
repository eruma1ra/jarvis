// Local API for hooks and scripts. 127.0.0.1 only, token in a header.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import type { Question } from "./cards";
import type { App, AppDeps, Topics } from "./app";

const ACTIONS: Record<string, string> = { commit: "Закоммить", create_pr: "Создай PR", merge: "Влей", fix_ci: "Почини CI", address_comments: "Разбери комментарии", resolve_conflicts: "Разреши конфликты", verify: "Проверь" };

/** The question a chat ended its turn with: the next-step box (wrap_up: ask + buttons), else a last paragraph that ends with "?".
 *  ponytail: the last 400 KB of the transcript; a turn longer than that after the question reads as no question. */
export function question(path?: string): { ask: string; recap: string; labels: string[] } | undefined {
  if (!path) return undefined;
  let box: { ask: string; recap: string; labels: string[] } | undefined, said = "";
  try {
    const size = statSync(path).size, n = Math.min(size, 400_000), buf = Buffer.alloc(n), fd = openSync(path, "r");
    try { readSync(fd, buf, 0, n, size - n); } finally { closeSync(fd); }
    for (const line of buf.toString("utf8").split("\n").slice(n < size ? 1 : 0)) {
      let m: any;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.isSidechain || !m.message) continue;
      const parts: any[] = Array.isArray(m.message.content) ? m.message.content : [{ type: "text", text: String(m.message.content ?? "") }];
      if (m.type === "user" && !m.isMeta && parts.some((b) => b.type === "text" && b.text?.trim())) { box = undefined; said = ""; } // a new turn: what was asked before is over
      if (m.type !== "assistant") continue;
      for (const b of parts) {
        if (b.type === "text" && b.text?.trim()) said = b.text.trim();
        if (b.type === "tool_use" && String(b.name).endsWith("wrap_up")) box = !b.input?.ask ? undefined : { ask: String(b.input.ask), recap: String(b.input.recap ?? ""),
          labels: (b.input.actions ?? []).map((a: any) => String(a.action ? ACTIONS[a.action] ?? "" : a.label ?? "")).filter(Boolean) };
      }
    }
  } catch { return undefined; }
  if (box) return box;
  const last = said.split(/\n\s*\n/).at(-1)?.trim() ?? "";
  return last.endsWith("?") ? { ask: last.length > 600 ? `…${last.slice(-600)}` : last, recap: "", labels: [] } : undefined;
}

type Deps = Pick<AppDeps, "cfg" | "tg" | "away" | "sh"> & { off?: () => boolean; say?: (to: string, message: string) => Promise<void> };
export function serve(app: App, d: Deps, token: string, port = 3212) {
  const topics = d.cfg.topics;
  /** A turn of one of his chats ended, or he wrote into it. A question at the end of a turn becomes a card in Вопросы; his answer goes back into the chat. */
  async function chat(b: { session_id?: string; transcript_path?: string; hook_event_name?: string }) {
    const id = b.session_id;
    if (!id) return;
    await app.cards.cancel((c) => c.key === id); // the chat moved on: its old question is over
    if (b.hook_event_name !== "Stop" || d.off?.() || (d.cfg.asksInApp && !d.away.get())) return;
    const q = question(b.transcript_path);
    if (!q) return;
    const r = await d.sh(["claude", "agents", "--json"]).catch(() => ({ code: 1, out: "[]" }));
    let name: string | undefined;
    try { name = (JSON.parse(r.out) as { sessionId?: string; name?: string }[]).find((a) => a.sessionId === id)?.name; } catch {}
    if (!name) return; // not one of his live chats: nowhere to bring the answer
    app.log("ask", name, q.ask.slice(0, 80));
    const a = (await app.cards.ask(topics.questions, [{ question: q.ask, options: q.labels.map((label) => ({ label })) }], `Чат «${name}»\n${q.recap ? `💬 ${q.recap}\n\n` : ""}`, false, { key: id }))?.[q.ask];
    if (!a) return;
    await d.say!(name, `Ответ владельца из Telegram на твой вопрос «${q.ask.slice(0, 200)}»:\n\n${a}`)
      .catch((e) => d.tg.send(topics.questions, `⚠️ Ответ не дошёл до чата «${name}»: ${String(e).slice(0, 200)}. Ответь в самом чате.`));
  }
  async function from(b: { session_id?: string; cwd?: string }) {
    const r = await d.sh(["claude", "agents", "--json"]).catch(() => ({ code: 1, out: "[]" }));
    let name: string | undefined;
    try { name = (JSON.parse(r.out) as { sessionId?: string; name?: string }[]).find((a) => a.sessionId === b.session_id)?.name; } catch {}
    return `Чат «${name ?? b.cwd?.split("/").pop() ?? "?"}»:\n`;
  }
  /** What the chat said just before it asked: the last text it wrote, short. */
  function context(path?: string) {
    if (!path) return "";
    try {
      for (const l of readFileSync(path, "utf8").trimEnd().split("\n").slice(-200).reverse()) {
        const m = JSON.parse(l);
        if (m.type !== "assistant") continue;
        const t = (m.message?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
        if (t) return `💬 ${t.length > 400 ? t.slice(0, 400) + "…" : t}\n\n`;
      }
    } catch {}
    return "";
  }
  return Bun.serve({
    hostname: "127.0.0.1", port, idleTimeout: 0,
    async fetch(req) {
      if (req.headers.get("x-jarvis-token") !== token) return new Response("forbidden", { status: 403 });
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/status") return new Response(await app.status());
      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const b = (await req.json()) as any;
      if (path === "/chat") { void chat(b).catch((e) => app.log("chat", String(e))); return new Response(null, { status: 204 }); }
      if (path === "/ask") {
        if (d.cfg.asksInApp && !d.away.get()) return new Response(null, { status: 204 }); // his switch: questions stay in the app unless away
        const answers = await app.cards.ask(topics.questions, b.tool_input.questions as Question[], `${await from(b)}${context(b.transcript_path)}`, true);
        if (!answers) return new Response(null, { status: 204 });
        return Response.json({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...b.tool_input, answers } } });
      }
      if (path === "/approve") { // a permission window in a Desktop chat: while he is away it is a card
        if (!d.away.get()) return new Response(null, { status: 204 });
        const a = await app.cards.approve(topics.questions, `${await from(b)}${b.tool_name}\n\n${JSON.stringify(b.tool_input ?? {}).slice(0, 1500)}`, { desktop: true });
        return Response.json({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: a.yes ? "allow" : "deny", ...(a.yes ? {} : { message: a.said ? `Владелец ответил из Telegram: ${a.said}` : "Владелец запретил из Telegram." }) } } });
      }
      if (path === "/post") {
        const thread = topics[b.topic as keyof Topics];
        if (!thread || typeof b.text !== "string") return new Response("bad topic or text", { status: 400 });
        const rows = Array.isArray(b.buttons) ? [b.buttons.filter((x: any) => x.url).map((x: any) => ({ label: String(x.label), url: String(x.url) }))] : undefined;
        await d.tg.send(thread, b.text, rows);
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });
}

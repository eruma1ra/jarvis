// Local API for hooks and scripts. 127.0.0.1 only, token in a header.
import type { Question } from "./cards";
import type { App, AppDeps, Topics } from "./app";

export function serve(app: App, d: Pick<AppDeps, "cfg" | "tg" | "away" | "sh">, token: string, port = 3212) {
  const topics = d.cfg.topics;
  async function from(b: { session_id?: string; cwd?: string }) {
    const r = await d.sh(["claude", "agents", "--json"]).catch(() => ({ code: 1, out: "[]" }));
    let name: string | undefined;
    try { name = (JSON.parse(r.out) as { sessionId?: string; name?: string }[]).find((a) => a.sessionId === b.session_id)?.name; } catch {}
    return `Чат «${name ?? b.cwd?.split("/").pop() ?? "?"}»:\n`;
  }
  return Bun.serve({
    hostname: "127.0.0.1", port, idleTimeout: 0,
    async fetch(req) {
      if (req.headers.get("x-jarvis-token") !== token) return new Response("forbidden", { status: 403 });
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/status") return new Response(await app.status());
      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const b = (await req.json()) as any;
      if (path === "/ask") {
        if (!d.away.get()) return new Response(null, { status: 204 }); // the normal dialog shows
        const answers = await app.cards.ask(topics.questions, b.tool_input.questions as Question[], await from(b), true);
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

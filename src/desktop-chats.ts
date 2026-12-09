// His Neuronet Desktop chats for the finisher. The app keeps no process per chat: a live chat is a tab open in its window.
// Everything goes through the app's own CLI with the env the app writes for it (cli-env.sh), so it talks to the app's daemon.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ME } from "./me";

export const NEURONET_APP = join(homedir(), "Library/Application Support", ME.neuronet?.apps?.[0] ?? "");
type Sh = (cmd: string[]) => Promise<{ code: number; out: string }>;
export type DesktopChat = { id: string; title: string; busy: boolean; user: string; answer: string; at: number };

/** The newest CLI the app installed. */
function cliPath(app: string) {
  if (!existsSync(app)) return undefined;
  return [...new Bun.Glob("cli/*/*/neuronet-cli").scanSync({ cwd: app, absolute: true })].sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

/** Session ids of the tabs open in the app's windows, in tab order. */
export function openTabs(app = NEURONET_APP): string[] {
  const ids: string[] = [];
  for (const f of existsSync(app) ? readdirSync(app).filter((x) => /^neuronet\.window\..+\.dat$/.test(x)) : []) {
    try { for (const t of JSON.parse(JSON.parse(readFileSync(join(app, f), "utf8")).tabs)) if (t.type === "session" && t.sessionId) ids.push(t.sessionId); } catch {}
  }
  return [...new Set(ids)];
}

/** His last words and the chat's last answer, from an exported event log. */
export function tail(exported: string) {
  const { session, events } = JSON.parse(exported) as { session: { title?: string }; events: { type: string; data: any }[] };
  const out = { title: session?.title ?? "", user: "", answer: "", at: 0 };
  for (const e of events) {
    if (e.data?.timestamp) out.at = e.data.timestamp;
    if (e.type === "session.next.prompted" && e.data.prompt?.text) out.user = e.data.prompt.text;
    if (e.type === "session.next.text.ended" && e.data.text?.trim()) out.answer = e.data.text;
  }
  return out;
}

export function desktopChats(sh: Sh, app = NEURONET_APP) {
  const cli = (args: string[]) => {
    const bin = cliPath(app);
    return bin ? sh(["/bin/sh", "-c", '. "$0/cli-env.sh"; exec "$@"', app, bin, ...args]) : Promise.resolve({ code: 1, out: "Neuronet Desktop не установлен" });
  };
  return {
    /** Null when the app's daemon does not answer. */
    async list(): Promise<DesktopChat[] | null> {
      const active = await cli(["api", "v2.session.active"]);
      let running: Record<string, unknown>;
      try { running = JSON.parse(active.out).data ?? {}; } catch { return null; }
      const out: DesktopChat[] = [];
      for (const id of openTabs(app)) {
        const r = await cli(["export", id]);
        try { out.push({ id, busy: id in running, ...tail(r.out.slice(r.out.indexOf("{"))) }); } catch {} // a tab of a deleted chat has nothing to export
      }
      return out;
    },
    /** Queues the message: it never cuts into a running turn. */
    async send(id: string, text: string) {
      const r = await cli(["api", "v2.session.prompt", "--param", `sessionID=${id}`, "--data", JSON.stringify({ prompt: { text }, delivery: "queue" })]);
      if (r.code !== 0 || /"_tag"/.test(r.out)) throw new Error(r.out.slice(0, 300));
    },
  };
}

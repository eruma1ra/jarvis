// Telegram Bot API over fetch. Errors never carry the token.
import { basename, join } from "node:path";
export type Button = { label: string; data?: string; url?: string; style?: string };
/** A bottom keyboard for one topic, null takes it away. Telegram shows it only in the topic it was sent to. */
export const keyboard = (rows: string[][] | null) => (rows ? { keyboard: rows.map((r) => r.map((text) => ({ text }))), is_persistent: true, resize_keyboard: true } : { remove_keyboard: true });
export type Tg = ReturnType<typeof telegram>;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(s: string) {
  const code: string[] = [];
  return esc(s.replace(/`([^`\n]+)`/g, (_, c) => `\0${code.push(c) - 1}\0`)) // code goes aside first: nothing inside it may format
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)"]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^\n]+?)\*\*/g, "<b>$1</b>")
    .replace(/\0(\d+)\0/g, (_, i) => `<code>${esc(code[+i]!)}</code>`);
}

/** Model answers are Markdown. Telegram HTML has no headings, lists or tables, so those become plain lines that read well on a phone. */
export function md(text: string) {
  const lines = text.split("\n"), out: string[] = [];
  const run = (from: number, keep: (l: string) => boolean) => { let i = from; while (i < lines.length && keep(lines[i]!)) i++; return lines.slice(from, i); };
  const quote = (l: string) => /^\s*>/.test(l), row = (l: string) => /^\s*\|.*\|\s*$/.test(l), fence = (l: string) => /^\s*```/.test(l);
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    if (fence(l)) {
      const body = run(i + 1, (x) => !fence(x));
      out.push(`<pre>${esc(body.join("\n"))}</pre>`);
      i += body.length + 2;
    } else if (quote(l)) {
      const q = run(i, quote);
      out.push(`<blockquote>${q.map((x) => inline(x.replace(/^\s*>\s?/, ""))).join("\n")}</blockquote>`);
      i += q.length;
    } else if (row(l)) {
      const t = run(i, row);
      t.filter((x) => !/^[\s|:-]+$/.test(x)).forEach((x, n) => {
        const line = x.trim().slice(1, -1).split("|").map((c) => inline(c.trim())).join(" · ");
        out.push(n ? line : `<b>${line}</b>`);
      });
      i += t.length;
    } else {
      const h = /^#{1,6}\s+(.+)$/.exec(l);
      out.push(h ? `<b>${inline(h[1]!)}</b>` : inline(l.replace(/^(\s*)[-*]\s+/, "$1• ")));
      i++;
    }
  }
  return out.join("\n");
}

export function chunks(text: string, max = 4000): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = rest.lastIndexOf("\n", max);
    const at = cut > max / 2 ? cut : max;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, "");
  }
  if (rest) out.push(rest);
  return out;
}

export const markup = (rows: Button[][]) => ({
  inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.label, ...(b.style ? { style: b.style } : {}), ...(b.url ? { url: b.url } : { callback_data: b.data }) }))),
});

export function telegram(token: string, chat: () => number, base = "https://api.telegram.org", wait = (ms: number) => Bun.sleep(ms)) {
  async function call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${base}/bot${token}/${method}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params),
          signal: AbortSignal.timeout(method === "getUpdates" ? 70_000 : 30_000),
        });
      } catch {
        if (attempt >= 5) throw new Error(`${method}: network`);
        await wait(1000 * 2 ** attempt);
        continue;
      }
      const body = (await res.json().catch(() => ({}))) as any;
      if (body.ok) return body.result;
      if (res.status === 429) { await wait(((body.parameters?.retry_after ?? 1) + 1) * 1000); continue; }
      if (res.status >= 500 && attempt < 5) { await wait(1000 * 2 ** attempt); continue; }
      throw new Error(`${method}: ${body.description ?? res.status}`);
    }
  }
  const where = (thread?: number) => ({ chat_id: chat(), ...(thread ? { message_thread_id: thread } : {}) });
  /** `md`: model text, cut first and formatted per part. An answer Telegram cannot parse still goes out, as plain text. */
  async function send(thread: number | undefined, text: string, rows?: Button[][], o: { html?: boolean; md?: boolean; keyboard?: string[][] | null; quiet?: boolean } = {}) {
    const parts = o.html ? [text] : chunks(text || "(пусто)"); // HTML is built short enough: a cut would break a tag
    let last: any;
    for (const [i, part] of parts.entries()) {
      const p = {
        ...where(thread), link_preview_options: { is_disabled: true }, ...(o.quiet ? { disable_notification: true } : {}),
        ...(rows && i === parts.length - 1 ? { reply_markup: markup(rows) } : o.keyboard !== undefined ? { reply_markup: keyboard(o.keyboard) } : {}),
      };
      if (o.md) last = await call("sendMessage", { ...p, text: md(part), parse_mode: "HTML" }).catch((e) => {
        if (!/parse/i.test(String(e))) throw e;
        return call("sendMessage", { ...p, text: part });
      });
      else last = await call("sendMessage", { ...p, text: part, ...(o.html ? { parse_mode: "HTML" } : {}) });
    }
    return last as { message_id: number };
  }
  /** Rewrite a message in place. False only when it is gone: a failed network is not a reason to post a second one. An unchanged text counts as done. */
  async function edit(id: number, text: string, rows: Button[][]) {
    try {
      await call("editMessageText", { chat_id: chat(), message_id: id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: markup(rows) });
      return true;
    } catch (e) {
      if (/not modified/i.test(String(e))) return true;
      if (/not found|can't be edited|MESSAGE_ID_INVALID/i.test(String(e))) return false;
      throw e;
    }
  }
  const typing = (thread?: number) => call("sendChatAction", { ...where(thread), action: "typing" });
  /** A photo or a file he sent, saved locally. Telegram gives bots files up to 20 MB. */
  async function file(id: string, dir: string) {
    const f = await call<{ file_path: string }>("getFile", { file_id: id });
    const res = await fetch(`${base}/file/bot${token}/${f.file_path}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`getFile: ${res.status}`); // never the URL: it holds the token
    const path = join(dir, `${Date.now()}-${basename(f.file_path)}`);
    await Bun.write(path, res);
    return path;
  }
  return { call, send, edit, typing, file };
}

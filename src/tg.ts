// Telegram Bot API over fetch. Errors never carry the token.
export type Button = { label: string; data?: string; url?: string };
export const KEYBOARD = { keyboard: [[{ text: "📋 PR" }, { text: "🎛 Пульт" }]], is_persistent: true, resize_keyboard: true };
export type Tg = ReturnType<typeof telegram>;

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
  inline_keyboard: rows.map((r) => r.map((b) => (b.url ? { text: b.label, url: b.url } : { text: b.label, callback_data: b.data }))),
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
  async function send(thread: number | undefined, text: string, rows?: Button[][], o: { html?: boolean; keyboard?: boolean } = {}) {
    const parts = o.html ? [text] : chunks(text || "(пусто)"); // HTML is built short enough: a cut would break a tag
    let last: any;
    for (const [i, part] of parts.entries())
      last = await call("sendMessage", {
        ...where(thread), text: part, link_preview_options: { is_disabled: true }, ...(o.html ? { parse_mode: "HTML" } : {}),
        ...(rows && i === parts.length - 1 ? { reply_markup: markup(rows) } : o.keyboard ? { reply_markup: KEYBOARD } : {}),
      });
    return last as { message_id: number };
  }
  /** Rewrite a message in place. False when it is gone; an unchanged text counts as done. */
  async function edit(id: number, text: string, rows: Button[][]) {
    try {
      await call("editMessageText", { chat_id: chat(), message_id: id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: markup(rows) });
      return true;
    } catch (e) { return /not modified/i.test(String(e)); }
  }
  const typing = (thread?: number) => call("sendChatAction", { ...where(thread), action: "typing" });
  return { call, send, edit, typing };
}

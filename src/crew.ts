// Бригада pult: /crew commands, buttons and the daily shift hour. The crew lives in ~/.local/share/crew and runs in T3.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Sh = (cmd: string[]) => Promise<{ code: number; out: string }>;
type Row = { label: string; data: string; style?: string }[];
const home = () => process.env.HOME ?? "";
const cliPath = () => `${home()}/.local/share/crew/src/cli.ts`;
const onFile = () => `${home()}/.config/crew/on`; // the crew's own switch: no file = off (crew config.ts reads the same file)
export const SHIFT_HOUR = 22;
export const CREW = /^\/crew(?:@\w+)?(?:\s+(\w+))?(?:\s+([\s\S]+))?$/i;

export const crewOn = () => existsSync(onFile());

export const crewRows = (): Row[] => [
  [{ label: "▶️ Смена", data: "k:start", style: "success" }, { label: "🧪 Сухой прогон", data: "k:dry" }, { label: "⏹ Стоп", data: "k:stop" }],
  [{ label: "📊 Статус", data: "k:status" }, { label: "🗑 Корзина", data: "k:bucket" }, { label: "📥 Тебе", data: "k:foryou" }],
  [crewOn() ? { label: "⏸ Выключить", data: "k:off" } : { label: "⏯ Включить", data: "k:on", style: "primary" }],
];

/** Actions that start work: refused while Jarvis is off (/off). */
export const STARTS = new Set(["start", "dry", "on"]);

export async function crew(sh: Sh, what = "status", arg = ""): Promise<string> {
  const cli = async (...a: string[]) => { const r = await sh(["bun", cliPath(), ...a]); return r.out.trim(); };
  switch (what) {
    case "on":
      mkdirSync(dirname(onFile()), { recursive: true });
      writeFileSync(onFile(), new Date().toISOString());
      return `⏯ Бригада включена: смена каждый день в ${SHIFT_HOUR}:00.`;
    case "off":
      rmSync(onFile(), { force: true });
      return "⏸ Бригада выключена. Идущая смена доработает; новые не начнутся.";
    case "start":
    case "dry": {
      if (what === "start" && !crewOn()) return "Бригада выключена: сначала ⏯ Включить.";
      const r = await startShift(sh, what === "dry", arg || `shift-${Date.now()}`);
      return r.ok ? `🚀 Смена запущена${what === "dry" ? " (сухой прогон: без пушей и PR)" : ""}. Отчёт придёт сюда.` : `Смена не запустилась: ${r.out}`;
    }
    case "stop": return (await stopShifts(sh)).text;
    case "status": {
      const runs = (await sh(["t3", "workflow", "list"])).out.split("\n").filter((l) => /crew-(run|shift)/.test(l)).slice(0, 5)
        .map((l) => `▫️ ${l.replace(/^\w{32}\s+/, "").replace(/\s{2,}/g, " · ")}`);
      const bucket = (await cli("bucket")).split("\n").filter(Boolean).length;
      const forYou = (await cli("foryou")).split("\n").filter(Boolean).length;
      return [`🧰 Бригада ${crewOn() ? "включена" : "выключена"}. Корзина: ${bucket}. Тебе: ${forYou}.`, ...(runs.length ? ["Последние запуски:", ...runs] : [])].join("\n");
    }
    case "bucket": return (await cli("bucket")) || "Корзина пуста.";
    case "foryou": return (await cli("foryou")) || "Для тебя ничего нового.";
    case "add": return arg ? await cli("add", arg) : "Напиши: /crew add <что сделать или выяснить>";
    default: return "Команды: /crew, /crew start, /crew dry, /crew stop, /crew add <задача>, /crew bucket, /crew on|off";
  }
}

async function startShift(sh: Sh, dry: boolean, key: string) {
  const r = await sh(["t3", "workflow", "start", "crew-shift", "--input", JSON.stringify(dry ? { dryRun: true } : {}), "--key", key]);
  return { ok: r.code === 0, out: r.out.slice(-300) };
}

/** Cancel live crew runs (T3 resumes unfinished runs on boot), then restart T3 (a cancelled run keeps going in-process).
 *  Nothing live: nothing to do. Any failed step: say so, never "stopped". */
export async function stopShifts(sh: Sh): Promise<{ ok: boolean; text: string }> {
  const list = await sh(["t3", "workflow", "list"]);
  if (list.code !== 0) return { ok: false, text: `Не остановил: список запусков T3 не прочитался (${list.out.slice(-200)})` };
  const live = list.out.split("\n").filter((l) => /crew-(run|shift)/.test(l) && /\b(running|waiting|paused|queued)\b/.test(l)).map((l) => l.split(/\s+/)[0]!);
  if (!live.length) return { ok: true, text: "⏹ Идущих смен нет." };
  const failed: string[] = [];
  for (const id of live) if ((await sh(["t3", "workflow", "cancel", id])).code !== 0) failed.push(id.slice(0, 8));
  const r = await sh(["t3", "service", "restart"]);
  if (failed.length || r.code !== 0) return { ok: false, text: `Остановка не полная: не отменились ${failed.join(", ") || "—"}${r.code !== 0 ? `; T3 не перезапустился: ${r.out.slice(-200)}` : ""}` };
  return { ok: true, text: `⏹ Смена остановлена: отменено запусков ${live.length}, сервер T3 перезапущен.` };
}

/** Once a day at SHIFT_HOUR in his zone, while the crew is on. The date is kept only after a confirmed start;
 *  the run key is the date, so a retry after a failed start cannot start a second shift. */
export async function shiftSlot(sh: Sh, tz: string, state: { crewShift?: string }, now = new Date()): Promise<string | undefined> {
  if (!crewOn()) return;
  const [date, hour] = now.toLocaleString("sv-SE", { timeZone: tz }).split(" ");
  if (Number(hour!.slice(0, 2)) < SHIFT_HOUR || state.crewShift === date) return;
  const r = await startShift(sh, false, `shift-${date}`);
  if (!r.ok) return; // next tick tries again
  state.crewShift = date;
  return "🚀 Смена Бригады запущена по расписанию. Отчёт придёт сюда.";
}

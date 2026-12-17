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
      const r = await sh(["t3", "workflow", "start", "crew-shift", "--input", JSON.stringify(what === "dry" ? { dryRun: true } : {}), "--key", `shift-${Date.now()}`]);
      return r.code === 0 ? `🚀 Смена запущена${what === "dry" ? " (сухой прогон: без пушей и PR)" : ""}. Отчёт придёт сюда.` : `Смена не запустилась: ${r.out.slice(-300)}`;
    }
    case "stop": { // cancel the runs first (T3 resumes unfinished runs on boot), then restart: a cancelled run keeps going in-process
      const live = (await sh(["t3", "workflow", "list"])).out.split("\n")
        .filter((l) => /crew-(run|shift)/.test(l) && /\b(running|waiting|paused|queued)\b/.test(l)).map((l) => l.split(/\s+/)[0]!);
      for (const id of live) await sh(["t3", "workflow", "cancel", id]);
      const r = await sh(["t3", "service", "restart"]);
      return r.code === 0 ? `⏹ Смена остановлена: отменено запусков ${live.length}, сервер T3 перезапущен.` : `Не остановилась: ${r.out.slice(-300)}`;
    }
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

/** Once a day at SHIFT_HOUR in his zone, while the crew is on. Returns the text to post, or nothing. */
export async function shiftSlot(sh: Sh, tz: string, state: { crewShift?: string }, now = new Date()): Promise<string | undefined> {
  if (!crewOn()) return;
  const [date, hour] = now.toLocaleString("sv-SE", { timeZone: tz }).split(" ");
  if (Number(hour!.slice(0, 2)) < SHIFT_HOUR || state.crewShift === date) return;
  state.crewShift = date;
  return crew(sh, "start");
}

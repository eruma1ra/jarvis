// Бригада pult: /crew commands, buttons and the daily shift hour. The crew lives in ~/.local/share/crew and runs in T3.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Sh = (cmd: string[]) => Promise<{ code: number; out: string }>;
type Row = { label: string; data: string; style?: string }[];
const home = () => process.env.HOME ?? "";
const cliPath = () => `${home()}/.local/share/crew/src/cli.ts`;
const crewDir = () => process.env.CREW_CONFIG_DIR ?? `${home()}/.config/crew`; // tests point it at a temp dir
const onFile = () => `${crewDir()}/on`; // the crew's own switch: no file = off (crew config.ts reads the same file)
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
  try { return await act(sh, what, arg); } catch (e) { return `Бригада недоступна: ${String(e).slice(0, 300)}`; }
}

async function act(sh: Sh, what: string, arg: string): Promise<string> {
  // every outside call goes through `must`: a non-zero exit throws, and crew() turns it into "Бригада недоступна"
  const must = async (cmd: string[]) => { const r = await sh(cmd); if (r.code !== 0) throw new Error(`${cmd[0]} ${cmd[1]}: ${r.out.slice(-200)}`); return r.out.trim(); };
  const cli = (...a: string[]) => must(["bun", cliPath(), ...a]);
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
      return r.ok ? `🚀 Смена запущена${what === "dry" ? " (сухой прогон: без пушей и PR)" : ""}. Отчёт придёт в тему «Работа».` : `Смена не запустилась: ${r.out}`;
    }
    case "stop": return stopShifts();
    case "status": {
      const runs = (await must(["t3", "workflow", "list"])).split("\n").filter((l) => /crew-(run|shift)/.test(l)).slice(0, 5)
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
  const r = await sh(["t3", "workflow", "start", "crew-shift", "--input", JSON.stringify({ ...(dry ? { dryRun: true } : {}), requestedAt: Date.now() }), "--key", key]); // the crew refuses a second shift and honours a stop pressed after requestedAt
  return { ok: r.code === 0, out: r.out.slice(-300) };
}

const stopFile = () => `${crewDir()}/stop`; // the crew checks it before every agent turn and task (crew src/alive.ts)
/** Stop is cooperative and needs nothing else: the crew halts before its next agent turn or task once this file is newer
 *  than the run's start (the turn in flight finishes; the T3 run then ends as failed "crew stopped"). Jarvis /off calls it
 *  too: the crew's own file works wherever Jarvis keeps its state (JARVIS_DIR). */
export function stopShifts(): string { // never throws: /off must go on even if the crew dir is broken
  try {
    mkdirSync(dirname(stopFile()), { recursive: true });
    writeFileSync(stopFile(), new Date().toISOString());
    return "⏹ Стоп: Бригада остановится перед следующим ходом агента (текущий ход доработает).";
  } catch (e) {
    return `Не смог записать стоп Бригады: ${String(e).slice(0, 200)}`;
  }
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
  return "🚀 Смена Бригады запущена по расписанию. Отчёт придёт в тему «Работа».";
}

// Бригада pult: its own topic «Бригада», /crew commands, buttons and the schedule. The crew lives in ~/.local/share/crew, runs in T3.
// Day (08–21): one quiet background task an hour that keeps off his live branches. Night (22:00): everything. Digests at 8:00 and 21:00.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Sh = (cmd: string[]) => Promise<{ code: number; out: string }>;
type Row = { label: string; data: string; style?: string }[];
type Mode = "night" | "day";
export type CrewState = { crewShift?: string; crewDay?: string; crewMorning?: string; crewEvening?: string; crewDigestAt?: number };
const home = () => process.env.HOME ?? "";
const cliPath = () => `${home()}/.local/share/crew/src/cli.ts`;
const crewDir = () => process.env.CREW_CONFIG_DIR ?? `${home()}/.config/crew`; // tests point it at a temp dir
const onFile = () => `${crewDir()}/on`; // the crew's own switch: no file = paused (crew config.ts reads the same file)
export const SHIFT_HOUR = 22, DAY_FROM = 8, EVENING = 21;
export const CREW = /^\/crew(?:@\w+)?(?:\s+(\w+))?(?:\s+([\s\S]+))?$/i;

export const crewOn = () => existsSync(onFile());

export const crewRows = (): Row[] => [
  [{ label: "🌙 Ночь сейчас", data: "k:start", style: "success" }, { label: "🧪 Сухой прогон", data: "k:dry" }, { label: "⏹ Стоп", data: "k:stop" }],
  [{ label: "📊 Статус", data: "k:status" }, { label: "🗑 Корзина", data: "k:bucket" }, { label: "📥 Тебе", data: "k:foryou" }],
  [crewOn() ? { label: "⏸ Пауза", data: "k:off" } : { label: "⏯ Включить", data: "k:on", style: "primary" }],
];

/** The bottom keyboard of the «Бригада» topic. Any other text written there is a task for the queue. */
export const CREW_KEYS = [["🌙 Ночь сейчас", "⏹ Стоп"], ["📊 Статус", "🗑 Корзина", "📥 Тебе"], ["⏸ Пауза", "⏯ Включить"]];
const WORDS: Record<string, string> = { "🌙 ночь сейчас": "start", "⏹ стоп": "stop", "📊 статус": "status", "🗑 корзина": "bucket", "📥 тебе": "foryou", "⏸ пауза": "off", "⏯ включить": "on" };
/** What a message in the «Бригада» topic means: a key press or /crew command, else a new task. */
export function crewWord(text: string): [string, string] {
  const t = text.trim(), cmd = CREW.exec(t);
  if (cmd) return [cmd[1]?.toLowerCase() ?? "status", cmd[2]?.trim() ?? ""];
  if (t.startsWith("/")) return ["help", ""]; // another bot command here is not a task
  return WORDS[t.toLowerCase()] ? [WORDS[t.toLowerCase()]!, ""] : ["add", t];
}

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
      return `⏯ Бригада работает: днём с ${DAY_FROM}:00 раз в час одна фоновая задача, в ${SHIFT_HOUR}:00 ночь. Отчёты в ${DAY_FROM}:00 и ${EVENING}:00.`;
    case "off":
      rmSync(onFile(), { force: true });
      return "⏸ Бригада на паузе. Идущая смена доработает; новые не начнутся.";
    case "start":
    case "dry": {
      if (what === "start" && !crewOn()) return "Бригада на паузе: сначала ⏯ Включить.";
      const r = await startShift(sh, "night", what === "dry", arg || `night-${Date.now()}`);
      return r.ok ? `🌙 Ночь запущена${what === "dry" ? " (сухой прогон: без пушей и PR)" : ""}. Отчёт придёт в тему «Бригада».` : `Смена не запустилась: ${r.out}`;
    }
    case "stop": return stopShifts();
    case "status": {
      const runs = (await must(["t3", "workflow", "list"])).split("\n").filter((l) => /crew-(run|shift)/.test(l)).slice(0, 5)
        .map((l) => `▫️ ${l.replace(/^\w{32}\s+/, "").replace(/\s{2,}/g, " · ")}`);
      const bucket = (await cli("bucket")).split("\n").filter(Boolean).length;
      const forYou = (await cli("foryou")).split("\n").filter(Boolean).length;
      return [`🧰 Бригада ${crewOn() ? "работает" : "на паузе"}. Корзина: ${bucket}. Тебе: ${forYou}.`, ...(runs.length ? ["Последние запуски:", ...runs] : [])].join("\n");
    }
    case "bucket": return (await cli("bucket")) || "Корзина пуста.";
    case "foryou": return (await cli("foryou")) || "Для тебя ничего нового.";
    case "add": return arg ? await cli("add", arg) : "Напиши: /crew add <что сделать или выяснить>";
    default: return "Кнопки внизу темы «Бригада», или /crew start|dry|stop|on|off|bucket, /crew add <задача>. Любой текст в теме «Бригада» — задача в очередь.";
  }
}

async function startShift(sh: Sh, mode: Mode, dry: boolean, key: string) {
  const input = { mode, ...(dry ? { dryRun: true } : {}), requestedAt: Date.now() }; // the crew refuses a second shift and honours a stop pressed after requestedAt
  const r = await sh(["t3", "workflow", "start", "crew-shift", "--input", JSON.stringify(input), "--key", key]);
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

const clock = (tz: string, now: Date) => { const [date, time] = now.toLocaleString("sv-SE", { timeZone: tz }).split(" "); return { date: date!, hour: Number(time!.slice(0, 2)) }; };

/** The night at SHIFT_HOUR in his zone, once a date, while the crew is on. The date is kept only after a confirmed start;
 *  the run key is the date, so a retry after a failed start cannot start a second shift. */
export async function shiftSlot(sh: Sh, tz: string, state: CrewState, now = new Date()): Promise<string | undefined> {
  if (!crewOn()) return;
  const { date, hour } = clock(tz, now);
  if (hour < SHIFT_HOUR || state.crewShift === date) return;
  const r = await startShift(sh, "night", false, `shift-${date}`);
  if (!r.ok) return; // next tick tries again
  state.crewShift = date;
  return `🌙 Ночная смена началась по расписанию: все дорожки сразу. Утром в ${DAY_FROM}:00 пришлю, что сделано.`;
}

/** Every schedule tick: the night, one quiet day task an hour, and the two digests. Returns the lines to post; a digest is
 *  marked sent only by its `sent()`, called after the post went out, so a failed post is tried again on the next tick.
 *  A digest covers everything since the last digest that went out (absolute time): a late tick, a sleeping Mac, a lost
 *  post or a clock change cannot drop a result, the next digest carries it. */
export async function crewSlots(sh: Sh, tz: string, state: CrewState, now = new Date()): Promise<{ text: string; sent?: () => void }[]> {
  if (!crewOn()) return [];
  const out: { text: string; sent?: () => void }[] = [];
  const { date, hour } = clock(tz, now);
  const night = await shiftSlot(sh, tz, state, now);
  if (night) out.push({ text: night });
  const day = hour >= DAY_FROM && hour < SHIFT_HOUR, slot = `${date} ${hour}`;
  if (day && state.crewDay !== slot && (await startShift(sh, "day", false, `day-${date}-${hour}`)).ok) state.crewDay = slot; // the crew skips quietly while another shift runs
  const at = now.getTime(), since = state.crewDigestAt ?? at - 24 * 3_600_000;
  const digest = async (head: string, mark: "crewMorning" | "crewEvening") => {
    const r = await sh(["bun", cliPath(), "digest", `@${since}`, head]); // an absolute start: a slow tick cannot open a gap
    if (r.code === 0) out.push({ text: r.out.trim(), sent: () => { state[mark] = date; state.crewDigestAt = at; } }); // the next starts at `at`, before the read: overlap, never a gap
  };
  if (day && state.crewMorning !== date) await digest("☀️ Утро: что сделано с прошлого отчёта", "crewMorning");
  else if (hour >= EVENING && state.crewEvening !== date) await digest(`🌆 Вечер: что сделано за день. В ${SHIFT_HOUR}:00 начнётся ночь.`, "crewEvening"); // till midnight; after it, the morning one carries the day
  return out;
}

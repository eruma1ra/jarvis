// Twice a day the agents get looked at. Code turns their transcripts into a small graph, agent → tool → outcome with counts,
// and picks a few samples. One cheap model reads that, never the logs, and proposes edits. A clean half-day costs no tokens.
export type Edge = { ok: number; error: number; stopped: number };
export type Node = { turns: number; asks: number; tools: Record<string, Edge> };
export type Graph = { agents: Record<string, Node>; samples: string[]; corrections: string[] };
export type Fix = { agent: string; problem: string; fix: string; file: string };

const MAX_SAMPLES = 12, PER_KIND = 2, CLIP = 220;
const NOISE = /ECONNRESET|socket connection|rate.?limit|overloaded|timed? ?out/i; // the network, not the agent
const STOPPED = /hook error:/; // the guard or a hook said no
const NOT_HIM = /^(?:<task-notification|Сообщение от агента|Служба перезапустилась|Работу прервал|\[Он прислал)/;
const CORRECTION = /^(?:нет|не то|не так|не надо|стоп|стой|хватит|зачем|почему ты|опять|снова|перестань|остановись|я же|ты не)(?![а-яё])/i;
const SECRET = /sk-ant-[\w-]+|ghp_\w+|github_pat_\w+|xox[bpa]-[\w-]+|Bearer\s+\S+|(?:token|password|secret|api[_-]?key)\s*[=:]\s*\S+/gi;
const clip = (s: string) => s.replace(SECRET, "<secret>").replace(/\s+/g, " ").trim().slice(0, CLIP);
const short = (tool: string) => tool.split("__").pop()!;

export const newGraph = (): Graph => ({ agents: {}, samples: [], corrections: [] });

/** One transcript into the graph. Only what happened since the last look counts. */
export function read(g: Graph, agent: string, lines: string[], since: number) {
  const n = (g.agents[agent] ??= { turns: 0, asks: 0, tools: {} });
  const names = new Map<string, string>(), kinds = new Map<string, number>();
  for (const line of lines) {
    let m: any;
    try { m = JSON.parse(line); } catch { continue; }
    if (!(Date.parse(m.timestamp) >= since)) continue;
    const content = m.message?.content;
    if (m.type === "assistant" && Array.isArray(content)) {
      for (const b of content) if (b.type === "tool_use") { names.set(b.id, short(b.name)); if (b.name === "AskUserQuestion") n.asks++; }
    } else if (m.type === "user") {
      if (typeof content === "string") {
        if (NOT_HIM.test(content)) continue;
        n.turns++;
        if (CORRECTION.test(content.trim())) g.corrections.push(`${agent}: ${clip(content)}`);
      } else if (Array.isArray(content)) for (const b of content) {
        if (b.type !== "tool_result") continue;
        const tool = names.get(b.tool_use_id) ?? "?", e = (n.tools[tool] ??= { ok: 0, error: 0, stopped: 0 });
        const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
        if (!b.is_error) { e.ok++; continue; }
        const stopped = STOPPED.test(text);
        if (stopped) e.stopped++; else e.error++;
        const kind = `${agent}|${tool}|${stopped}`, seen = kinds.get(kind) ?? 0;
        kinds.set(kind, seen + 1);
        if (!NOISE.test(text) && seen < PER_KIND && g.samples.length < MAX_SAMPLES) g.samples.push(`${agent} · ${tool} · ${stopped ? "стоп" : "ошибка"}: ${clip(text.replace(/^.*?hook error:\s*/s, ""))}`);
      }
    }
  }
  if (!n.turns && !Object.keys(n.tools).length) delete g.agents[agent];
}

/** Nothing tripped and nobody corrected them: no model call at all. */
export const worthALook = (g: Graph) => g.samples.length > 0 || g.corrections.length > 0;

/** The graph as lines: a model reads this instead of megabytes of transcripts. */
export function digest(g: Graph) {
  const edges = Object.entries(g.agents).map(([name, n]) => {
    const tools = Object.entries(n.tools).sort((a, b) => b[1].error + b[1].stopped - a[1].error - a[1].stopped || b[1].ok - a[1].ok).slice(0, 8)
      .map(([t, e]) => `${t} ok ${e.ok}${e.error ? `, ошибка ${e.error}` : ""}${e.stopped ? `, стоп ${e.stopped}` : ""}`);
    return `${name}: ходов ${n.turns}, вопросов ему ${n.asks}. ${tools.join("; ")}`;
  });
  return [`Агенты:\n${edges.join("\n")}`, g.samples.length ? `Что сломалось:\n${g.samples.join("\n")}` : "", g.corrections.length ? `Где он поправлял:\n${g.corrections.slice(0, 8).join("\n")}` : ""].filter(Boolean).join("\n\n");
}

export const prompt = (graph: string, briefs: string) => `Ты улучшаешь агентов Jarvis. Это Claude-сессии на Mac владельца, он управляет ими из Telegram.
Ниже граф их работы за полдня: кто, какой инструмент, чем кончилось. Стоп значит, что защита или хук отказали.
Найди до трёх правок, которые уберут повторяющийся сбой или лишний вопрос ему. Случайный сбой не правка. Нечего править: пустой список.
Правка меняет бриф агента или его защиту, а не разовую ситуацию. Менять что-то, что снимает запрет на слияние, запись от его имени или чужую работу, нельзя.
Пиши по-русски, просто, без кода, секретов и имён людей. Ответь только JSON:
[{"agent":"кто","problem":"что повторяется, одна фраза","fix":"что поменять, одна фраза","file":"brief/worker.md или src/guard.ts"}]

${graph}

Брифы:
${briefs}`;

/** What a model answered, or nothing: a broken answer is no proposal. */
export function parseFixes(text: string): Fix[] {
  try {
    const list = JSON.parse(/\[[\s\S]*\]/.exec(text)?.[0] ?? "[]");
    return (Array.isArray(list) ? list : []).filter((f) => f?.problem && f?.fix).slice(0, 3)
      .map((f) => ({ agent: String(f.agent ?? "?").slice(0, 60), problem: String(f.problem).slice(0, 300), fix: String(f.fix).slice(0, 300), file: String(f.file ?? "").slice(0, 80) }));
  } catch { return []; }
}

export const judgePrompt = (title: string, last: string) => `Задача «${title}» молчит несколько часов. Ниже её последний отчёт. Закончена ли она?
done true: работа сделана или отчёт сдан, и дальше по этой задаче делать нечего.
done false: она ждёт его ответа или решения, или брошена на середине.
Ответь только JSON: {"done":true,"why":"итог одной фразой, без кода, секретов и имён"}

${last.slice(-3000)}`;

/** A broken answer keeps the task: nothing closes on a guess. */
export function parseVerdict(text: string) {
  try {
    const v = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? "{}");
    return { done: v.done === true, why: String(v.why ?? "").slice(0, 200) };
  } catch { return { done: false, why: "" }; }
}

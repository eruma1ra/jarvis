// What a jarvis session may do without asking. Pure: tool name and input in, verdict out.
export type Verdict =
  | { action: "allow" }
  | { action: "deny"; reason: string }
  | { action: "card"; what: string; to: string; text: string };

const ALLOW: Verdict = { action: "allow" };
const PROTECTED = /^\+?(?:refs\/heads\/)?(?:main|staging|develop)$/;
const FULL_RUN = /^pnpm\s+(?:run\s+)?(build|test|test:coverage|test:e2e|test:live)(?:\s+(.*))?$/;
// Sent in his name. Slack and Jira connectors, mail. Reads never match.
const SEND_TOOL =
  /^(slack_(?:send|schedule|complete|create|update|add)\w*|addOrEditJiraIssueComment|createJiraIssue|editJiraIssue|transitionJiraIssue|createConfluenceContent|updateConfluenceContent|neuronet_neo4j_write|executeWrite|executeDestructive|send_email|gmail_send\w*)$/;
const SEND_ACTION = /^(chat_|files_upload)/;

const FLAGS = String.raw`(?:\s+-\S+(?:\s+[^-\s]\S*)?)*`; // gh flags between the words: -R a/b, --repo=a/b
const ghPr = (words: string) => new RegExp(String.raw`\bgh${FLAGS}\s+pr${FLAGS}\s+(?:${words})\b`);
const HIS_BUTTON = ghPr("merge|ready|close|reopen");
const OPEN_PR = ghPr("create|new");
const PR_API = /enqueuePullRequest|enablePullRequestAutoMerge|mergePullRequest|markPullRequestReadyForReview|createPullRequest|mergeBranch|\/pulls\/\d+\/merge\b|\/merges\b/;
const CURL_GITHUB = /\bcurl\b.*api\.github\.com.*(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request|\s-d\s|--data)/;
const NOT_OURS = ghPr("review"); // the work is his alone: other people's PRs are not ours to review
const COMMENT = new RegExp(String.raw`\bgh${FLAGS}\s+(pr\s+comment|pr\s+edit|issue\s+(?:comment|create|close|edit))\b(?:\s+(\S+))?`); // pr edit: a title is a merge switch in automations
const GH_API = new RegExp(String.raw`\bgh${FLAGS}\s+api\b`);
const GH_MUTATION = new RegExp(String.raw`\bgh${FLAGS}\s+api\b.*\bgraphql\b.*\bmutation\b`, "i");
const METHOD = /(?:\s-X|--method)[=\s]*([A-Za-z]+)/i;
const FIELDS = /\s(?:-[fF]|--field|--raw-field|--input)/;
/** One `gh api` call on its own: on the whole line `cut -f2` or a jq filter read as a field. gh sends fields as a POST unless told otherwise. */
const apiWrites = (s: string) => {
  if (!GH_API.test(s) || /\bgraphql\b/.test(s)) return false;
  const method = METHOD.exec(s)?.[1]?.toUpperCase();
  return method ? method !== "GET" && method !== "HEAD" : FIELDS.test(s);
};
// Only the service starts agents: a session starting one is a session /off cannot reach.
const STARTS_AGENT = new RegExp(String.raw`(?:^|[\s;&|/])(?:claude|codex)${FLAGS}\s+(?:-p\b|--print\b|--bg\b|--background\b|--routine\b|--resume\b|--continue\b|-r\b|-c\b|e\b|exec\b|resume\b|review\b|cloud\b|fork\b|agents\b|respawn\b|queue\b|mcp\b)`);
const DETACHED = /\blaunchctl\b|\bcrontab\b|\bnohup\b|\bsetsid\b|\bdisown\b|\bscreen\s+-|\btmux\b|\bat\s+(?:now|\d)/;
const WRAPPER = /^(?:(?:command|exec|env|nice|time)\s+)+/;
// The doors of the service and of Paperclip: a press goes through Telegram, not through a session.
const LOCAL_API = /\b(?:127\.0\.0\.1|localhost):(?:3210|3211|3212)\b/;
const HTTP_WRITE = /-X\s*(?:POST|PUT|PATCH|DELETE)|--request|\s-d\s|--data|--json|\bmethod\b/i;
// The fuses themselves. The two scripts a session runs on purpose are not a write target.
const OWN = /\.local\/share\/jarvis\/(?!(?:codex-work|jira-done)\.sh\s)|Library\/LaunchAgents|\.config\/jarvis\/brief\//;
const OWN_DIR = /\.local\/share\/jarvis\b|Library\/LaunchAgents/; // `cd` into it: what follows lands there
const CONFIG = /\.config\/jarvis\b(?!\/brief\/[\w-][\w.-]*\.md(?![\w/.-]))|jarvis\/(?:local-)?token\b/; // not even read: the bot token sits here. Only the owner's briefs are like the service's own files
const OWN_DENY: Verdict = { action: "deny", reason: "Свою службу и её настройки сессия не меняет." };
const SETTINGS = /\.claude\/(?:settings|hooks\/)/; // a card only for Входящие: the others change them on his word
const WRITES_FILE = /(?<![\d&])>|\btee\b|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b|\bchmod\b|\bln\b|\btouch\b/;
const WRITES_HERE = /(?<![\d&])>(?!\s*[\/~&])|\btee\b|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b|\bchmod\b|\bln\b|\btouch\b/; // the same, by a relative path
const PUSH_PROTECTED = /\bgit(?:\s+-\S+(?:\s+\S+)?)*\s+push\b[^;&|]*(?:\s\+?(?:\S*:)?\+?(?:refs\/heads\/)?(?:main|staging|develop)(?:\s|$)|--all\b|--mirror\b)/;
const BROWSER_ACT = /\.click\(|\.press\(|\.fill\(|\.dblclick\(|\.type\(|keyboard\.|mouse\.|dispatchEvent|\.cdp\(|\b(?:POST|PUT|PATCH|DELETE)\b|[mM]ethod\W+(?:post|put|patch|delete)\b/;
const HIS_TELEGRAM = /Profile 3|telegram/i;
export const BROWSER = "Действие в браузере";
const SPEAKS_FOR_HIM = /slack\.com|google\.com|atlassian\.net|github\.com|zoom\.us/; // a click there can post or close: every one is a card
/** The sites a browser script works on. Internal tools get one yes per task; a site where a click speaks for him never does. */
export const browserSites = (command: string) => [...new Set([...command.matchAll(/https?:\/\/([\w.-]+)/g)].map((m) => m[1]!.toLowerCase()))];
export const grantable = (sites: string[]) => sites.length > 0 && !sites.some((s) => SPEAKS_FOR_HIM.test(s));
// One press, one ticket: the card shows exactly what will be closed and what will be said.
const CLOSE_ONE = /^\s*\S*jira-done\.sh\s+([A-Z][A-Z0-9]+-\d+)\s+("[^"$`\\]*"|'[^']*')\s*$/;
// A job handed to the Neuronet gateway runs with its own tools, so a write there is a write in his name.
const READ_ONLY = "READ ONLY"; // a job without this mark is a card: the door stays shut by default
// Words anywhere in a job prove nothing: 700 of 719 real jobs "wrote" that way, by "change nothing" or a quoted ask. Only the job's own first sentence can give it away.
const OPENS_WITH_WRITE = /^\W*(?:(?:then|please|and|also|потом|затем)\s+)?(?:post|send|comment|close|resolve|transition|set|move|update|edit|change|mark|add|label|archive|merge|assign|reassign|grant|deploy|publish|notify|delete|revoke|approve|rerun|restart|enable|disable|trigger|wake|schedule|place|order|create|run\s+(?:the\s+)?(?:cron|job|workflow)|отправ|напиши|закр[оы]|заведи|влей|выдай|ответь в|сообщи|опубликуй|перешли|удали|одобри|перевед|обнови|постав|созд[аы]|запуст|добавь|помен|измени|включи|выключи|закажи)(?!\S*\s+(?:nothing|no\b|ничего))/i;
const SEAL = "Read only, set by the owner's service: change nothing, post nothing, send nothing, create nothing, in any system. If this job asks for any of that, do not do it and say so.";
const isJob = (tool: string) => /^mcp__.*__neuronet_submit$/.test(tool);
const markedJob = (input: any) => { const m = String(input?.message ?? "").trimStart(); return m.startsWith(READ_ONLY) ? m.slice(READ_ONLY.length).replace(/^[.:\s]+/, "") : null; };
/** The mark is the agent's word; this line is the service's. Null when the call is not a marked job. */
export const sealed = (tool: string, input: any) => { const job = isJob(tool) ? markedJob(input) : null; return job === null ? undefined : { ...input, message: `${SEAL}\n\n${job}` }; };
// A read that only sounds like a write stays a read: runs, run_logs, deploy_status.
const NEURONET_WRITE = /^(?:create|update|delete|place|order|run|wake|trigger|cancel|start|stop|set|add|remove|deploy|enable|disable)(?:_(?!logs$|list$|status$|render$|view$|get$)\w+)?$|^mail_send$/;

const segments = (command: string) =>
  command
    .replace(/\$\(|[()`{}]/g, ";")
    .replace(/\b(?:do|then|else)\b/g, ";")
    .split(/&&|\|\||[;|&\n]/)
    .map((s) => s.trim().replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter(Boolean);

const DATA_TARGET = /(?:>|\btee(?:\s+-a)?)\s*\S+\.(?:md|txt|json|jsonl|ya?ml|csv|tsv|log)\b|\bgit(?:\s+-\S+(?:\s+\S+)?)*\s+commit\b|\bgh\s+pr\s+(?:create|edit)\b/;
/** A heredoc into a note or a commit message is words, not commands: only its first line is read. A script keeps its body. */
const withoutNotes = (command: string) => command.replace(/^(.*<<-?\s*(['"]?)(\w+)\2.*)\n[\s\S]*?\n[\t ]*\3[\t ]*$/gm, (all, head: string) => (DATA_TARGET.test(head) ? head : all));
const unquoted = (s: string) => s.replace(/'[^']*'|"[^"]*"/g, " ");
/** A path named in passing is no write: the target stands in the same part, or the part runs after `cd` there. */
function writesOwn(parts: string[]) {
  let inside = false;
  return parts.some((s) => {
    if (/^cd\s/.test(s)) inside = OWN_DIR.test(s);
    const text = unquoted(s);
    return (OWN.test(s) && WRITES_FILE.test(text)) || (inside && WRITES_HERE.test(text));
  });
}

/** Every part of a command is read before any verdict: a card must never carry a denied part past him. */
function bash(raw: string, self?: boolean): Verdict {
  if (/\bJARVIS_OK\b/.test(raw)) return { action: "deny", reason: "Этот флаг ставит только служба после его кнопки." };
  const command = withoutNotes(raw);
  // Quotes, brackets and commas go, so `bash -c 'gh pr merge 1'` and ["gh", "pr", "merge"] read like the plain call.
  const flat = command.replace(/["'`,\[\]()\\]/g, " ").replace(/\s+/g, " ");
  const plain = unquoted(command);
  const parts = segments(command).map((s) => s.replace(/["'`]/g, " "));
  if (HIS_BUTTON.test(flat) || (/\b(?:gh|curl)\b/.test(flat) && PR_API.test(flat)) || parts.some((s) => CURL_GITHUB.test(s) || (apiWrites(s) && /\/pulls\b/.test(s))))
    return { action: "deny", reason: "Вливает, ставит в очередь и открывает из драфта только владелец. Он сам сказал влить этот PR — вызови `land`. Иначе оставь PR драфтом и скажи, что проверить." };
  if (NOT_OURS.test(flat)) return { action: "deny", reason: "Чужие PR не ревьюим: вся работа только для владельца." };
  if (OPEN_PR.test(flat) && !/\s(?:--draft|-d)(?:[\s=]|$)/.test(plain)) return { action: "deny", reason: "PR открывай только драфтом: `gh pr create --draft`." };
  const noStart: Verdict = { action: "deny", reason: "Агентов запускает только владелец кнопкой. `codex-work.sh` разрешён." };
  // His word 11-18: review to clean with no question to him. The conveyor reviews a session's PR and fixes the findings; the session waits.
  if (/codex-pr-review\.sh/.test(flat)) return { action: "deny", reason: "Ревью Codex ведёт конвейер сам, и находки чинит он. Запусти в фоне `wait-clean <ссылка на PR>` и закончи ход строкой ⏳. Владельца нажать ревью не проси." };
  if (STARTS_AGENT.test(flat) || DETACHED.test(flat)) return noStart;
  if (LOCAL_API.test(flat) && HTTP_WRITE.test(flat)) return { action: "deny", reason: "Службой и Paperclip управляет только владелец кнопками." };
  if (/\bego-browser\b/.test(flat) && HIS_TELEGRAM.test(command)) return { action: "deny", reason: "Его Telegram агентам закрыт." };
  if (CONFIG.test(flat) || (!self && writesOwn(segments(command)))) return OWN_DENY;
  if (PUSH_PROTECTED.test(flat)) return { action: "deny", reason: "Пуш в main, staging и develop запрещён: только через PR." };
  for (const s of segments(command)) {
    if (/^(?:\S*\/)?(?:claude|codex)(?:\s|$)/.test(s.replace(WRAPPER, "")) && !/\s--?(?:version|help|v|h)\b/.test(s)) return noStart;
    if (/^git(?:\s+-\S+(?:\s+\S+)?)*\s+push\b/.test(s)) {
      const refs = s.split(/\s+/).slice(s.split(/\s+/).indexOf("push") + 1).filter((a) => !a.startsWith("-"));
      if (refs.some((r) => PROTECTED.test(r.split(":").pop()!)))
        return { action: "deny", reason: "Пуш в main, staging и develop запрещён: только через PR." };
    }
    const run = FULL_RUN.exec(s);
    if (run && !(run[2] ?? "").split(/\s+/).some((a) => /[/.]/.test(a) && !a.startsWith("-"))) // a path means a scoped run
      return { action: "deny", reason: `Полный \`pnpm ${run[1]}\` здесь запрещён: он кладёт машину. Проверяй точечно, полный прогон делает CI.` };
  }
  const comment = COMMENT.exec(flat);
  if (comment) return { action: "card", what: `GitHub: ${comment[1]}`, to: comment[2] ?? "?", text: raw.slice(0, 700) };
  if (parts.some(apiWrites) || GH_MUTATION.test(flat)) return { action: "card", what: "GitHub: запись через API", to: "GitHub", text: raw.slice(0, 700) };
  if (!self && segments(command).some((s) => SETTINGS.test(s) && WRITES_FILE.test(unquoted(s)))) return { action: "card", what: "Настройки и хуки Claude", to: "~/.claude", text: raw.slice(0, 700) };
  const closes = flat.match(/\bjira-done\.sh\b/g)?.length ?? 0;
  if (closes) {
    const one = closes === 1 ? CLOSE_ONE.exec(raw) : null;
    if (!one) return { action: "deny", reason: 'Закрывай по одному тикету, отдельной командой: `jira-done.sh KEY "comment"`. Без циклов, переменных и других команд.' };
    return { action: "card", what: "Закрыть тикет", to: one[1]!, text: one[2]!.slice(1, -1) };
  }
  if (/\bego-browser\b/.test(flat) && BROWSER_ACT.test(command)) return { action: "card", what: BROWSER, to: browserSites(command).join(", ") || "ego", text: raw.slice(0, 700) };
  return ALLOW;
}

/** self: a session that changes the service, hooks and settings on his word: every one but Входящие (his word 11-14). */
export function guard(tool: string, input: any, self?: boolean): Verdict {
  const shell = input?.command ?? input?.input ?? input?.cmd; // Bash, Monitor or any other tool that runs a command
  if (typeof shell === "string") { const v = bash(shell, self); if (v.action !== "allow") return v; }
  const file = String(input?.file_path ?? input?.notebook_path ?? input?.path ?? "");
  if (CONFIG.test(file)) return OWN_DENY;
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) {
    if (!self && OWN.test(file)) return OWN_DENY;
    if (!self && SETTINGS.test(file)) return { action: "card", what: "Настройки и хуки Claude", to: file, text: String(input?.new_string ?? input?.content ?? "").slice(0, 700) };
  }
  if (!tool.startsWith("mcp__")) return ALLOW;
  const name = tool.split("__").pop()!;
  if (SEND_TOOL.test(name) || (name === "neuronet_slack" && SEND_ACTION.test(String(input?.action ?? "")))) {
    const to = input?.channel_id ?? input?.channel ?? input?.issueIdOrKey ?? input?.to ?? input?.inputs?.issueIdOrKey ?? "?";
    const text = input?.message ?? input?.text ?? input?.commentBody ?? input?.body ?? JSON.stringify(input, null, 1);
    return { action: "card", what: name, to: String(to), text: String(text) };
  }
  if (name === "neuronet_chat") return { action: "deny", reason: "neuronet_chat дорогой: один вызов стоил $29. Дай поручение через `neuronet_submit`." }; // the cost comes from the session context, measured 2026-11-05
  if (isJob(tool)) {
    const job = markedJob(input);
    if (job === null || OPENS_WITH_WRITE.test(job)) return { action: "card", what: "Поручение Neuronet", to: "Neuronet", text: String(job ?? input?.message ?? "").slice(0, 700) };
  }
  if (name.startsWith("neuronet_") && NEURONET_WRITE.test(String(input?.action ?? "")))
    return { action: "card", what: name, to: String(input.action), text: JSON.stringify(input).slice(0, 700) };
  return ALLOW;
}

const KEY = /\b[A-Za-z][A-Za-z0-9]+-\d+\b/g; // branches and folders carry the key in lower case
const REPO_WRITE = new RegExp(String.raw`\bgit(?:\s+-\S+(?:\s+\S+)?)*\s+(?:push|commit)\b|\bgh${FLAGS}\s+pr${FLAGS}\s+(?:create|new|edit)\b|\bcommitter\b`);
/** Ticket keys a call would change. Reading a ticket he works on harms nothing, so reads return none. */
export function ticketWrites(tool: string, input: any): string[] {
  if (/^(slack_\w+|neuronet_slack|send_email|gmail_send\w*)$/.test(tool.split("__").pop()!)) return []; // a message only names a ticket; its own card guards the send
  if (guard(tool, input).action !== "card" && !REPO_WRITE.test(String(input?.command ?? ""))) return [];
  return [...new Set((JSON.stringify(input ?? {}).replace(/\\[nrt]/g, " ").match(KEY) ?? []).map((k) => k.toUpperCase()))];
}

/** The cron fleet belongs to everyone: this session may flip `enabled` on our own jobs and nothing else. */
export const cronCallAllowed = (a: any, ids: string[]) =>
  a?.action === "list" || (a?.action === "update" && ids.includes(a.jobId ?? a.id) && Object.keys(a.patch ?? {}).join() === "enabled");

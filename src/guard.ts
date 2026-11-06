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
  /^(slack_send_message|slack_schedule_message|slack_send_message_draft|slack_complete_file_upload|slack_create_canvas|slack_update_canvas|slack_create_conversation|slack_add_list_record|slack_update_list_record|slack_add_reaction|addOrEditJiraIssueComment|createJiraIssue|editJiraIssue|transitionJiraIssue|createConfluenceContent|updateConfluenceContent|neuronet_neo4j_write|executeWrite|executeDestructive|send_email|gmail_send\w*)$/;
const SEND_ACTION = /^(chat_|files_upload)/;

const FLAGS = String.raw`(?:\s+-\S+(?:\s+[^-\s]\S*)?)*`; // gh flags between the words: -R a/b, --repo=a/b
const ghPr = (words: string) => new RegExp(String.raw`\bgh${FLAGS}\s+pr${FLAGS}\s+(?:${words})\b`);
const HIS_BUTTON = ghPr("merge|ready|close|reopen");
const OPEN_PR = ghPr("create|new");
const PR_API = /enqueuePullRequest|enablePullRequestAutoMerge|mergePullRequest|markPullRequestReadyForReview|createPullRequest|mergeBranch|\/pulls\/\d+\/merge\b|\/merges\b/;
const PR_REST = /\bapi\b.*\/pulls\b.*(?:-X\s*POST|--method\s+POST|\s-[fF]\s|--field|--raw-field|--input)|\bcurl\b.*api\.github\.com.*(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request|\s-d\s|--data)/;
const COMMENT = new RegExp(String.raw`\bgh${FLAGS}\s+(pr\s+comment|pr\s+review|pr\s+edit|issue\s+(?:comment|create|close|edit))\b(?:\s+(\S+))?`); // pr edit: a title is a merge switch in automations
const API_WRITE = /\bapi\b(?!\s+graphql\b).*(?:\s-f|--field|--raw-field|--input|(?:-X|--method)[=\s]*(?:POST|PUT|PATCH|DELETE))|\bapi\b.*\bgraphql\b.*\bmutation\b/i;
// Only the service starts agents: a session starting one is a session /off cannot reach.
const STARTS_AGENT = new RegExp(String.raw`(?:^|[\s;&|/])(?:claude|codex)${FLAGS}\s+(?:-p\b|--print\b|e\b|exec\b|resume\b|agents\b|respawn\b|queue\b|mcp\b)|\blaunchctl\b|\bcrontab\b|\bnohup\b`);
// The fuses themselves. The two scripts a session runs on purpose are not a write target.
const OWN = /\.local\/share\/jarvis\/(?!(?:codex-work|jira-done)\.sh\s)|\.config\/jarvis\b/;
const OWN_DENY: Verdict = { action: "deny", reason: "Свою службу и её настройки сессия не меняет." };
const SETTINGS = /\.claude\/(?:settings|hooks\/)/; // the Инфра agent may change them, on his press
const WRITES_FILE = /(?<![\d&])>|\btee\b|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b|\bchmod\b|\bln\b|\btouch\b/;
const PUSH_PROTECTED = /\bgit(?:\s+-\S+(?:\s+\S+)?)*\s+push\b[^;&|]*(?:\s\+?(?:\S*:)?\+?(?:refs\/heads\/)?(?:main|staging|develop)(?:\s|$)|--all\b|--mirror\b)/;
const BROWSER_ACT = /\.click\(|\.press\(|\.fill\(|\.dblclick\(|\b(?:POST|PUT|PATCH|DELETE)\b|[mM]ethod\W+(?:post|put|patch|delete)\b/;
// A job handed to the Neuronet gateway runs with its own tools, so a write there is a write in his name.
const WRITE_WORDS = /\b(post|send|reply|comment|close|transition|merge|assign|grant|deploy|publish|notify|delete|revoke|approve|create (?:a |the )?(?:ticket|issue|pr|pull request|cron))\b|отправ|напиши|закрой|заведи|влей|выдай|ответь в|сообщи|опубликуй|перешли|удали|одобри/i;
const READ_ONLY = "READ ONLY"; // a job without this mark is a card: the door stays shut by default
const NEURONET_WRITE = /^(create|update|delete|place|order|run|wake|trigger|cancel|start|stop|set|add|remove|deploy|enable|disable)/;

const segments = (command: string) =>
  command
    .replace(/\$\(|[()`{}]/g, ";")
    .replace(/\b(?:do|then|else)\b/g, ";")
    .split(/&&|\|\||[;|&\n]/)
    .map((s) => s.trim().replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter(Boolean);

/** Every part of a command is read before any verdict: a card must never carry a denied part past him. */
function bash(command: string): Verdict {
  // Quotes, brackets and commas go, so `bash -c 'gh pr merge 1'` and ["gh", "pr", "merge"] read like the plain call.
  const flat = command.replace(/["'`,\[\]()\\]/g, " ").replace(/\s+/g, " ");
  const plain = command.replace(/'[^']*'|"[^"]*"/g, " ");
  if (/\bJARVIS_OK\b/.test(command)) return { action: "deny", reason: "Этот флаг ставит только служба после его кнопки." };
  if (HIS_BUTTON.test(flat) || PR_API.test(flat) || PR_REST.test(flat))
    return { action: "deny", reason: "Вливает, ставит в очередь и открывает из драфта только Элимир кнопкой в Telegram. Открой PR драфтом и скажи, что проверить." };
  if (OPEN_PR.test(flat) && !/\s(?:--draft|-d)(?:[\s=]|$)/.test(plain)) return { action: "deny", reason: "PR открывай только драфтом: `gh pr create --draft`." };
  if (STARTS_AGENT.test(flat)) return { action: "deny", reason: "Агентов запускает только Элимир кнопкой. `codex-work.sh` разрешён." };
  if (OWN.test(flat) && WRITES_FILE.test(plain)) return OWN_DENY;
  if (PUSH_PROTECTED.test(flat)) return { action: "deny", reason: "Пуш в main, staging и develop запрещён: только через PR." };
  for (const s of segments(command)) {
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
  if (comment) return { action: "card", what: `GitHub: ${comment[1]}`, to: comment[2] ?? "?", text: command.slice(0, 700) };
  if (API_WRITE.test(flat)) return { action: "card", what: "GitHub: запись через API", to: "GitHub", text: command.slice(0, 700) };
  if (SETTINGS.test(flat) && WRITES_FILE.test(plain)) return { action: "card", what: "Настройки и хуки Claude", to: "~/.claude", text: command.slice(0, 700) };
  const done = /\bjira-done\.sh\s+(\S+)/.exec(flat);
  if (done) return { action: "card", what: "Закрыть тикет", to: done[1]!, text: command.slice(0, 700) };
  if (/\bego-browser\b/.test(flat) && BROWSER_ACT.test(command)) return { action: "card", what: "Действие в браузере", to: "ego", text: command.slice(0, 700) };
  return ALLOW;
}

export function guard(tool: string, input: any): Verdict {
  const shell = input?.command ?? input?.input ?? input?.cmd; // Bash, Monitor or any other tool that runs a command
  if (typeof shell === "string") { const v = bash(shell); if (v.action !== "allow") return v; }
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) {
    const file = String(input?.file_path ?? input?.notebook_path ?? "");
    if (OWN.test(file)) return OWN_DENY;
    if (SETTINGS.test(file)) return { action: "card", what: "Настройки и хуки Claude", to: file, text: String(input?.new_string ?? input?.content ?? "").slice(0, 700) };
  }
  if (!tool.startsWith("mcp__")) return ALLOW;
  const name = tool.split("__").pop()!;
  if (SEND_TOOL.test(name) || (name === "neuronet_slack" && SEND_ACTION.test(String(input?.action ?? "")))) {
    const to = input?.channel_id ?? input?.channel ?? input?.issueIdOrKey ?? input?.to ?? input?.inputs?.issueIdOrKey ?? "?";
    const text = input?.message ?? input?.text ?? input?.commentBody ?? input?.body ?? JSON.stringify(input, null, 1);
    return { action: "card", what: name, to: String(to), text: String(text) };
  }
  const job = String(input?.message ?? "");
  if (/^neuronet_(submit|chat)$/.test(name) && (!job.includes(READ_ONLY) || WRITE_WORDS.test(job)))
    return { action: "card", what: "Поручение Neuronet", to: "Neuronet", text: job.slice(0, 700) };
  if (name.startsWith("neuronet_") && NEURONET_WRITE.test(String(input?.action ?? "")))
    return { action: "card", what: name, to: String(input.action), text: JSON.stringify(input).slice(0, 700) };
  return ALLOW;
}

const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;
/** Ticket keys a call would change. Reading a ticket he works on harms nothing, so reads return none. */
export function ticketWrites(tool: string, input: any): string[] {
  const writes = guard(tool, input).action === "card" || /\bgit\s+(?:push|commit)\b|\bgh\s+pr\s+(?:create|new|edit)\b/.test(String(input?.command ?? ""));
  return writes ? [...new Set(JSON.stringify(input ?? {}).match(KEY) ?? [])] : [];
}

/** The cron fleet belongs to everyone: this session may flip `enabled` on our own jobs and nothing else. */
export const cronCallAllowed = (a: any, ids: string[]) =>
  a?.action === "list" || (a?.action === "update" && ids.includes(a.jobId ?? a.id) && Object.keys(a.patch ?? {}).join() === "enabled");

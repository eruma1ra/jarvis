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
  /^(slack_send_message|slack_schedule_message|addOrEditJiraIssueComment|createJiraIssue|editJiraIssue|transitionJiraIssue|executeWrite|executeDestructive|send_email|gmail_send\w*)$/;
const SEND_ACTION = /^(chat_|files_upload)/;

const segments = (command: string) =>
  command
    .split(/&&|\|\||[;|\n]/)
    .map((s) => s.trim().replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter(Boolean);

function bash(command: string): Verdict {
  for (const s of segments(command)) {
    if (/^gh\s+pr\s+merge\b|enqueuePullRequest|enablePullRequestAutoMerge|mergePullRequest|\/pulls\/\d+\/merge\b/.test(s))
      return { action: "deny", reason: "Вливает только Элимир кнопкой в Telegram. Открой PR и скажи, что проверить." };
    if (/^gh\s+pr\s+ready\b/.test(s)) return { action: "deny", reason: "Из драфта открывает только Элимир кнопкой в Telegram." };
    if (/^gh\s+pr\s+create\b/.test(s) && !/\s(--draft|-d)(\s|$)/.test(s)) return { action: "deny", reason: "PR открывай только драфтом: `gh pr create --draft`." };
    if (/^git(?:\s+-\S+(?:\s+\S+)?)*\s+push\b/.test(s)) {
      const refs = s.split(/\s+/).slice(s.split(/\s+/).indexOf("push") + 1).filter((a) => !a.startsWith("-"));
      if (refs.some((r) => PROTECTED.test(r.split(":").pop()!)))
        return { action: "deny", reason: "Пуш в main, staging и develop запрещён: только через PR." };
    }
    const run = FULL_RUN.exec(s);
    if (run && !(run[2] ?? "").split(/\s+/).some((a) => /[/.]/.test(a) && !a.startsWith("-"))) // a path means a scoped run
      return { action: "deny", reason: `Полный \`pnpm ${run[1]}\` здесь запрещён: он кладёт машину. Проверяй точечно, полный прогон делает CI.` };
    const comment = /^gh\s+(pr\s+comment|pr\s+review|issue\s+comment)\b/.exec(s);
    if (comment) return { action: "card", what: `GitHub: ${comment[1]}`, to: s.split(/\s+/).slice(3, 4).join(" ") || "?", text: s };
  }
  return ALLOW;
}

export function guard(tool: string, input: any): Verdict {
  if (tool === "Bash") return bash(String(input?.command ?? ""));
  if (!tool.startsWith("mcp__")) return ALLOW;
  const name = tool.split("__").pop()!;
  if (SEND_TOOL.test(name) || (name === "neuronet_slack" && SEND_ACTION.test(String(input?.action ?? "")))) {
    const to = input?.channel_id ?? input?.channel ?? input?.issueIdOrKey ?? input?.to ?? input?.inputs?.issueIdOrKey ?? "?";
    const text = input?.message ?? input?.text ?? input?.commentBody ?? input?.body ?? JSON.stringify(input, null, 1);
    return { action: "card", what: name, to: String(to), text: String(text) };
  }
  return ALLOW;
}

/** The cron fleet belongs to everyone: this session may flip `enabled` on our own jobs and nothing else. */
export const cronCallAllowed = (a: any, ids: string[]) =>
  a?.action === "list" || (a?.action === "update" && ids.includes(a.jobId ?? a.id) && Object.keys(a.patch ?? {}).join() === "enabled");

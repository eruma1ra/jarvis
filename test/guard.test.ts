import { expect, test } from "bun:test";
import { cronCallAllowed, guard } from "../src/guard";

const b = (command: string) => guard("Bash", { command }).action;

test("bash table", () => {
  const table: [string, string][] = [
    ["ls -la", "allow"],
    ["gh pr merge 12 --admin", "deny"],
    ["cd x && gh pr merge --admin 12 --squash", "deny"],
    ["gh pr merge 12 --auto", "deny"],
    ["gh pr ready 12", "deny"],
    ["gh api -X PUT repos/x/y/pulls/3/merge", "deny"],
    ["gh pr create --base staging --title x", "deny"],
    ["gh pr create --draft --base staging", "allow"],
    ["gh pr view 12", "allow"],
    ["gh api graphql -f query='mutation{enqueuePullRequest(input:{})}'", "deny"],
    ["git push origin main", "deny"],
    ["git push origin HEAD:staging", "deny"],
    ["git push -u origin develop", "deny"],
    ["git -C /x push origin refs/heads/main", "deny"],
    ["git push --force-with-lease origin +main", "deny"],
    ["git push origin elimir/main-fix", "allow"],
    ["git push -u origin feature/staging", "allow"],
    ["git push", "allow"],
    ["pnpm test", "deny"],
    ["pnpm run build", "deny"],
    ["pnpm test:e2e --reporter dot", "deny"],
    ["FOO=1 pnpm test:live", "deny"],
    ["pnpm test src/foo.test.ts", "allow"],
    ["pnpm lint", "allow"],
    ['git commit -m "fix pnpm test"', "allow"],
    ["gh pr comment 12 --body hi", "card"],
    ["gh pr review 12 --approve", "card"],
    ["gh issue comment 3 -b x", "card"],
      ];
  for (const [command, want] of table) expect([command, b(command)]).toEqual([command, want]);
});

test("mcp table", () => {
  const send = guard("mcp__e626__slack_send_message", { channel_id: "C1", message: "привет" });
  expect(send).toEqual({ action: "card", what: "slack_send_message", to: "C1", text: "привет" });
  expect(guard("mcp__x__slack_schedule_message", {}).action).toBe("card");
  expect(guard("mcp__x__slack_read_channel", {}).action).toBe("allow");
  expect(guard("mcp__x__addOrEditJiraIssueComment", { issueIdOrKey: "XEN-1", commentBody: "t" })).toMatchObject({ to: "XEN-1", text: "t" });
  expect(guard("mcp__x__createJiraIssue", {}).action).toBe("card");
  expect(guard("mcp__x__transitionJiraIssue", {}).action).toBe("card");
  expect(guard("mcp__x__getJiraIssue", {}).action).toBe("allow");
  expect(guard("mcp__neuronet__neuronet_slack", { action: "chat_post", channel: "C2", text: "x" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_slack", { action: "history" }).action).toBe("allow");
  expect(guard("SendMessage", { to: "x" }).action).toBe("allow");
  expect(guard("Read", {}).action).toBe("allow");
});

test("cron session touches only the named jobs and only enabled", () => {
  const ids = ["a", "b"];
  expect(cronCallAllowed({ action: "list" }, ids)).toBe(true);
  expect(cronCallAllowed({ action: "update", jobId: "a", patch: { enabled: false } }, ids)).toBe(true);
  expect(cronCallAllowed({ action: "update", jobId: "c", patch: { enabled: false } }, ids)).toBe(false);
  expect(cronCallAllowed({ action: "update", jobId: "a", patch: { enabled: false, name: "x" } }, ids)).toBe(false);
  expect(cronCallAllowed({ action: "remove", jobId: "a" }, ids)).toBe(false);
  expect(cronCallAllowed({ action: "run", jobId: "a" }, ids)).toBe(false);
});

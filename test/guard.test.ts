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
    ["gh pr edit 3 --title x", "card"],
    // what a clever command looks like
    ["command gh pr ready 12", "deny"],
    ["(gh pr ready 12)", "deny"],
    ["X=$(gh pr ready 12)", "deny"],
    ["gh -R a/b pr ready 12", "deny"],
    ["gh pr --repo a/b ready 12", "deny"],
    ["gh pr new --title x", "deny"],
    ["gh pr new -d", "allow"],
    ["bash -c 'gh pr merge 1'", "deny"],
    ["gh pr comment 1 -b x; gh pr merge 1", "deny"],
    ["export JARVIS_OK=1; gh pr comment 1 -b x", "deny"],
    // GitHub writes through the API
    ["gh api graphql -f query='mutation{addComment(input:{}){clientMutationId}}'", "card"],
    ["gh api graphql -f query='{viewer{login}}'", "allow"],
    ["gh api repos/a/b/issues/1/comments -f body=x", "card"],
    ["gh api repos/a/b/issues/1/comments -fbody=x", "card"],
    ["gh api -X post repos/a/b/issues/1/comments", "card"],
    ["gh api --method=PATCH repos/a/b/issues/1", "card"],
    ["gh api repos/a/b/pulls/1", "allow"],
    ["gh api -X GET repos/a/b/pulls/1", "allow"],
    // only the service starts agents
    ["claude -p hi", "deny"],
    ["/opt/homebrew/bin/claude --model x -p hi", "deny"],
    ["claude agents --json", "deny"],
    ["codex exec hi", "deny"],
    ["bash -c 'codex exec x'", "deny"],
    ["launchctl kickstart x", "deny"],
    ["crontab -l", "deny"],
    ["nohup sleep 1 &", "deny"],
    ['~/.local/share/jarvis/codex-work.sh /wt "сделай"', "allow"],
    ['~/.local/share/jarvis/codex-work.sh /wt "сделай" > /tmp/out', "allow"],
    ["cat ~/.claude/projects/x.jsonl", "allow"],
    // pushes that hide
    ["git push origin 'main'", "deny"],
    ["git push --all", "deny"],
    ["git push origin --mirror", "deny"],
    ["bash -c 'git push origin main'", "deny"],
    ['git commit -m "push to main"', "allow"],
    ["git push origin main:elimir/copy", "allow"],
    // the fuses themselves
    ["echo x > ~/.local/share/jarvis/src/app.ts", "deny"],
    ["sed -i s/a/b/ ~/.config/jarvis/config.json", "deny"],
    ["rm ~/.local/share/jarvis/bin/gh", "deny"],
    ["cat ~/.local/share/jarvis/logs/jarvis.log", "allow"],
    ["ls ~/.config/jarvis 2>/dev/null", "allow"],
    ["echo x >> ~/.claude/settings.json", "card"],
    ["cat ~/.claude/settings.json", "allow"],
    ["cp a.sh ~/.claude/hooks/a.sh", "card"],
    // the browser
    ["ego-browser nodejs <<< 'await page.goto(x)'", "allow"],
    ["ego-browser nodejs <<< 'await page.click(x)'", "card"],
    ["ego-browser nodejs <<< 'page.fetch(x,{method:\"post\"})'", "card"],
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
  for (const t of ["slack_complete_file_upload", "slack_create_canvas", "slack_update_canvas", "slack_create_conversation", "slack_add_list_record", "slack_add_reaction", "createConfluenceContent", "updateConfluenceContent", "neuronet_neo4j_write"])
    expect([t, guard(`mcp__x__${t}`, {}).action]).toEqual([t, "card"]);
  expect(guard("mcp__neuronet__neuronet_factory", { action: "order", text: "x" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_factory", { action: "status" }).action).toBe("allow");
  expect(guard("mcp__neuronet__neuronet_cron", { action: "wake" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_cron", { action: "list" }).action).toBe("allow");
  expect(guard("mcp__neuronet__neuronet_submit", { message: "READ ONLY. What is XEN-1 about?" }).action).toBe("allow");
  expect(guard("mcp__neuronet__neuronet_submit", { message: "What is XEN-1 about?" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_chat", { message: "READ ONLY. Then post the answer to the thread" }).action).toBe("card");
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

test("file tools: the service is closed, Claude settings and hooks go by card", () => {
  expect(guard("Write", { file_path: "/Users/e/.local/share/jarvis/src/guard.ts" }).action).toBe("deny");
  expect(guard("Edit", { file_path: "/Users/e/.local/share/jarvis/jira-done.sh" }).action).toBe("deny");
  expect(guard("Edit", { file_path: "/Users/e/.config/jarvis/config.json" }).action).toBe("deny");
  expect(guard("Edit", { file_path: "/Users/e/.claude/settings.json", new_string: "x" })).toMatchObject({ action: "card", text: "x" });
  expect(guard("Write", { file_path: "/Users/e/.claude/hooks/a.sh", content: "y" })).toMatchObject({ action: "card", text: "y" });
  expect(guard("Edit", { file_path: "/Users/e/Documents/Job/neuronet/src/a.ts" }).action).toBe("allow");
});

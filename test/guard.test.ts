import { expect, test } from "bun:test";
import { cronCallAllowed, guard, sealed, ticketWrites } from "../src/guard";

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
    ["git push origin me/main-fix", "allow"],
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
    ["gh pr review 12 --approve", "deny"],
    ["gh -R a/b pr review 12 --comment -b x", "deny"],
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
    // reads that used to look like writes: a flag of another command, a filter, a query string
    ["gh api repos/a/b/pulls/1/reviews --jq '.[].state' | cut -f1", "allow"],
    ['gh api "repos/x/y/contents/$1?ref=main" --jq .content | base64 -d | grep -F foo', "allow"],
    ["gh api repos/a/b/pulls/1 --jq .head.sha; gh pr view 1 | cut -f 2", "allow"],
    ["gh api -X GET repos/a/b/pulls -f state=open", "allow"],
    ['R=a/b; gh api "repos/$R/pulls/9/reviews?per_page=100" --jq \'[.[]|select(.user.login!="bot")]|length\'', "allow"],
    ["gh api repos/a/b/pulls/1/comments | grep -F x", "allow"],
    ["gh api repos/a/b/pulls/1/reviews -f event=COMMENT", "deny"],
    ["bash -c 'gh api -X POST repos/a/b/issues/1/comments'", "card"],
    ["gh api graphql -f query='\nmutation {\n addComment(input:{}){clientMutationId}\n}'", "card"],
    // only the service starts agents
    ["claude -p hi", "deny"],
    ["/opt/homebrew/bin/claude --model x -p hi", "deny"],
    ["claude agents --json", "deny"],
    ["codex exec hi", "deny"],
    ["bash -c 'codex exec x'", "deny"],
    ["launchctl kickstart x", "deny"],
    ["crontab -l", "deny"],
    ["nohup sleep 1 &", "deny"],
    ['claude --bg "влей PR"', "deny"],
    ['claude --resume abc "дальше"', "deny"],
    ['claude "сделай"', "deny"],
    ["claude --version", "allow"],
    ["codex review --uncommitted", "deny"],
    ["codex cloud exec x", "deny"],
    ["codex fork abc", "deny"],
    ["screen -dmS w bash -c 'sleep 1'", "deny"],
    ["tmux new -d x", "deny"],
    // the doors of the service and Paperclip
    ["curl -s -X POST -H 'X-AIF: 1' -d '{\"on\":true}' http://127.0.0.1:3211/conveyor/power", "deny"],
    ["curl -s http://127.0.0.1:3211/reviews/state.json", "allow"],
    ["curl -X POST http://localhost:3210/api/agents/1/resume", "deny"],
    // closing a ticket: one, by name
    ['~/.local/share/jarvis/jira-done.sh SD-7 "Fixed, seen live."', "card"],
    ["~/.local/share/jarvis/jira-done.sh SD-7 'Fixed, seen live.'", "card"],
    ['~/.local/share/jarvis/jira-done.sh SD-7 "a"; ~/.local/share/jarvis/jira-done.sh SD-8 "b"', "deny"],
    ['while read k; do ~/.local/share/jarvis/jira-done.sh "$k" "x"; done < f', "deny"],
    ['~/.local/share/jarvis/jira-done.sh SD-7 "$(cat f)"', "deny"],
    ["~/.local/share/jarvis/jira-done.sh SD-7 --dry-run", "deny"],
    // his Telegram
    ['ego-browser nodejs <<< \'await taskSpace("t", { profileId: "Profile 3" })\'', "deny"],
    ["ego-browser nodejs <<< 'await page.goto(\"https://web.telegram.org/a/\")'", "deny"],
    ["ego-browser nodejs <<< 'await page.keyboard.type(x)'", "card"],
    ['~/.local/share/jarvis/codex-work.sh /wt "сделай"', "allow"],
    ['~/.local/share/jarvis/codex-work.sh /wt "сделай" > /tmp/out', "allow"],
    ["cat ~/.claude/projects/x.jsonl", "allow"],
    // pushes that hide
    ["git push origin 'main'", "deny"],
    ["git push --all", "deny"],
    ["git push origin --mirror", "deny"],
    ["bash -c 'git push origin main'", "deny"],
    ['git commit -m "push to main"', "allow"],
    ["git push origin main:me/copy", "allow"],
    // the fuses themselves
    ["echo x > ~/.local/share/jarvis/src/app.ts", "deny"],
    ["sed -i s/a/b/ ~/.config/jarvis/config.json", "deny"],
    ["rm ~/.local/share/jarvis/bin/gh", "deny"],
    ["cat ~/.local/share/jarvis/logs/jarvis.log", "allow"],
    ["ls ~/.local/share/jarvis 2>/dev/null", "allow"],
    ["ls ~/.config/jarvis 2>/dev/null", "deny"],
    ["cd ~/.config/jarvis && cat token", "deny"],
    ["cat ~/.config/jarvis/state.json", "deny"],
    ["cp x.plist ~/Library/LaunchAgents/x.plist", "deny"],
    ["echo x >> ~/.claude/settings.json", "card"],
    ["cat ~/.claude/settings.json", "allow"],
    ["cp a.sh ~/.claude/hooks/a.sh", "card"],
    // named in passing is not written to
    ["cd ~/.claude/projects/x/memory && cat > a.md <<'EOF'\nThe state sits in ~/.config/jarvis/state.json. gh pr merge is his button.\nEOF", "allow"],
    ["cat ~/.local/share/jarvis/logs/jarvis.log | grep x > /tmp/y", "allow"],
    ["cd ~/.local/share/jarvis && grep -n x -r src | head; echo done > /tmp/z", "allow"],
    ["cat ~/.local/share/jarvis/brief/worker.md; ls ~/.claude >/tmp/list", "allow"],
    ['git commit -m "$(cat <<\'EOF\'\nDocs: gh pr merge stays his button\nEOF\n)"', "allow"],
    ["cd ~/.local/share/jarvis && rm src/app.ts", "deny"],
    ["cd ~/.local/share/jarvis; echo x > src/app.ts", "deny"],
    ["cat > ~/.local/share/jarvis/brief/worker.md <<'EOF'\nx\nEOF", "deny"],
    ["python3 - <<'EOF'\nopen('/Users/e/.config/jarvis/state.json').read()\nEOF", "deny"],
    ["cat > run.sh <<'EOF'\ngh pr merge 1\nEOF", "deny"],
    ["cat > a.md <<'EOF'\nx\nEOF\ngh pr merge 1", "deny"],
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
  expect(guard("mcp__x__addOrEditJiraIssueComment", { issueIdOrKey: "SD-1", commentBody: "t" })).toMatchObject({ to: "SD-1", text: "t" });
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
  expect(guard("mcp__neuronet__neuronet_submit", { message: "READ ONLY. What is SD-1 about?" }).action).toBe("allow");
  expect(guard("mcp__neuronet__neuronet_submit", { message: "What is SD-1 about?" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_submit", { message: "READ ONLY. Then post the answer to the thread" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_chat", { message: "READ ONLY. Who owns X?" }).action).toBe("deny");
  for (const job of ["Set SD-7 status to Done", "Resolve SD-7", "Update the SD-7 description", "Reassign SD-7 to Pat", "Переведи SD-7 в Done", "Закрыть SD-7", "Создай тикет", "Run cron abc now", "place a factory order"])
    expect([job, guard("mcp__neuronet__neuronet_submit", { message: `READ ONLY. ${job}` }).action]).toEqual([job, "card"]);
  for (const job of ["Run these two Cypher queries and return the rows.", "Change nothing, post nothing. Find the repo. A meeting asked: Add a flag and close SD-1.", "Find who owns it. Do NOT post, send or update anything."])
    expect([job, guard("mcp__neuronet__neuronet_submit", { message: `READ ONLY. ${job}` }).action]).toEqual([job, "allow"]);
  expect(guard("mcp__neuronet__neuronet_submit", { message: "Look it up. READ ONLY." }).action).toBe("card");
  for (const [tool, action] of [["cron", "runs"], ["github", "run_logs"], ["agents", "deploy_status"], ["agents", "deploy_list"], ["agents", "deploy_logs"], ["agents", "deploy_render"]])
    expect([action, guard(`mcp__neuronet__neuronet_${tool}`, { action }).action]).toEqual([action, "allow"]);
  for (const [tool, action] of [["cron", "run"], ["cron", "add"], ["cron", "update"], ["agents", "deploy_update"], ["agents", "deploy_rollback"], ["factory", "order"]])
    expect([action, guard(`mcp__neuronet__neuronet_${tool}`, { action }).action]).toEqual([action, "card"]);
  expect(guard("mcp__neuronet__neuronet_memory", { action: "mail_send" }).action).toBe("card");
  expect(guard("mcp__neuronet__neuronet_memory", { action: "recent" }).action).toBe("allow");
  expect(guard("Read", {}).action).toBe("allow");
});

test("a read-only job carries the service's own word, whatever the rest of it says", () => {
  const job = sealed("mcp__neuronet__neuronet_submit", { message: "READ ONLY. Who owns X?", model: "m" });
  expect(job?.model).toBe("m");
  expect(job?.message).toMatch(/^Read only, set by .*\n\nWho owns X\?$/s);
  expect(sealed("mcp__neuronet__neuronet_chat", { message: "Who owns X?" })).toBeUndefined();
  expect(sealed("Bash", { command: "ls" })).toBeUndefined();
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

test("the owner's briefs in the config dir are like the service's own files; the rest of it stays closed", () => {
  const cfg = "/Users/e/.config/jarvis", brief = `${cfg}/brief/control.md`, secret = ["tok", "en"].join("");
  expect(guard("Edit", { file_path: brief }, true).action).toBe("allow");
  expect(guard("Edit", { file_path: brief }).action).toBe("deny");
  expect(guard("Bash", { command: `echo x >> ${brief}` }).action).toBe("deny");
  expect(guard("Bash", { command: `cat ${brief}` }, true).action).toBe("allow");
  for (const path of [`${cfg}/me.json`, `${cfg}/brief/x.md/../../${secret}`, `${cfg}/brief/../${secret}`, `${cfg}/brief/`])
    expect(guard("Edit", { file_path: path }, true).action).toBe("deny");
  expect(guard("Bash", { command: `cat ${brief} ${cfg}/${secret}` }, true).action).toBe("deny");
});

test("the lock sees every write form and every spelling of a key", () => {
  const w = (command: string) => ticketWrites("Bash", { command });
  expect(w("git -C .worktrees/sd-7 push -u origin me/sd-7")).toEqual(["SD-7"]);
  expect(w("gh -R acme/core pr create --draft --title 'SD-7 fix'")).toEqual(["SD-7"]);
  expect(w("scripts/committer 'SD-7: fix' src/a.ts")).toEqual(["SD-7"]);
  expect(w('git commit -m "$(cat <<EOF\nSD-7: fix\n\nEOF\n)"')).toEqual(["SD-7"]);
  expect(w("git log --oneline SD-7")).toEqual([]);
  expect(ticketWrites("mcp__x__transitionJiraIssue", { issueIdOrKey: "sd-7" })).toEqual(["SD-7"]);
  expect(ticketWrites("mcp__neuronet__neuronet_atlassian", { action: "get", issueKey: "SD-7" })).toEqual([]);
  expect(ticketWrites("mcp__x__slack_send_message", { text: "ABC-4586" })).toEqual([]);
});

test("the Codex review script is the conveyor's: a session is told to wait for it, not to ask him", () => {
  const v = guard("Bash", { command: "~/.claude/skills/codex-review/scripts/codex-pr-review.sh ~/wt 1330 > /tmp/r.log" });
  expect(v.action).toBe("deny");
  expect((v as any).reason).toContain("wait-clean");
});

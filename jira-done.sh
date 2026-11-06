#!/bin/bash
# jira-done.sh <KEY> "<English comment>" [--dry-run]
# Moves one of Elimir's own tickets to Done and leaves the comment. His click on the Jarvis card is the yes: the hook
# jira-own-tickets.sh stops this script until then. Runs in ego lite, the only local Jira login. Exit 5: not his ticket.
set -euo pipefail
KEY="${1:?key}"; COMMENT="${2:?comment}"; DRY="${3:-}"
[[ "$KEY" =~ ^[A-Z][A-Z0-9]+-[0-9]+$ ]] || { echo "bad key: $KEY" >&2; exit 2; }
export KEY COMMENT DRY
SCRIPT="$(python3 - <<'PY'
import json, os
print(f"""const KEY = {json.dumps(os.environ['KEY'])}, COMMENT = {json.dumps(os.environ['COMMENT'])}, DRY = {json.dumps(bool(os.environ['DRY']))};
const ME = "712020:9d6a83f6-38a7-401f-a6c0-c722617f76e1";
const task = await taskSpace("jira done {os.getpid()}", {{ profileId: "Profile 2" }});
const page = task.page("p1");
const json = {{ "Content-Type": "application/json" }};
try {{
  await page.goto("https://xsolla.atlassian.net/rest/api/3/myself", {{ waitUntil: "domcontentloaded" }});
  const issue = await page.fetch(`/rest/api/3/issue/${{KEY}}?fields=assignee,status`);
  if (!issue.ok) throw new Error(`read ${{KEY}}: ${{issue.status}}`);
  const f = JSON.parse(issue.body).fields;
  if (f.assignee?.accountId !== ME) {{ console.log(`NOT_HIS ${{KEY}}: ${{f.assignee?.displayName ?? "no assignee"}}`); process.exitCode = 5; }}
  else {{
    const all = JSON.parse((await page.fetch(`/rest/api/3/issue/${{KEY}}/transitions`)).body).transitions;
    const done = all.find((t) => /^(готово|done|closed|resolved)$/i.test(t.to?.name ?? ""));
    if (!done) throw new Error(`${{KEY}} in ${{f.status.name}}: no Done step, only ${{all.map((t) => t.to.name).join(", ")}}`);
    if (DRY) console.log(`DRY ${{KEY}}: ${{f.status.name}} -> ${{done.to.name}} (transition ${{done.id}})`);
    else {{
      const moved = await page.fetch(`/rest/api/3/issue/${{KEY}}/transitions`, {{ method: "POST", headers: json, body: JSON.stringify({{ transition: {{ id: done.id }} }}) }});
      if (!moved.ok) throw new Error(`${{KEY}} move: ${{moved.status}} ${{moved.body.slice(0, 300)}}`);
      const doc = {{ type: "doc", version: 1, content: [{{ type: "paragraph", content: [{{ type: "text", text: COMMENT }}] }}] }};
      const said = await page.fetch(`/rest/api/3/issue/${{KEY}}/comment`, {{ method: "POST", headers: json, body: JSON.stringify({{ body: doc }}) }});
      console.log(said.ok ? `DONE ${{KEY}}` : `DONE ${{KEY}}, comment failed: ${{said.status}}`);
    }}
  }}
}} finally {{ await task.finish({{ keep: [] }}); }}""")
PY
)"
exec ego-browser nodejs <<<"$SCRIPT"

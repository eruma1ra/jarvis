#!/bin/bash
# jira-done.sh <KEY> "<English comment>" [--dry-run]
# Moves one of the owner's own tickets to Done with the comment, in one step. His click on the Jarvis card is the yes:
# the service sets JARVIS_OK only after it. Runs in ego lite, the only local Jira login. Exit 5: not his ticket. Exit 126: no press.
set -euo pipefail
KEY="${1:?key}"; COMMENT="${2:?comment}"; DRY="${3:-}"
JIRA="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["jiraUrl"])' "${JARVIS_DIR:-$HOME/.config/jarvis}/me.json")"
[[ "$KEY" =~ ^[A-Z][A-Z0-9]+-[0-9]+$ ]] || { echo "bad key: $KEY" >&2; exit 2; }
[[ "$COMMENT" == -* ]] && { echo "a flag where the comment goes: $COMMENT" >&2; exit 2; }
[ -n "${JARVIS_OK:-}" ] || [ "$DRY" = "--dry-run" ] || { echo "Закрывает только кнопка владельца на карточке." >&2; exit 126; }
export KEY COMMENT DRY JIRA
SCRIPT="$(python3 - <<'PY'
import json, os
print(f"""const KEY = {json.dumps(os.environ['KEY'])}, COMMENT = {json.dumps(os.environ['COMMENT'])}, DRY = {json.dumps(bool(os.environ['DRY']))};
const task = await taskSpace("jira done {os.getpid()}", {{ profileId: "Profile 2" }});
const page = task.page("p1");
const json = {{ "Content-Type": "application/json" }};
try {{
  await page.goto({json.dumps(os.environ['JIRA'] + "/rest/api/3/myself")}, {{ waitUntil: "domcontentloaded" }});
  const me = await page.fetch("/rest/api/3/myself");
  const ME = me.ok ? JSON.parse(me.body).accountId : undefined;
  if (!ME) throw new Error(`who am I: ${{me.status}}`); // an unassigned ticket must never pass as his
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
      const doc = {{ type: "doc", version: 1, content: [{{ type: "paragraph", content: [{{ type: "text", text: COMMENT }}] }}] }};
      const move = (extra) => page.fetch(`/rest/api/3/issue/${{KEY}}/transitions`, {{ method: "POST", headers: json, body: JSON.stringify({{ transition: {{ id: done.id }}, ...extra }}) }});
      const both = await move({{ update: {{ comment: [{{ add: {{ body: doc }} }}] }} }});
      if (!both.ok) {{ // some workflows take no comment on the step: then the comment goes first, so a failure leaves the ticket open
        const said = await page.fetch(`/rest/api/3/issue/${{KEY}}/comment`, {{ method: "POST", headers: json, body: JSON.stringify({{ body: doc }}) }});
        if (!said.ok) throw new Error(`${{KEY}} comment: ${{said.status}} ${{said.body.slice(0, 300)}}`);
        const moved = await move({{}});
        if (!moved.ok) throw new Error(`${{KEY}} commented, not moved: ${{moved.status}} ${{moved.body.slice(0, 300)}}`);
      }}
      console.log(`DONE ${{KEY}}`);
    }}
  }}
}} finally {{ await task.finish({{ keep: [] }}); }}""")
PY
)"
exec ego-browser nodejs <<<"$SCRIPT"

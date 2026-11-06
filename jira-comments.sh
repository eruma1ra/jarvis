#!/bin/bash
# jira-comments.sh <KEY...>: who wrote last on these tickets, as JSON. Read only. Runs in ego lite: the Jira API hands back
# megabytes of comments, so they are read here and a model never sees them. Comments by Elimir and by bots are left out.
set -euo pipefail
for k in "$@"; do [[ "$k" =~ ^[A-Z][A-Z0-9]+-[0-9]+$ ]] || { echo "bad key: $k" >&2; exit 2; }; done
BODY="$(cat <<'JS'
const ME = "712020:9d6a83f6-38a7-401f-a6c0-c722617f76e1";
const task = await taskSpace(`jira read ${process.pid}`, { profileId: "Profile 2" });
const page = task.page("p1");
const out = [];
try {
  await page.goto("https://xsolla.atlassian.net/rest/api/3/myself", { waitUntil: "domcontentloaded" });
  for (const key of keys) {
    const r = await page.fetch(`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=1`);
    if (!r.ok) continue;
    const c = JSON.parse(r.body).comments?.[0];
    if (!c || c.author?.accountId === ME || c.author?.accountType === "app" || /\bbot\b|automation/i.test(c.author?.displayName ?? "")) continue;
    out.push({ id: `jira-${key}-${c.id}`, source: "jira", who: c.author?.displayName ?? "?", where: key, url: `https://xsolla.atlassian.net/browse/${key}?focusedCommentId=${c.id}` });
  }
} finally { await task.finish({ keep: [] }); }
console.log(JSON.stringify(out));
JS
)"
exec ego-browser nodejs <<<"const keys = \"$*\".split(\" \");
$BODY"

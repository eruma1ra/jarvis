#!/bin/bash
# codex-work.sh <worktree> <task> [image...]
# One Codex worker (gpt-6.1-sol high, the owner's personal ChatGPT login) per worktree. It remembers: the next task in the same
# worktree resumes the same session, so a follow-up needs no retelling. It only edits files: workspace-write sandbox, no network,
# no MCP, a home of its own with the global prompt and the skills. So it cannot commit, push or send anything; the Claude session
# that started it reads the diff and commits. --new starts a fresh session in this worktree.
# Exit 4: not a personal login. Exit 3: the checkout carries its own .codex/. Exit 2: not under ~/Documents/Job. Exit 1: Codex failed, its log tail is printed.
set -euo pipefail
W="$(cd -P "${1:?worktree}" && pwd -P)"; TASK="${2:?task}"
case "$W" in "$HOME/Documents/Job/"*) ;; *) echo "Только внутри ~/Documents/Job: $W" >&2; exit 2 ;; esac  # never the service or the hooks
CODEX_ISO=jarvis-codex
. "$HOME/.local/share/paperclip-ai-factory/control/codex-login.sh"
ln -sfn "$HOME/.config/global-prompt/AGENTS.md" "$ISO/codex/AGENTS.md"
ln -sfn "$HOME/.agents" "$ISO/home/.agents"
OUT="$(mktemp "$ISO/out.XXXXXX")"
mkdir -p "$ISO/sessions"; KEY="$ISO/sessions/$(printf %s "$W" | shasum | cut -c1-16)"
FRESH=""; if [ "${3:-}" = "--new" ]; then FRESH=1; set -- "$1" "$2" "${@:4}"; fi
[ -z "$FRESH" ] || rm -f "$KEY"
PROMPT="You are a Codex worker. A Claude session gave you one task in this checkout. Read the AGENTS.md of this repository first and follow it.
Edit files only. Do not commit, push, create branches or touch git config.
Do not run full builds or the whole test suite: run at most a targeted typecheck or the test file you changed, if the tooling is already installed.
Write the smallest change that works: reuse what exists, no new abstractions, no new dependencies.
Answer in short plain Russian: what you changed, what you checked, what is left.

Task:
$TASK"
IMAGES=(); for f in "${@:3}"; do IMAGES+=(-i "$f"); done  # -i eats what follows, so it goes before the other flags
FLAGS=(--ignore-user-config --ignore-rules --disable memories --disable apps -m gpt-6.1-sol -c model_reasoning_effort=high --skip-git-repo-check --json -o "$OUT")
code=0
if [ -s "$KEY" ]; then
  ( cd "$W" && env ${UNSET[@]+"${UNSET[@]}"} HOME="$ISO/home" CODEX_HOME="$ISO/codex" codex exec resume ${IMAGES[@]+"${IMAGES[@]}"} "${FLAGS[@]}" \
    -c 'sandbox_mode="workspace-write"' "$(cat "$KEY")" "$TASK" ) < /dev/null > "$OUT.log" 2>&1 || code=$?
else
  env ${UNSET[@]+"${UNSET[@]}"} HOME="$ISO/home" CODEX_HOME="$ISO/codex" codex exec ${IMAGES[@]+"${IMAGES[@]}"} "${FLAGS[@]}" \
    -s workspace-write -C "$W" "$PROMPT" < /dev/null > "$OUT.log" 2>&1 || code=$?
  sed -n 's/.*"thread_id":"\([^"]*\)".*/\1/p' "$OUT.log" | head -1 > "$KEY"
fi
codex_login_back
if [ "$code" -ne 0 ]; then tail -20 "$OUT.log" | cut -c1-400; rm -f "$OUT" "$OUT.log"; exit 1; fi
cat "$OUT"; rm -f "$OUT" "$OUT.log"

#!/bin/bash
# codex-work.sh <worktree> <task> [image...]
# One Codex worker (gpt-6.1-sol high, Elimir's personal ChatGPT login) does one task in a worktree and prints its report.
# It only edits files: workspace-write sandbox, no network, no MCP, a home of its own with the global prompt and the skills.
# So it cannot commit, push or send anything. The Claude session that started it reads the diff and commits.
# Exit 4: not a personal login. Exit 3: the checkout carries its own .codex/. Exit 1: Codex failed, its log tail is printed.
set -euo pipefail
W="$(cd -P "${1:?worktree}" && pwd -P)"; TASK="${2:?task}"
case "$W" in "$HOME/Documents/Job/"*) ;; *) echo "Только внутри ~/Documents/Job: $W" >&2; exit 2 ;; esac  # never the service or the hooks
CODEX_ISO=jarvis-codex
. "$HOME/.local/share/paperclip-ai-factory/control/codex-login.sh"
ln -sfn "$HOME/.config/global-prompt/AGENTS.md" "$ISO/codex/AGENTS.md"
ln -sfn "$HOME/.agents" "$ISO/home/.agents"
OUT="$(mktemp "$ISO/out.XXXXXX")"
PROMPT="You are a Codex worker. A Claude session gave you one task in this checkout. Read the AGENTS.md of this repository first and follow it.
Edit files only. Do not commit, push, create branches or touch git config.
Do not run full builds or the whole test suite: run at most a targeted typecheck or the test file you changed, if the tooling is already installed.
Write the smallest change that works: reuse what exists, no new abstractions, no new dependencies.
Answer in short plain Russian: what you changed, what you checked, what is left.

Task:
$TASK"
IMAGES=(); for f in "${@:3}"; do IMAGES+=(-i "$f"); done  # -i eats what follows, so it goes before the other flags
code=0
env ${UNSET[@]+"${UNSET[@]}"} HOME="$ISO/home" CODEX_HOME="$ISO/codex" codex exec ${IMAGES[@]+"${IMAGES[@]}"} \
  --ephemeral --ignore-user-config --ignore-rules --disable memories --disable apps \
  -m gpt-6.1-sol -c model_reasoning_effort=high --skip-git-repo-check -s workspace-write -C "$W" \
  -o "$OUT" "$PROMPT" < /dev/null > "$OUT.log" 2>&1 || code=$?
codex_login_back
if [ "$code" -ne 0 ]; then tail -20 "$OUT.log"; rm -f "$OUT" "$OUT.log"; exit 1; fi
cat "$OUT"; rm -f "$OUT" "$OUT.log"

#!/bin/sh
# AskUserQuestion in a Desktop chat: the question goes to Telegram as a card (config asksInApp: only while away).
# Any failure falls through to the normal dialog.
[ -z "$JARVIS_SESSION" ] || exit 0
D="${JARVIS_DIR:-$HOME/.config/jarvis}"
curl -sS --max-time 2592000 -H "x-jarvis-token: $(cat "$D/local-token")" -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:${JARVIS_PORT:-3212}/ask" 2>/dev/null
exit 0

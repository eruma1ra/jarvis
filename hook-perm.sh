#!/bin/sh
# A permission window in a Desktop chat: while away is on, it goes to Telegram as a card. His press answers it.
# Any failure falls through to the normal dialog.
[ -z "$JARVIS_SESSION" ] || exit 0
D="${JARVIS_DIR:-$HOME/.config/jarvis}"
[ -f "$D/away" ] || exit 0
curl -sS --max-time 2592000 -H "x-jarvis-token: $(cat "$D/local-token")" -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:${JARVIS_PORT:-3212}/approve"
exit 0

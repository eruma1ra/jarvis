#!/bin/sh
# A turn of a Desktop chat ended (Stop) or he wrote into it (UserPromptSubmit): Jarvis reads the question at the end of the turn
# and puts it in Telegram as a card; his answer there comes back into the chat. Never blocks the chat.
[ -z "$JARVIS_SESSION" ] || exit 0
D="${JARVIS_DIR:-$HOME/.config/jarvis}"
curl -sS --max-time 3 -H "x-jarvis-token: $(cat "$D/local-token")" -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:${JARVIS_PORT:-3212}/chat" >/dev/null 2>&1
exit 0

# 🤖 Jarvis

**A personal control room in Telegram for a fleet of Claude agents running on a Mac.**

One Telegram group with topics. Every topic is a live Claude Agent SDK session. You write in a topic — an agent does the work and answers there. Anything that leaves the Mac in your name waits for your button.

**Author:** Elimir Tilindis · *including knowledge from Anton Evseev* — the idea grew out of his talk at the XENIA AI Meetup, 3 November 2026.

> Full operating manual (Russian): [README.ru.md](README.ru.md) · design: [docs/design.md](docs/design.md)

---

## How it works

```mermaid
flowchart LR
  TG["Telegram group<br/>«Jarvis Agents»<br/>one topic = one session"] <-->|long poll / cards| J["jarvis service<br/>Bun · LaunchAgent"]
  J --> S["Claude Agent SDK sessions<br/>Opus · Sonnet · Haiku"]
  S -->|every tool call| G["guard.ts + bin/gh<br/>PreToolUse"]
  G -->|ask| TG
  J --> P["model proxy :3213<br/>subscription → Neuronet fallback"]
  J --> C["PR conveyor<br/>Paperclip reviews.py"]
  J --> I["Inbox<br/>Slack · GitHub · Jira · mail"]
  J --> L["local API :3212<br/>/post from scripts"]
```

- **Service** — `src/main.ts`, a single Bun process kept alive by `launchd` (`local.jarvis.plist`). It long-polls the bot and drops every update that is not from the owner in the owner's group.
- **Sessions** — `src/sessions.ts`. A topic maps to a resumable SDK session; it auto-compacts at 200k tokens and restarts from the last report past 450k.
- **Cards** — `src/cards.ts`. `AskUserQuestion`, permission prompts and every outward action become inline-button cards. No timeouts.
- **Guard** — `src/guard.ts` reads the full command and the script it runs; `bin/gh` sits first in `PATH` and sees the real argv. Merges, queueing, un-drafting, sending in the owner's name, Neuronet writes and browser clicks on Slack/Google/Atlassian/GitHub/Zoom all go through a card.
- **Model proxy** — `src/neuronet.ts`. Claude runs on Jarvis's own subscription token first; on 401/403/429/5xx that login falls back to Neuronet Desktop for 10 minutes. With `neuronetOnly`, Jarvis's own runs skip the subscription and go to Neuronet at once; work tasks keep the subscription-first order. `curl 127.0.0.1:3213/stats` shows the routing.
- **PR conveyor** — `src/conveyor.ts`, `src/github.ts`. A 2-minute tick decides each PR, the Paperclip review loop fixes it, Jarvis lands it when review is clean and required checks are green: on 🚀, or by itself with `autoLand: true` in `me.json` (drafts, `needs-human` and ✖️ hold a PR).
- **Self-improvement** — `src/reflect.ts`. At 08:00 and 20:00 (owner's time zone) the code builds an *agent → tool → outcome* graph from new transcripts; Sonnet proposes brief fixes and the Jarvis chat applies them.

## Topics

| Topic | What it is | Bottom keys |
|---|---|---|
| 💬 General | Chat with Jarvis itself. It can change its own code, briefs, buttons and agents. | 📋 PR · 🎫 Jira · 🤖 Agents · 🎛 Panel |
| 🛠 Work | Coding tasks; each task gets its own topic and worktree. | 🧭 What next · 🥊 Stress-test plan |
| 📋 PR | Clean-review cards and the pinned PR list. | 📋 All PRs · 🔁 Review all |
| 🎫 Jira | Your tickets in the `jiraProjects` of `me.json` (a project outside the list is not seen); pinned panel with Service Desk / everything else. | 🛟 Service Desk · 🗂 Everything else |
| 📥 Inbox | What people want from you: Slack mentions (DMs are not collected), GitHub, Jira and Neuronet mail. | — |
| ❓ Questions | Where agents come for a decision. | — |
| 🚨 Alerts | Things to look at. | — |
| 🤖 Agents | Who does what, why, on which model; model picker. | — |
| ☁️ Neuronet | Read-only `neuronet_submit` jobs in the company cloud; survive Mac sleep. | — |

## Agents

Defined in [`src/agents.ts`](src/agents.ts), each with its own topic and brief in [`brief/`](brief). None starts by itself: ▶️ starts, ⏹ stops, 🚀 starts all.

| Agent | Brief | Job |
|---|---|---|
| 🏭 AI Factory | [factory.md](brief/factory.md) | Root-causes failed and cancelled factory orders, ships draft fix PRs to a clean review. |
| 🧰 Infra | [infra.md](brief/infra.md) | Fixes hooks, skills and settings where agents trip (`~/.claude/papercuts.md`). |
| 🎫 Jira | [jira.md](brief/jira.md) | Sweeps your tickets: what to close, what to finish. |
| 📥 Inbox | [inbox.md](brief/inbox.md) | Reads what people want and drafts replies; sending is a card. |
| 🏁 Finisher | [finish.md](brief/finish.md) | Nudges idle Claude Enterprise / Neuronet Desktop chats to finish their work. |
| 🎚 Models | [models.md](brief/models.md) | Audits which models Neuronet crons, chats and the picker run on, and what it costs. |

Shared rules for every session: [control.md](brief/control.md). Roles: [jarvis.md](brief/jarvis.md) (General), [coordinator.md](brief/coordinator.md) (Work), [worker.md](brief/worker.md) (task topics).

**Adding an agent:** one line in `AGENTS` (+ `TOPICS`), a brief in `brief/`, then `bun src/main.ts setup` with the service stopped.

## Commands

`/status` · `/prs` · `/jira` · `/agents` · `/off` · `/on` · `/away` · `/review [PR]` · `/goal <condition>` · `/loop 15m <text>` / `/loop stop`

`/off` stops every session, the review conveyor, Paperclip and background work; the service itself stays up. 🛫 Autopilot (or "I'm leaving") lets agents decide on their own — write and merge cards still wait.

## Setup

Requires macOS, [Bun](https://bun.sh), the Claude CLI, and a Telegram bot added to a forum group as admin.

```sh
bun install
mkdir -p ~/.config/jarvis && chmod 700 ~/.config/jarvis
echo -n '<bot token>' > ~/.config/jarvis/token
openssl rand -hex 24 > ~/.config/jarvis/local-token
bin/jarvis-login                         # Jarvis's own year-long Claude token
cp config.example.json ~/.config/jarvis/config.json
cp me.example.json ~/.config/jarvis/me.json   # then put your own values in
bun src/main.ts setup                    # once: finds group + owner, creates topics and menus (service stopped)
sed "s|/Users/you|$HOME|g" local.jarvis.plist > ~/Library/LaunchAgents/local.jarvis.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.jarvis.plist
```

Restart: `launchctl kickstart -k gui/$(id -u)/local.jarvis` · logs: `tail -f logs/jarvis.log`

Three flags in `config.json` decide how Claude is reached:

| Flag | Effect |
|---|---|
| `tokenOnly: true` | Sessions use only Jarvis's own token from `bin/jarvis-login`, never the Claude CLI login on the Mac. |
| `neuronet: true` | Every Claude run goes through the local proxy `127.0.0.1:3213`; when the subscription refuses, it falls back to Neuronet Desktop for 10 minutes. Turn it on only with Neuronet Desktop installed and signed in. |
| `neuronetOnly: true` | Needs `neuronet: true`. Jarvis's own runs (chat, agents, inbox, checks) go straight to Neuronet Desktop, never trying the subscription. Work tasks are the exception and keep the routing above. Set it to `false` (or drop it) to get the old order back. |

`setup` writes `ownerId`, `groupId` and `topics` itself — leave them out; a prefilled topic id is never created.

`~/.config/jarvis/` holds `token`, `local-token`, `claude-token`, `config.json` ([example](config.example.json)), `me.json` ([example](me.example.json)), `state.json`, `away`. None of it is in git, and no session may read it.

`me.json` holds who you are and which company systems you work with: Slack id, Jira and your Jira projects, Neuronet addresses, cron jobs, and per-repo merge rules. Your own agent briefs go to `~/.config/jarvis/brief/`: a file there wins over the one in `brief/`.

Post to a topic from any script:

```sh
curl -H "x-jarvis-token: $(cat ~/.config/jarvis/local-token)" \
     -d '{"topic":"alerts","text":"disk is 95% full"}' http://127.0.0.1:3212/post
```

## Layout

```
src/        service: app (handlers), main (entry, setup, ticks), sessions, guard, cards, tg,
            conveyor + github (PRs), inbox, jira, neuronet (proxy), reflect, cloud, desktop-chats
brief/      system prompts for every agent and role
bin/        gh wrapper, jarvis-login, wait-clean
test/       bun test — no real SDK calls, no real services
docs/       design and plans
*.sh        Claude hooks (ask/permission cards), Codex worker, Jira helpers
```

## Tests

```sh
bun test
```

## Related

- `eruma1ra/claude-hooks`, `eruma1ra/claude-skills` — the hooks and skills these sessions run with.
- Paperclip (`~/.local/share/paperclip-ai-factory`) — the review conveyor Jarvis drives.

## Author

**Elimir Tilindis** — design, code, agents.

Including knowledge from **Anton Evseev**: the topic-per-session control room, cards for every outward action and the agent fleet come from his XENIA AI Meetup talk (3 November 2026).

Private. Personal tooling, not a product.

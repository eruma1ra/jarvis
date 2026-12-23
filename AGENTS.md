# Jarvis — rules for agents and reviewers

The full description is in [README.md](README.md) (How it works, Topics, Agents, Commands, Layout, Tests). The rules that a change must keep:

- One owner: every update not from the owner's group is dropped (`allowed` in `src/app.ts`).
- Nothing goes out in the owner's name without his press: messages, comments to people, merges and ticket closes are cards (`src/cards.ts`). Merges: with `autoLand: true` in `me.json` (his standing order 2026-12-23) the tick lands his own PR once its Codex review is clean and its checks are green, and asks for a required approval with the `@FlemHW` comment (`pr-rules.py ask`, once per head); without the flag a merge is his press. A draft, a `needs-human` label, the repo's `mergeTag` and ✖️ hold a PR. Never `--admin`. His standing order (not a send): the local Codex review loop on his own PRs and pushes to his own branches; the crew pushes its own branches and fixes into his own open PRs (never queued, approved or auto-merge ones) and opens drafts; it posts no comments and lands nothing.
- `/off` stops everything Jarvis started and must keep going even if one part fails (`src/switch.ts`).
- Tests never touch real services or real files of the owner: the preload `test/me.ts` points `JARVIS_DIR` and `CREW_CONFIG_DIR` at temp dirs; tests fake Telegram, Paperclip and shell calls (`test/fake.ts`).
- Hour slots use the owner's zone: `JARVIS_TZ`, else `timeZone` in config, default `Australia/Sydney`.
- The crew (Бригада, eruma1ra/crew) runs in T3, not in Jarvis: `src/crew.ts` only starts it, writes its stop file and reads its lists.

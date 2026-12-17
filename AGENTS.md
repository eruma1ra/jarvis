# Jarvis — rules for agents and reviewers

The full description is in [README.md](README.md) (How it works, Topics, Agents, Commands, Layout, Tests). The rules that a change must keep:

- One owner: every update not from the owner's group is dropped (`allowed` in `src/app.ts`).
- Nothing goes out in the owner's name without his press: sends, merges, ticket closes and GitHub writes are cards (`src/cards.ts`). Merges are his press, never `--admin`.
- `/off` stops everything Jarvis started and must keep going even if one part fails (`src/switch.ts`).
- Tests never touch real services or real files of the owner: the preload `test/me.ts` points `JARVIS_DIR` and `CREW_CONFIG_DIR` at temp dirs; tests fake Telegram, Paperclip and shell calls (`test/fake.ts`).
- Hour slots use the owner's zone: `JARVIS_TZ`, else `timeZone` in config, default `Australia/Sydney`.
- The crew (Бригада, eruma1ra/crew) runs in T3, not in Jarvis: `src/crew.ts` only starts it, writes its stop file and reads its lists.

// Which Claude account a local Claude Desktop chat belongs to: the finisher splits Enterprise from his personal Claude by it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** sessionId (cliSessionId of a Claude Desktop chat) → account dir, from the app's own records. */
export function claudeAccounts(app = join(homedir(), "Library/Application Support/Claude/claude-code-sessions")) {
  const map = new Map<string, string>();
  if (!existsSync(app)) return map;
  for (const acc of readdirSync(app, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) // .DS_Store and the like are not accounts
    for (const f of new Bun.Glob("*/local_*.json").scanSync({ cwd: join(app, acc), absolute: true }))
      try { const id = JSON.parse(readFileSync(f, "utf8")).cliSessionId; if (id) map.set(id, acc); } catch {}
  return map;
}

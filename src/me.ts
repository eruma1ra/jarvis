// Who the owner is and which company systems he works with. Kept out of the repo, in <config dir>/me.json; me.example.json shows the shape.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** How a PR of this repo gets into its base. queue: a merge queue. hand: by hand on GitHub. self: an auto-merge in the repo lands it. */
/** paperclip: a title pattern of PRs that Paperclip's own coder opened in this repo. */
export type RepoRule = { land?: "queue" | "hand" | "self"; queueBases?: string[]; mergeTag?: string; githubByHand?: boolean; paperclip?: string };
export type Me = {
  /** workRepo: the folder in ~/Documents/Job where fixed topics start. */
  /** jiraProjects: where his tickets live. Neuronet refuses a search across all projects to a sandboxed user, so the list is required. */
  /** enterpriseAccounts: account dirs under Claude's claude-code-sessions that count as Claude Enterprise; every other local chat is plain Claude. */
  /** jiraAccountId, jiraName: him in Jira; the crew's Jira mention feed looks for comments that tag him (both needed, else no feed). */
  enterpriseAccounts?: string[]; workRepo?: string; slackId?: string; jiraUrl?: string; serviceDesk?: string; jiraProjects?: string[]; jiraAccountId?: string; jiraName?: string;
  /** crons: the jobs /off and /on switch, id → name. cronFilter: a name part that narrows the list call to them. */
  crons?: Record<string, string>; cronFilter?: string; alertCron?: string;
  neuronet?: { mcp?: string; proxy?: string; web?: string; apps?: string[] };
  /** autoLand: a PR with a clean review lands without his press (his order 2026-12-23). Missing = only his 🚀 lands. */
  autoLand?: boolean;
  repos?: Record<string, RepoRule>; checks?: { junk?: string; approval?: string };
};

export const DIR = process.env.JARVIS_DIR ?? join(homedir(), ".config/jarvis");
export const ME: Me = (() => { try { return JSON.parse(readFileSync(join(DIR, "me.json"), "utf8")); } catch { return {}; } })();

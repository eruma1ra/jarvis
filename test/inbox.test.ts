import { expect, test } from "bun:test";
import { inboxCard, inboxHome, parseGithub, parseMail, parseSlack } from "../src/inbox";
test("real shapes", () => {
  const slack = [{ type: "text", text: JSON.stringify({ results: "# Search Results for: \n\n## Messages (2 results)\n### Result 1 of 2\nChannel: DM (ID: D0)\nParticipants: K (ID: U1), E (ID: U0BJU7R3WAF)\nFrom: Kirill Zatsepin <k.z@x.com> (ID: U0969DWL602) \nTime: 2026\nMessage_ts: 1793956718.556179\nPermalink: [link](https:\\/\\/xsolla.enterprise.slack.com\\/archives\\/D0\\/p1793956718556179)\nText: \nсекрет\n\n---\n\n### Result 2 of 2\nChannel: DM (ID: D1)\nFrom: XP Bot (ID: U08)  [BOT]\nMessage_ts: 2.2\nPermalink: [link](https:\\/\\/x)\nText: \nбот\n" }) }];
  const items = parseSlack(slack, "U0BJU7R3WAF");
  expect(items.length).toBe(1);
  expect(items[0]).toMatchObject({ id: "slack-1793956718.556179", who: "Kirill Zatsepin", where: "DM", url: "https://xsolla.enterprise.slack.com/archives/D0/p1793956718556179" });
  expect(JSON.stringify(items)).not.toContain("секрет");
  const mine = "https://github.com/xsolla/ai-task-factory/pull/979";
  const note = (id: string, reason: string, n: number) => ({ id, reason, repository: { name: "ai-task-factory" }, subject: { title: "fix", url: `https://api.github.com/repos/xsolla/ai-task-factory/pulls/${n}` } });
  const gh = parseGithub(JSON.stringify([note("1", "mention", 979), note("2", "mention", 980), note("3", "review_requested", 979), note("4", "review_requested", 980), note("5", "ci_activity", 979)]), new Set([mine]));
  expect(gh).toEqual([{ id: "gh-1-mention", source: "github", who: "упомянули", where: "ai-task-factory", title: "fix", url: mine }]); // other people's PRs and review requests stay out
  expect(parseMail([{ text: '<harness_mail count="1"> <message correlation_id="a1" from_email="x@y" from_harness="claude-code" sent_at="z">текст</message></harness_mail>' }])).toEqual([{ id: "mail-a1", source: "mail", who: "x@y", where: "claude-code", url: "https://neuronet.xsolla.com" }]);
  const b = inboxHome(items, "12:00");
  expect(b.rows[0]![0]!.data).toBe("i:open:slack-1793956718.556179");
  expect(inboxCard(gh[0]!).rows[0]![0]!.label).toBe("▶️ Разобрать");
});

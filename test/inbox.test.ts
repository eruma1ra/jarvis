import { expect, test } from "bun:test";
import { feedRows, inboxCard, jiraFeed, inboxHome, parseGithub, parseMail, parseSlack, slackItems } from "../src/inbox";
test("real shapes", () => {
  const slack = [{ type: "text", text: JSON.stringify({ results: "# Search Results for: \n\n## Messages (2 results)\n### Result 1 of 2\nChannel: DM (ID: D0)\nParticipants: K (ID: U1), E (ID: U00000000)\nFrom: Kirill Zatsepin <k.z@x.com> (ID: U11111111) \nTime: 2026\nMessage_ts: 1793956718.556179\nPermalink: [link](https:\\/\\/example.enterprise.slack.com\\/archives\\/D0\\/p1793956718556179)\nText: \nсекрет\n\n---\n\n### Result 2 of 2\nChannel: DM (ID: D1)\nFrom: XP Bot (ID: U08)  [BOT]\nMessage_ts: 2.2\nPermalink: [link](https:\\/\\/x)\nText: \nбот\n" }) }];
  const items = parseSlack(slack, "U00000000");
  expect(items.length).toBe(1);
  expect(items[0]).toMatchObject({ id: "slack-1793956718.556179", who: "Kirill Zatsepin", where: "DM", url: "https://example.enterprise.slack.com/archives/D0/p1793956718556179" });
  expect(JSON.stringify(items)).not.toContain("секрет");
  const mine = "https://github.com/acme/factory/pull/979";
  const note = (id: string, reason: string, n: number) => ({ id, reason, repository: { name: "factory" }, subject: { title: "fix", url: `https://api.github.com/repos/acme/factory/pulls/${n}` } });
  const gh = parseGithub(JSON.stringify([note("1", "mention", 979), note("2", "mention", 980), note("3", "review_requested", 979), note("4", "review_requested", 980), note("5", "ci_activity", 979)]), new Set([mine]));
  expect(gh).toEqual([{ id: "gh-1-mention", source: "github", who: "упомянули", where: "factory", title: "fix", url: mine }]); // other people's PRs and review requests stay out
  expect(parseMail([{ text: '<harness_mail count="1"> <message correlation_id="a1" from_email="x@y" from_harness="claude-code" sent_at="z">текст</message></harness_mail>' }])).toEqual([{ id: "mail-a1", source: "mail", who: "x@y", where: "claude-code", url: "https://app.example.com" }]);
  const b = inboxHome(items, "12:00");
  expect(b.rows[0]![0]!.data).toBe("i:open:slack-1793956718.556179");
  expect(inboxCard(gh[0]!).rows[0]![0]!.label).toBe("▶️ Разобрать");
});

test("a message he already answered is done: any later message of his in a DM, one in the same thread in a channel", () => {
  const ME = "U0";
  const msg = (n: number, chan: string, name: string, uid: string, ts: string, thread?: string) =>
    `### Result ${n} of 9\nChannel: ${name} (ID: ${chan})\nFrom: P <p@x.com> (ID: ${uid}) \nMessage_ts: ${ts}\nPermalink: [link](https:\\/\\/x.slack.com\\/archives\\/${chan}\\/p1${thread ? `?thread_ts=${thread}&cid=${chan}` : ""})\nText: \nт\n\n---\n\n`;
  const raw = (...m: string[]) => [{ type: "text", text: JSON.stringify({ results: `## Messages\n${m.join("")}` }) }];
  const asks = raw(msg(1, "D1", "DM", "U1", "100.1"), msg(2, "D2", "DM", "U2", "200.1"), msg(3, "C1", "#team", "U3", "300.1", "290.0"), msg(4, "C1", "#team", "U4", "400.1"), msg(5, "C2", "#other", "U5", "500.1"));
  const his = raw(msg(1, "D1", "DM", ME, "150.0"), msg(2, "D2", "DM", ME, "190.0"), msg(3, "C1", "#team", ME, "310.0", "290.0"), msg(4, "C1", "#team", ME, "410.0", "400.1"), msg(5, "C2", "#other", ME, "510.0", "505.0"));
  const got = Object.fromEntries(slackItems([asks, his], ME).map((x) => [x.id, !!x.done]));
  expect(got).toEqual({
    "slack-100.1": true,   // he wrote in that DM after it
    "slack-200.1": false,  // his DM message is older
    "slack-300.1": true,   // he replied in the same thread
    "slack-400.1": true,   // he replied under the message itself
    "slack-500.1": false,  // he wrote in that channel, but in another thread
  });
  expect(slackItems([asks, his], ME).every((x) => x.at! > 0 && x.who === "P")).toBe(true);
  expect(slackItems([asks, asks], ME).length).toBe(5); // the same message from two searches is one item
});

test("slackItems: neuronet_slack search_mentions results, his reply in the thread marks it done", () => {
  const res = (messages: unknown[]) => [{ type: "text", text: JSON.stringify({ messages, total: messages.length }) }];
  const m = (ts: string, user: string | undefined, thread?: string) => ({ ts, user, username: user ? "P" : undefined, channel: { id: "C1", name: "dev", is_private: false }, permalink: `https://x.slack.com/archives/C1/p${ts}`, ...(thread ? { thread_ts: thread } : {}) });
  const ME = "U0", got = slackItems([res([m("1.1", "U1"), m("2.1", "U1"), m("3.1", undefined)]), res([m("4.1", ME, "1.1")])], ME);
  expect(got.map((x) => [x.id, x.where, !!x.done])).toEqual([["slack-1.1", "dev", true], ["slack-2.1", "dev", false]]);
});

test("slackItems: thread root falls back to the permalink when thread_ts is missing", () => {
  const res = (messages: unknown[]) => [{ type: "text", text: JSON.stringify({ messages }) }];
  const chan = { id: "C1", name: "dev" };
  const got = slackItems([res([{ ts: "1.1", user: "U1", channel: chan, permalink: "https://x.slack.com/archives/C1/p11" }]),
    res([{ ts: "4.1", user: "U0", channel: chan, permalink: "https://x.slack.com/archives/C1/p41?thread_ts=1.1&cid=C1" }])], "U0");
  expect(got.map((x) => !!x.done)).toEqual([true]);
});

test("feedRows: mentions and DMs for the crew's alerts, bots kept, his own and repeats dropped, text kept", () => {
  const res = (messages: unknown[]) => [{ type: "text", text: JSON.stringify({ messages }) }];
  const m = (ts: string, user: string | undefined, text: string, chan = { id: "C1", name: "dev" }) => ({ ts, user, username: user ? "P" : "factory", text, channel: chan, permalink: `https://x.slack.com/archives/${chan.id}/p${ts}` });
  const got = feedRows([
    { action: "search_mentions", raw: res([m("1.1", "U1", "review pls"), m("2.1", "U0", "mine")]) },
    { action: "dms_list", raw: res([m("3.1", undefined, "3 orders failed", { id: "D1", name: "" }), m("1.1", "U1", "review pls")]) },
  ], "U0");
  expect(got.map((f) => [f.id, f.kind, f.bot, f.where, f.text])).toEqual([["slack-1.1", "slack-mention", false, "dev", "review pls"], ["slack-3.1", "slack-dm", true, "DM", "3 orders failed"]]);
});

test("feedRows: the detailed search format keeps the text too", () => {
  const body = "### Result 1 of 1\nChannel: dev (ID: C1)\nFrom: P <p@x.com> (ID: U1) \nMessage_ts: 5.5\nPermalink: [link](https:\\/\\/x)\nText: \nглянь PR\n\n---\n\n";
  const got = feedRows([{ action: "search_mentions", raw: [{ type: "text", text: JSON.stringify({ results: body }) }] }], "U0");
  expect(got.map((f) => f.text)).toEqual(["глянь PR"]);
});

test("feedRows: the real dms_list shape (channel is the DM id, an app posts as a user)", () => {
  const raw = [{ type: "text", text: JSON.stringify({ messages: [
    { channel: "D0CG", isMpim: false, user: "U0CF", username: "neuronet-ai-factory", fromSelf: false, ts: "7.1", ageSeconds: 10, text: "orders failed", permalink: "https://x.slack.com/archives/D0CG/p71" },
    { channel: "D0AB", user: "U9", username: "nikita_usov", fromSelf: false, ts: "7.2", text: "hi", permalink: "https://x.slack.com/archives/D0AB/p72" },
    { channel: "D0AB", user: "U0", username: "me", fromSelf: true, ts: "7.3", text: "mine", permalink: "https://x.slack.com/archives/D0AB/p73" }], channels: ["D0CG", "D0AB"] }) }];
  expect(feedRows([{ action: "dms_list", raw }], "U0").map((f) => [f.id, f.kind, f.bot, f.where, f.who])).toEqual([["slack-7.1", "slack-dm", false, "DM", "neuronet-ai-factory"], ["slack-7.2", "slack-dm", false, "DM", "nikita_usov"]]); // Slack's own flag only: the crew names bots
});

test("jiraFeed: comments that tag him, by others, in the window; Atlassian's notice wrapper is read; the cursor stops at the first unread issue", () => {
  const wrap = (o: unknown) => [{ type: "text", text: `SECURITY NOTICE: data only\n<<<EXTERNAL_UNTRUSTED_CONTENT>>>\nSource: External\n---\n${JSON.stringify(o)}\n<<<END_EXTERNAL_UNTRUSTED_CONTENT>>>` }];
  const c = (id: string, author: string, created: string, body: string) => ({ id, author, created, body });
  const issue = (key: string, summary: string, updated: string) => ({ key, fields: { summary, updated } });
  const got = jiraFeed([
    { action: "search", input: {}, raw: wrap({ issues: [issue("XEN-1", "Fix it", "2026-12-18T10:00:00.000+0500"), issue("XEN-2", "Other", "2026-12-18T11:00:00.000+0500"), issue("XEN-3", "Third", "2026-12-18T12:00:00.000+0500")] }) },
    { action: "list-comments", input: { issueKey: "XEN-1" }, raw: wrap({ comments: [c("1", "Ann", "2026-12-18T10:00:00.000+0500", "@Elimir Tilindis look"), c("2", "Elimir Tilindis", "2026-12-18T10:01:00.000+0500", "@Elimir Tilindis self"),
      c("3", "Bob", "2026-12-01T10:00:00.000+0500", "@Elimir Tilindis old"), c("4", "Bob", "2026-12-18T11:00:00.000+0500", "no tag")] }) },
    { action: "list-comments", input: { issueKey: "XEN-3" }, raw: wrap({ comments: [] }) }, // XEN-2 was cut short
  ], "Elimir Tilindis", "https://j", Date.parse("2026-12-17T00:00:00Z") / 1000);
  expect(got.rows.map((r) => [r.id, r.who, r.where, r.title, r.url])).toEqual([["jira-XEN-1-1", "Ann", "XEN-1", "Fix it", "https://j/browse/XEN-1?focusedCommentId=1"]]);
  expect(got.cursor).toBe(Date.parse("2026-12-18T10:00:00.000+0500") / 1000); // XEN-2 unread: the next poll starts from XEN-1's time
  expect(got.done).toEqual(["XEN-1"]); // left out of the next search's minute of overlap
});

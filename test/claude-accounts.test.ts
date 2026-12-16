import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccounts } from "../src/claude-accounts";

test("claudeAccounts: cliSessionId → account dir", () => {
  const app = mkdtempSync(join(tmpdir(), "ca-"));
  mkdirSync(join(app, "acc1/org1"), { recursive: true });
  writeFileSync(join(app, "acc1/org1/local_1.json"), JSON.stringify({ cliSessionId: "s1" }));
  writeFileSync(join(app, ".DS_Store"), ""); // a plain file is not an account
  expect(claudeAccounts(app).get("s1")).toBe("acc1");
});

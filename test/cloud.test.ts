import { expect, test } from "bun:test";
import { cloudId, cloudResult } from "../src/cloud";

test("a job id, and the three ways a job can answer", () => {
  expect(cloudId('{"jobId":"j1","status":"submitted","message":"Use neuronet_get_result"}')).toBe("j1");
  expect(cloudId("refused")).toBeNull();
  expect(cloudResult('{"status":"pending","deadlineAt":"x"}')).toEqual({ running: true, text: "" });
  expect(cloudResult("OK\n\n---\nModel: anthropic/claude-haiku-5-5 · est $0.18")).toEqual({ running: false, text: "OK" });
  expect(cloudResult('{"status":"not_found_or_expired"}')).toEqual({ running: false, text: "" });
  expect(cloudResult('{"errorKind":"timeout"}')).toEqual({ running: false, text: "" });
});

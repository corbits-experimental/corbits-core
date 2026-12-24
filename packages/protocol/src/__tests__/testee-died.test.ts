import { expect, test } from "bun:test";
import { stdioTestee as rowsTestee } from "../../scripts/stdio-testee.ts";
import { runRows } from "../conformance/rows.ts";
import { runReplayRows } from "../conformance/replay-rows.ts";
import { runScenarioRows } from "../conformance/scenario-rows.ts";
import { runConversations } from "../conformance/stepped/corpus.ts";
import { stdioTestee } from "../conformance/stepped/stdio.ts";
import type { ReportLine } from "../conformance/report.ts";

// A testee that dies leaves its rows with no answer: each fails and says so,
// where the runner would wait for ever.

const FILE = new Set(["reads/text-of.jsonl"]);
const DIED = "the testee's process ended (3) before it answered";

const saidDied = (lines: readonly ReportLine[]): void => {
  expect(lines.length).toBeGreaterThan(0);
  expect(new Set(lines.map(({ result }) => result))).toEqual(new Set(["fail"]));
  for (const { reason } of lines) expect(reason).toBe(DIED);
};

test("a testee that dies fails the row it was asked, and every row after it", async () => {
  // It reads one request before it goes, so the row is under way.
  const { testee, close } = rowsTestee("read line; exit 3");
  saidDied(await runRows(testee, FILE));
  saidDied(await runReplayRows(testee));
  saidDied(await runScenarioRows(testee));
  close();
});

test("a testee that never starts fails its rows", async () => {
  const { testee, close } = rowsTestee("exit 3");
  saidDied(await runRows(testee, FILE));
  close();
});

test("a testee that writes what is no JSON fails its rows", async () => {
  const { testee, close } = rowsTestee("read line; echo hello; sleep 60");
  const lines = await runRows(testee, FILE);
  expect(new Set(lines.map(({ result }) => result))).toEqual(new Set(["fail"]));
  expect(lines[0]?.reason).toContain("JSON");
  close();
});

const BLOBS = new Set(["conversations/blobs-shared.jsonl"]);
const HELLO = `read line; echo '{"id":1,"ok":{"implementation":"x","ports":["blobs"],"offers":["another"]}}'`;

test("a conversation testee that dies fails its rows", async () => {
  const before = stdioTestee("read line; exit 3");
  saidDied(await runConversations(before, BLOBS));
  before.end();
  const after = stdioTestee(`${HELLO}; read line; exit 3`);
  const lines = await runConversations(after, BLOBS);
  saidDied(lines.filter(({ result }) => result !== "skipped"));
  after.end();
});

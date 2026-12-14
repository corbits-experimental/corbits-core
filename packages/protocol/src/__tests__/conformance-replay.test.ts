import { expect, test } from "bun:test";
import { readManifest } from "../conformance/manifest.ts";
import { runReplayRows } from "../conformance/replay-rows.ts";
import { referenceTestee } from "../conformance/rows.ts";

// The reference replaying every golden log as its row (replay-rows.ts),
// as any other implementation's testee would.

const lines = await runReplayRows(referenceTestee);

test("every golden log has its states, one replay row each", () => {
  const states = readManifest().files.filter((f) => f.family === "states");
  expect(lines.map((line) => line.row)).toEqual(
    states.map((f) => f.path.replace(/\.jsonl$/u, "")),
  );
});

for (const line of lines) {
  test(`${line.row}: each event a legal transition from the log before it, and the state after it the one recorded, its head the event's seq [fixture.logs][view.data.states][view.head][view.data.json]`, () => {
    expect(line.reason ?? line.result).toBe("pass");
  });
}

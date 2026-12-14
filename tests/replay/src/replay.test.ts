import { expect, test } from "bun:test";
import {
  goldenExpected,
  goldenLogs,
} from "@corbits-experimental/core-protocol/conformance";

// Each golden log is replayed as a row of the corpus (`run.replay`,
// replay-rows.ts in @corbits-experimental/core-protocol), run under `bun run
// conformance:rows` in any language; what is left here is the reference's
// own export.

test("every golden log has its expected state", () => {
  expect(Object.keys(goldenLogs).length).toBeGreaterThanOrEqual(5);
  expect(Object.keys(goldenExpected).toSorted()).toEqual(
    Object.keys(goldenLogs).toSorted(),
  );
});

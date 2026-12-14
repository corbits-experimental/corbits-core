// `@corbits-experimental/core-protocol/conformance/bun`: the cases bound to bun:test, apart
// from the cases themselves so a runner-agnostic import never loads bun:test.
// An adapter passes when the suite for its port passes, and an executor when
// `executorCases` pass over its factory.

import { describe, test } from "bun:test";
import { runCases, type Case, type Factory } from "./cases/index.ts";

// One describe titled `name`, one test per case, each `runCases` of that
// case alone, given the suite's fixture (none for a store suite).
function conformance<P, F>(
  name: string,
  factory: Factory<P>,
  cases: readonly Case<P, F>[],
  fixture?: F,
): void {
  describe(name, () => {
    for (const testCase of cases) {
      test(testCase.name, async () => {
        const [report] = await runCases([testCase], factory, fixture);
        if (report?.ok === false) throw report.error;
      });
    }
  });
}

export { conformance };

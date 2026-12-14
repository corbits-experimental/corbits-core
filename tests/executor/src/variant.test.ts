import { expect, test } from "bun:test";
import {
  executorScenarios,
  runScenario,
} from "@corbits-experimental/core-protocol/conformance";
import { memory } from "./harness.ts";
import { legalVariant, reversed } from "./variant.ts";

// The scenarios pin what an executor must do, never the reference's own
// choreography: a legal variant of it (variant.ts) passes every one.

for (const scenario of executorScenarios) {
  test(`a legal variant of the reference executor passes scenario ${scenario.id} [scenario.calls.set][exec.run]`, async () => {
    await runScenario(scenario, legalVariant, memory);
  });
}

test("the legal variant varies: it started some turn's calls in reverse [scenario.calls.set]", () => {
  expect(reversed.batches).toBeGreaterThan(0);
});

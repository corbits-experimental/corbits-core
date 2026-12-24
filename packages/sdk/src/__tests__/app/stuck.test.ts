// What a gate that a run is parked at says of the run, read off its marker.

import { expect, test } from "bun:test";
import type { RunReport } from "@corbits-experimental/core-protocol";
import { stuckReason } from "../../internal/app/changed.ts";
import { standingOf } from "../../internal/app/run/standing.ts";

const gate = (gateId: string, directorHash: string, request?: object) => ({
  gateId,
  type: "approval" as const,
  runId: "x",
  directorRef: "d",
  parked: { directorHash, wentOnHash: "h1" },
  ...(request ? { request } : {}),
});
const standing = (parkedUnder: string, runId = "x") => {
  const gates = [{ ...gate("saga-1", parkedUnder), runId }];
  const state = { status: { directorHash: "h3" } };
  const report = { runId: "x", status: "running", waitingOn: "answer" };
  const r = { ...report, gates, state } as unknown as RunReport<unknown>;
  return standingOf(r, [], { d: undefined, isOurs: true });
};

test("a run is broken by the gate it is parked at now, and not by one opened under another version [director-version.parked]", () => {
  expect(standing("h3").error?.code).toBe("does-not-replay");
  expect(standing("h2").status).toBe("waiting");
  // A child's gate is held against the child's own version, which the report of its parent does not have.
  expect(standing("h2", "child").error?.code).toBe("does-not-replay");
});

test("a workflow of steps says which steps do not fit, and says what to do where that was erased", () => {
  const problem = { stepsNoLongerThere: ["a", "b"], stepsOfAnotherKind: ["c"] };
  const whole = stuckReason("w", gate("workflow-changed-1", "h2", { problem }));
  expect(whole).toContain(
    "or is in. It no longer has: a, b. It has as another kind of step: c. Approved",
  );
  const erased = stuckReason("w", gate("workflow-changed-1", "h2"));
  expect(erased).toContain("or is in. Approved");
  expect(stuckReason("f", gate("durable-changed-1", "h2"))).toContain(
    "Approved without that, this is only asked again",
  );
});

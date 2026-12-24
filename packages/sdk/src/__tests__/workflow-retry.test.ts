import { expect, test } from "bun:test";
import {
  Failure,
  fnv1a64,
  timerInput,
} from "@corbits-experimental/core-protocol";
import { defineWorkflow, from, run, send, tool } from "../internal/lower.ts";
import { editor } from "./workflow-fixtures.ts";
import { running, type Running } from "./workflow-running.ts";

// How a failed attempt is tried again or fails for good, and what a
// deadline releases, where a shape or a gate is
// TypeScript's; the rest is in the corpus (conformance/workflow/run/retry.jsonl).

const twice = { attempts: 2, backoffMs: 10 };
const tell = send("ops", { input: from("steps.t.error") });

const phaseOf = (r: Running, stepId: string): string | undefined =>
  r.state().steps[stepId]?.phase;

const failedOf = (r: Running, stepId: string): unknown[] =>
  r.events
    .filter((e) => e.kind === "step.failed" && e.data.stepId === stepId)
    .map((e) => e.data);

function childEnded(childRunId: string, end: object) {
  const inputId = `_child-${fnv1a64(childRunId)}`;
  return { kind: "input.childEnded", data: { inputId, childRunId, end } };
}

test("a reply that does not fit a run's returns fails the step with code invalid-output through retry and onFailure like any failure: it is tried again while attempts are left, then routed [sdk.workflow.step.returns.unfit]", () => {
  const ask = run(editor, {
    returns: Failure,
    retry: twice,
    onFailure: "tell",
  });
  const steps = { t: ask, tell };
  const r = running(defineWorkflow({ id: "w", steps }), "hi");
  const end = { status: "completed", output: { ref: "text:fine" } };
  r.input(childEnded("run-1-t-1", end));
  expect(phaseOf(r, "t")).toBe("scheduled");
  r.input(timerInput("retry-t-2"));
  r.input(childEnded("run-1-t-2", end));
  expect(failedOf(r, "t")).toMatchObject([
    { attempt: 1, error: { code: "invalid-output" }, retriesExhausted: false },
    { attempt: 2, error: { code: "invalid-output" }, routedTo: "tell" },
  ]);
  expect(phaseOf(r, "tell")).toBe("running");
});

test("a deadline that fires first releases the open gate its attempt waits on with gate.cleared, and an answer to that gate is then refused [sdk.workflow.running.timeout.releases]", () => {
  const ask = tool("t", { timeoutMs: 1000, onFailure: "tell" });
  const r = running(defineWorkflow({ id: "w", steps: { t: ask, tell } }), {});
  const pending = { callId: "t-1", content: "", pending: { request: "?" } };
  r.outcome("tool-t-1", { ok: true, output: { result: pending } });
  const gateId = "answer-t-1";
  expect(r.state().gates.map((gate) => gate.gateId)).toEqual([gateId]);
  const head = r.events.length;
  r.input(timerInput("timeout-t-1"));
  expect(r.since(head)[1]).toBe(`gate.cleared {"gateId":"${gateId}"}`);
  expect(failedOf(r, "t")).toMatchObject([{ error: { code: "timeout" } }]);
  const answer = { inputId: "a1", gateId, answer: { content: "yes" } };
  expect(() => {
    r.input({ kind: "input.answer", data: answer });
  }).toThrow("input.answer: gate answer-t-1 is not open");
});

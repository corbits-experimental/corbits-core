// The words of the reference's input refusals. Rows (conformance/inputs/)
// match a refusal by its code alone; what the reference says beside it, in
// words a person can act on, is its own and is pinned here.

import { expect, test } from "bun:test";
import {
  acceptInput,
  answerInput,
  cancelInput,
  runState,
  type RunState,
} from "../index.ts";
import { log } from "./transitions.ts";

const trigger = { type: "manual", payload: null };
const started: [string, unknown] = [
  "run.started",
  { directorRef: "p", trigger },
];
const opened = (gateId: string, type: string): [string, unknown] => [
  "gate.opened",
  { gateId, type },
];
const state = (runId: string, ...more: [string, unknown][]): RunState =>
  runState.fold(log(runId, started, ...more));

const message = (refused: ReturnType<typeof acceptInput>): string =>
  refused.ok ? "" : refused.error.message;

test("answerInput's refusals name the gate, the run, and what the gate wants [gate.check.refused][input.accept.refused#answer]", () => {
  const gates = state(
    "run-views",
    opened("ok", "approval"),
    opened("ask", "answer"),
  );
  const answer = (gateId: string, given: unknown) =>
    message(answerInput(gates, { gateId, answer: given, inputId: "i" }));
  expect(answer("gone", { decision: "approved" })).toBe(
    "no open gate gone on run run-views",
  );
  expect(answer("ok", { content: "yes" })).toContain("approval gate");
  expect(answer("ask", { decision: "approved" })).toContain("content");
  const image = { content: [{ type: "image", source: { kind: "blob" } }] };
  expect(answer("ask", image)).toContain("content[0].source");
});

test("acceptInput says `input: ` and the issues of a value that is no input, and `run <id> has ended` of an ended run, the same words answerInput gives [input.accept.refused][gate.check.refused#ended]", () => {
  const live = state("run-views");
  expect(
    message(acceptInput(live, { kind: "input.cancel", data: {} })),
  ).toMatch(/^input: .*reason/u);
  const input = {
    kind: "input.message",
    data: { inputId: "m1", message: { content: "hi" } },
  };
  const ended = state("run-1", opened("g", "approval"), ["run.completed", {}]);
  expect(message(acceptInput(ended, input))).toBe("run run-1 has ended");
  const answer = {
    gateId: "g",
    answer: { decision: "approved" },
    inputId: "a1",
  };
  expect(answerInput(ended, answer)).toEqual(
    acceptInput(ended, { kind: "input.answer", data: answer }),
  );
});

test("cancelInput says `reason must be non-empty`, and otherwise refuses in acceptInput's words for the input.cancel it builds [input.cancel-input.refused]", () => {
  const live = state("run-1");
  expect(message(cancelInput(live, { reason: "", inputId: "c" }))).toBe(
    "reason must be non-empty",
  );
  const data = { inputId: "_c", reason: "stop", origin: "operator" };
  for (const run of [state("run-1", ["run.completed", {}]), live]) {
    expect(cancelInput(run, { reason: "stop", inputId: "_c" })).toEqual(
      acceptInput(run, { kind: "input.cancel", data }),
    );
  }
});

test("an input only a node pushes is refused saying it is the node's to push, naming what it is [input.accept.refused#node-only]", () => {
  const live = state("run-1");
  const words = (kind: string, data: object) =>
    message(acceptInput(live, { kind, data }));
  expect(words("input.timer", { inputId: "t", timerId: "t" })).toBe(
    "an input.timer is the node's to push",
  );
  const end = { inputId: "x", childRunId: "kid", end: { status: "completed" } };
  expect(words("input.childEnded", end)).toBe(
    "a child's end is the node's to push",
  );
  expect(
    words("input.cancel", { inputId: "c", reason: "stop", origin: "parent" }),
  ).toBe("a parent's cancel is the node's to push");
  const squatted = { inputId: "_m", message: { to: ["p"], content: "hi" } };
  expect(words("input.message", squatted)).toBe(
    "input id _m is the node's to push",
  );
});

test("a module input of a module the run does not declare is refused saying the run declares no such module [input.accept.unknown-module]", () => {
  const resolved: [string, unknown] = [
    "director.resolved",
    {
      directorRef: "p",
      directorHash: "h",
      modules: [{ name: "payments", version: 1 }],
    },
  ];
  const input = {
    kind: "input.offering:request",
    data: { inputId: "offering:o1", data: {} },
  };
  expect(message(acceptInput(state("run-1", resolved), input))).toContain(
    "declares no module offering",
  );
});

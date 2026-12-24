import { expect, test } from "bun:test";
import { Failure, moduleFold } from "@corbits-experimental/core-protocol";
import {
  defineAgent,
  defineWorkflow,
  equals,
  firstOf,
  from,
  list,
  literal,
  loop,
  merge,
  object,
  run,
  tool,
} from "../internal/lower.ts";
import { causeOf, filled } from "../internal/conformance/workflow-log.ts";
import { editor, h } from "./workflow-fixtures.ts";

// A workflow's hash, its directors and its tools: facts of this SDK. What
// defineWorkflow refuses, and what a workflow decides, is in the corpus
// (conformance/workflow/), by code and by command.

const reading = (after?: string[]): string =>
  defineWorkflow({
    id: "w",
    steps: {
      a: h(),
      b: h(),
      c: h({
        ...(after ? { after } : {}),
        input: object({ x: firstOf(from("steps.a.output")) }),
        when: equals(from("steps.b.output"), literal(true)),
      }),
    },
  }).hash;

test("a step already comes after every step it reads, so after is written only to order it behind a step it does not read: writing one it reads there as well does not change the hash [sdk.workflow.step.after][sdk.workflow.define.hash.after-read]", () => {
  expect(reading(["a", "b"])).toBe(reading());
  expect(reading(["b", "a"])).toBe(reading());
  expect(reading(["a"])).toBe(reading());
});

// `c` needs `a`'s output and comes after `b`, which comes after `a`.
const needing = (after: string[]): string =>
  defineWorkflow({
    id: "w",
    steps: {
      a: h(),
      b: h({ after: ["a"], when: literal(true) }),
      c: h({ after, input: list([from("steps.a.output")]) }),
    },
  }).hash;

test("a step that needs an earlier step's value comes after the later one alone", () => {
  expect(needing(["a", "b"])).toBe(needing(["b"]));
  expect(needing(["b"])).not.toBe(needing(["a"]));
});

const twoSteps = (input: Parameters<typeof h>[0]): string =>
  defineWorkflow({ id: "w", steps: { a: h(), b: h(input) } }).hash;

test("a selector says what a step reads and is data: each helper answers the plain object it stands for, so a workflow written with the helpers hashes as one written with the data, the same workflow with the same hash, `{ from }`, `{ literal }`, `{ object }`, `{ list }`, `{ firstOf }`, `{ equals }` and `{ merge }` [sdk.stored.selector][sdk.workflow.selectors.data][sdk.workflow.selectors.same-hash]", () => {
  const helpers = twoSteps({
    input: merge(
      object({ a: firstOf(from("steps.a.output"), literal(null)) }),
      literal({}),
    ),
    when: equals(list([from("input.x")]), literal([1])),
  });
  const data = twoSteps({
    input: {
      merge: [
        {
          object: {
            a: { firstOf: [{ from: "steps.a.output" }, { literal: null }] },
          },
        },
        { literal: {} },
      ],
    },
    when: { equals: [{ list: [{ from: "input.x" }] }, { literal: [1] }] },
  });
  expect(helpers).toBe(data);
});

const looping = (fn: () => boolean) =>
  defineWorkflow({
    id: "w",
    steps: { a: loop(editor, { while: fn, maxIterations: 1 }) },
  });

test("a function that is an arrow is hashed by its source text: a loop's `while` that reads the same hashes the same, and one that differs differently [sdk.function.arrow][sdk.workflow.define.hash]", () => {
  expect(looping(() => true).hash).toBe(looping(() => true).hash);
  expect(looping(() => true).hash).not.toBe(looping(() => false).hash);
});

test("a workflow's directors lists each held director its steps and loops start, once [director.holds][sdk.workflow.define.directors]", () => {
  const other = defineAgent({ id: "other", systemPrompt: "Other." });
  const flow = defineWorkflow({
    id: "w",
    steps: {
      a: run(editor),
      b: loop(editor, { while: () => false, maxIterations: 1 }),
      c: run(other, { after: ["a"] }),
    },
  });
  expect(flow.directors).toEqual([editor, other]);
});

test("a workflow's hash, as an agent's, covers a tool's definition alone: a tool given whole with its handler hashes as its definition does [director.tools.definition-alone][sdk.workflow.define.hash.tools]", () => {
  const definition = { name: "h", description: "H.", inputSchema: {} };
  const held = { ...definition, handler: (): string => "done" };
  const flow = (tools: (typeof definition)[]) =>
    defineWorkflow({ id: "w", steps: { a: h() }, tools });
  expect(flow([held]).hash).toBe(flow([definition]).hash);
  const agent = (tools: (typeof definition)[]) =>
    defineAgent({ id: "a", systemPrompt: "A.", tools });
  expect(agent([held]).hash).toBe(agent([definition]).hash);
});

test("the director a workflow defines offers its tools as given, handlers and all, as an agent's does [sdk.workflow.define.tools.offered]", () => {
  const definition = { name: "h", description: "H.", inputSchema: {} };
  const held = { ...definition, handler: (): string => "done" };
  const flow = defineWorkflow({ id: "w", steps: { a: h() }, tools: [held] });
  expect(flow.tools).toEqual([held]);
  const agent = defineAgent({ id: "a", systemPrompt: "A.", tools: [held] });
  expect(agent.tools).toEqual([held]);
});

// What a workflow writes of `step`, begun under another version, once its
// tool has answered `plain`.
const settled = (step: ReturnType<typeof tool>): unknown[] => {
  const flow = defineWorkflow({ id: "w", steps: { ask: step } });
  const trigger = { type: "manual", payload: {} };
  const call = { id: "ask-1", name: "h", arguments: {} };
  const result = { callId: "ask-1", content: "plain" };
  const log = filled("2026-11-24T10:00:00.000Z", [
    { kind: "run.started", data: { directorRef: "w", trigger } },
    {
      kind: "director.resolved",
      data: { directorRef: "w", directorHash: "h1" },
    },
    {
      kind: "step.started",
      data: { stepId: "ask", attempt: 1, input: { ref: "json:{}" } },
    },
    {
      kind: "intent.tools.run",
      data: { intentId: "tool-ask-1", input: { call, grants: [] } },
    },
    {
      kind: "outcome.tools.run",
      data: {
        intentId: "tool-ask-1",
        result: { ok: true, output: { result } },
      },
      causationId: "e4",
    },
    {
      kind: "director.resolved",
      data: { directorRef: "w", directorHash: "h2" },
      causationId: "e5",
    },
  ]);
  const state = moduleFold([]).fold(log);
  const cause = causeOf(log, { type: "outcome", seq: 5 });
  return [...flow.decide(state, cause)];
};

// A row cannot say this: `returns` is a shape, which a document does not hold.
test("a step under way when its workflow changed is held to the `returns` it has now [sdk.workflow.changed.stands#under-way]", () => {
  expect(settled(tool("h"))[0]).toMatchObject({
    event: { kind: "step.completed" },
  });
  expect(settled(tool("h", { returns: Failure }))[0]).toMatchObject({
    event: { kind: "step.failed", data: { error: { code: "invalid-output" } } },
  });
});

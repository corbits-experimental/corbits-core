import { expect, test } from "bun:test";
import {
  Failure,
  GrantRef,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import {
  compute,
  defineAgent,
  defineWorkflow,
  equals,
  firstOf,
  from,
  list,
  literal,
  loadWorkflow,
  run,
  tool,
  type Selector,
  type WorkflowStep,
} from "../internal/lower.ts";
import { Log, STARTED } from "./log.ts";
import { editor, h, lines } from "./workflow-fixtures.ts";

// What a workflow's hash covers, and the
// wording of two refusals. What a step reads and what a tool step issues is
// in the corpus (conformance/workflow/decide/reads.jsonl).

const hashOf = (
  steps: Record<string, WorkflowStep>,
  tools?: ToolDefinition[],
): string =>
  defineWorkflow({ id: "w", steps, ...(tools ? { tools } : {}) }).hash;

test("a workflow's hash covers its steps, the steps each comes after, its tools, each child director's ref and hash, the source text of each function it holds and the expression of its shapes: changing any one of them changes the hash [sdk.workflow.define.hash]", () => {
  const base = { a: h(), b: h({ input: literal(1) }) };
  const definition = { name: "h", description: "H.", inputSchema: {} };
  expect(hashOf({ ...base })).toBe(hashOf(base));
  expect(hashOf({ ...base, b: tool("g", { input: literal(1) }) })).not.toBe(
    hashOf(base),
  );
  expect(hashOf({ ...base, b: { ...base.b, after: ["a"] } })).not.toBe(
    hashOf(base),
  );
  expect(hashOf(base, [definition])).not.toBe(
    hashOf(base, [{ ...definition, description: "Other." }]),
  );
  const reworded = defineAgent({ id: "editor", systemPrompt: "Lengthen." });
  const held = hashOf({ a: run(editor) });
  expect(hashOf({ a: run(reworded) })).not.toBe(held);
  expect(hashOf({ a: run({ ref: "writer", hash: editor.hash }) })).not.toBe(
    held,
  );
  expect(hashOf({ a: compute(() => 1) })).not.toBe(
    hashOf({ a: compute(() => 2) }),
  );
  const fitting = (returns: typeof Failure | typeof GrantRef): string =>
    hashOf({ a: run(editor, { returns }) });
  expect(fitting(Failure)).toBe(fitting(Failure));
  expect(fitting(GrantRef)).not.toBe(fitting(Failure));
});

test("two definitions with one hash write one log: a stored document whose keys come in another order loads to the same hash and decides the same commands [sdk.workflow.running.order.hash]", () => {
  const b = { tool: "h", after: ["a"], input: { literal: 1 } };
  const written = {
    id: "w",
    steps: { a: { tool: "h" }, "10": { tool: "h" }, b },
  };
  const reordered = {
    steps: {
      b: { input: { literal: 1 }, after: ["a"], tool: "h" },
      "10": { tool: "h" },
      a: { tool: "h" },
    },
    id: "w",
  };
  const [one, other] = [loadWorkflow(written), loadWorkflow(reordered)];
  expect(other.hash).toBe(one.hash);
  const state = new Log().started({}, "w").state();
  expect(other.decide(state, STARTED)).toEqual(one.decide(state, STARTED));
  expect(lines(one.decide(state, STARTED)).slice(0, 3)).toEqual([
    "step.started 10",
    "issue",
    "step.started a",
  ]);
});

// The refunds workflow (when and firstOf): a route, its two
// arms, and the reply where they meet.
const routed = (arm: string) =>
  equals(from("steps.route.output"), literal(arm));
const refunds = (reply: Selector, output?: Selector) => () =>
  defineWorkflow({
    id: "refunds",
    steps: {
      route: compute((n: number) => (n <= 50 ? "pay" : "review")),
      pay: compute(() => "paid", { when: routed("pay") }),
      review: compute(() => "reviewed", { when: routed("review") }),
      reply: compute((said: unknown) => said, { input: reply }),
    },
    ...(output ? { output } : {}),
  });
const pay = from("steps.pay.output");
const review = from("steps.review.output");

test("the refunds workflow with reply reading list([pay's output, review's output]) is refused, saying when each arm runs [sdk.workflow.when.never-runs.message]", () => {
  expect(refunds(list([pay, review]))).toThrow(
    'workflow refunds: step reply: can never run: pay runs only when steps.route.output is "pay", and review runs only when steps.route.output is "review"; read steps that exclude each other through firstOf',
  );
});

test("the refunds workflow with output reading pay's output outside firstOf is refused, saying when it has no value [sdk.workflow.when.output.refused-message]", () => {
  expect(refunds(firstOf(pay, review), pay)).toThrow(
    "workflow refunds: its output: when reply completed, steps.pay.output has no value; read it inside firstOf, with what to read instead",
  );
});

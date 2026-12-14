// A workflow can also be stored as a JSON document, written by a tool or
// kept in a database. In the document a step's kind is its key (`run`,
// `tool`, `compute`, ...), and that key's value names what the step calls.
// `loadWorkflow` looks each name up in a registry: the agents and workflows
// it may run (`directors`), its tools, and its functions, here from a
// WebAssembly library whose Rust is in examples/rust/support/src/lib.rs.
// The document loads to the same workflow, with the same hash, as the one
// written in code. A document that names something the registry does not
// hold is refused before anything runs.

import { readFileSync } from "node:fs";
import { defineTool, runLocal } from "@corbits-experimental/core-local";
import {
  compute,
  defineAgent,
  defineWorkflow,
  equals,
  firstOf,
  from,
  literal,
  loadWorkflow,
  run,
  tool,
  wasm,
} from "@corbits-experimental/core";
import { type } from "arktype";

const storedDocument = `{
  "id": "support",
  "steps": {
    "ticket": { "compute": "ticket" },
    "triage": { "run": "triage", "after": ["ticket"] },
    "refund": {
      "tool": "refund",
      "input": { "from": "input" },
      "when": { "equals": [{ "from": "steps.triage.output" }, { "literal": "refund" }] }
    },
    "answer": {
      "run": "answerer",
      "input": { "from": "steps.ticket.output" },
      "when": { "equals": [{ "from": "steps.triage.output" }, { "literal": "answer" }] }
    }
  },
  "tools": ["refund"],
  "output": { "firstOf": [{ "from": "steps.refund.output" }, { "from": "steps.answer.output" }] }
}`;

const triage = defineAgent({
  id: "triage",
  systemPrompt: "Reply refund or answer: what does the ticket need?",
});
const answerer = defineAgent({
  id: "answerer",
  systemPrompt: "Answer the customer's ticket in one line.",
});
const refund = defineTool({
  name: "refund",
  input: type({ order: "string", text: "string" }),
  handler: ({ order }) => `Refunded order ${order}.`,
});
const functions = await wasm(
  readFileSync(new URL("../rust/support/support.wasm", import.meta.url)),
);
const registry = { directors: [triage, answerer], tools: [refund], functions };

const loaded = loadWorkflow(JSON.parse(storedDocument), registry);

const triageSaid = (reply: string) =>
  equals(from("steps.triage.output"), literal(reply));
const inCode = defineWorkflow({
  id: "support",
  steps: {
    ticket: compute(functions.fn("ticket")),
    triage: run(triage, { after: ["ticket"] }),
    refund: tool("refund", {
      input: from("input"),
      when: triageSaid("refund"),
    }),
    answer: run(answerer, {
      input: from("steps.ticket.output"),
      when: triageSaid("answer"),
    }),
  },
  // Every tool step must name one of the workflow's `tools`.
  tools: [refund],
  output: firstOf(from("steps.refund.output"), from("steps.answer.output")),
});
console.log(loaded.hash === inCode.hash); // true

const question = await runLocal(loaded, {
  input: { order: "A-2", text: "Does it work on a cloudy day?" },
  script: ["answer", "Yes, more slowly."],
  tools: [refund],
});
console.log(question.output); // "Yes, more slowly."
console.log(question.state.steps["refund"]?.phase); // "skipped"

const refusalOf = (document: unknown): string => {
  try {
    loadWorkflow(document, registry);
    return "loaded";
  } catch (error) {
    return (error as Error).message;
  }
};
const parsed = JSON.parse(storedDocument) as { steps: Record<string, object> };
const withStep = (step: object) => ({
  ...parsed,
  steps: { ...parsed.steps, ...step },
});
console.log(refusalOf(withStep({ triage: { run: "sorter" } }))); // "workflow support: step triage: names the director sorter, which the registry does not hold; it holds triage, answerer"
console.log(refusalOf(withStep({ triage: { after: ["ticket"] } }))); // "workflow support: step triage: has none of run, tool, call, send, receive, compute, map, loop, wait, race; a step has one, naming what it calls"

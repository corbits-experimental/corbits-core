// A workflow can also be stored as a JSON document, written by a tool or
// kept in a database. In the document a step's kind is its key (`run`,
// `tool`, `compute`, ...), and that key's value names what the step calls.
// `load` looks each name up in what you give it: `uses` holds the agents,
// workflows and tools it may name, and `functions` its functions, here from
// a WebAssembly library whose Rust is in examples/rust/support/src/lib.rs.
// A `plan` writes the same workflow in code, with the same hash, and its
// `document()` gives what to store. A document that names something it was
// not given is refused before anything runs.

import { readFileSync } from "node:fs";
import { agent, tool, type, wasm } from "@corbits-experimental/core";
import { is, or, plan } from "@corbits-experimental/core/plan";
import { load } from "@corbits-experimental/core/stored";
import { testRuntime } from "@corbits-experimental/core/testing";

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

const triage = agent({
  name: "triage",
  instructions: "Reply refund or answer: what does the ticket need?",
});
const answerer = agent({
  name: "answerer",
  instructions: "Answer the customer's ticket in one line.",
});
const Ticket = type({ order: "string", text: "string" });
const refund = tool({
  name: "refund",
  input: Ticket,
  run: ({ order }) => `Refunded order ${order}.`,
});
const functions = await wasm(
  readFileSync(new URL("../rust/support/support.wasm", import.meta.url)),
);
const named = { uses: [triage, answerer, refund], functions };

const loaded = load(JSON.parse(storedDocument), named);

const inCode = plan(
  // The document lists its `tools` beside its steps.
  { name: "support", input: Ticket, listsTools: true },
  (p) => {
    const read = functions.fn<[typeof Ticket.infer], string>("ticket");
    const ticket = p.compute("ticket", p.input, read);
    const need = p.run("triage", triage, ticket);
    const refunded = p.call("refund", refund, p.input, {
      when: is(need, "refund"),
    });
    const answer = p.run("answer", answerer, ticket, {
      when: is(need, "answer"),
    });
    return or(refunded, answer);
  },
);
console.log(loaded.hash === inCode.hash); // true

await using app = testRuntime({ replies: ["answer", "Yes, more slowly."] });
const question = await app.start(loaded, {
  order: "A-2",
  text: "Does it work on a cloudy day?",
});
console.log(await question.output()); // "Yes, more slowly."
console.log((await question.state()).steps["refund"]?.phase); // "skipped"

const refusalOf = (document: unknown): string => {
  try {
    load(document, named);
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

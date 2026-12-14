// A wasm function that never returns cannot hang the run. When `wasm()`
// loads a library, it rewrites the code to count its own work, and that
// count is called fuel. One call may spend 1,000,000,000 fuel. Past that the call throws, and the step fails as it
// would for any other throw. The limit is fixed by the ABI, not by the
// machine, so the same input fails the same way everywhere.
//
// The Rust is in examples/rust/runaway/src/lib.rs. Its function `steps`
// counts up from 0 in twos until it meets its input, so it never meets an
// odd one.

import { readFileSync } from "node:fs";
import { runLocal } from "@corbits-experimental/core-local";
import { compute, defineWorkflow, wasm } from "@corbits-experimental/core";

const runawayLibrary = await wasm(
  readFileSync(new URL("../rust/runaway/runaway.wasm", import.meta.url)),
);
const workflow = defineWorkflow({
  id: "steps",
  steps: { count: compute(runawayLibrary.fn("steps")) },
});

const evenInput = await runLocal(workflow, { input: 10 });
console.log(evenInput.output); // {"count": 5}

const oddInput = await runLocal(workflow, { input: 7 });
console.log(oddInput.status); // "failed"
console.log(oddInput.error); // {"message": "step count: wasm function steps: ran out of fuel (1000000000 a call, fixed by function ABI 1): give the call less to do (a map step calls the function once per item) or do the work in a tool", "code": "compute-function"}
console.log(oddInput.events.map((event) => event.kind)); // ["run.started", "director.resolved", "step.started", "step.failed", "run.failed"]

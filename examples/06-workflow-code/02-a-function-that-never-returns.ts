// A wasm function that never returns cannot hang the run. When `wasm()`
// loads a library, it rewrites the code to count its own work, and that
// count is called fuel. One call may spend 1,000,000,000 fuel. Past that
// the call throws, and the workflow fails as it would for any other throw.
// The limit is fixed by the ABI, not by the machine, so the same input
// fails the same way everywhere.
//
// The Rust is in examples/rust/runaway/src/lib.rs. Its function `steps`
// counts up from 0 in twos until it meets its input, so it never meets an
// odd one.

import { readFileSync } from "node:fs";
import { type, wasm, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const runawayLibrary = await wasm(
  readFileSync(new URL("../rust/runaway/runaway.wasm", import.meta.url)),
);
const countSteps = runawayLibrary.fn<[number], number>("steps");
const counting = workflow({
  name: "steps",
  version: "1",
  input: type("number"),
  // oxlint-disable-next-line require-yield -- it only computes, and waits for nothing
  *run(_flow, to) {
    return { count: countSteps(to) };
  },
});

await using app = testRuntime();
const evenInput = await app.start(counting, 10);
console.log(await evenInput.output()); // {"count": 5}

const oddInput = await app.start(counting, 7);
const { status, error } = await oddInput.settled();
console.log(status); // "failed"
console.log({ message: error?.message, code: error?.code }); // {"message": "wasm function steps: ran out of fuel (1000000000 a call, fixed by function ABI 1): give the call less to do (a map step calls the function once per item) or do the work in a tool", "code": "threw"}
console.log((await oddInput.log()).map((event) => event.kind)); // ["run.started", "director.resolved", "durable:ended", "run.failed"]

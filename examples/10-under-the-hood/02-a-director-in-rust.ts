// A director's whole `decide` can be a wasm function. The run's state and
// the cause go in, the commands come out, and the run drives it as it
// drives any other director. `defineDirector` adds what the Rust does not
// supply: the director's id and the tools it offers. The Rust is in
// examples/rust/stock/src/lib.rs, and its function has this signature:
//
//   fn decide(run: &mut Draft) -> Result<(), Failure>
//
// This one asks a tool how many of an item are in stock, and completes
// with whether to reorder. A failure with a code, such as the tool's own, ends
// the run under that code. An error of words alone ends it with code
// `director-error` and the error's message, as a panic would.

import { readFileSync } from "node:fs";
import {
  defineDirector,
  tool,
  type,
  wasm,
  type RunState,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import type { Cause, Command } from "@corbits-experimental/core-protocol";

const stockLevel = tool({
  name: "stock_level",
  description: "Units in stock of an item.",
  input: type({ sku: "string" }),
  run: ({ sku }) => ({ sku, units: sku === "kettle" ? 3 : 40 }),
});

const stockLibrary = await wasm(
  readFileSync(new URL("../rust/stock/stock.wasm", import.meta.url)),
);
const stockDirector = defineDirector({
  id: "stock",
  decide: stockLibrary.fn<[RunState, Cause], Command[]>("decide"),
  tools: [stockLevel],
});

await using app = testRuntime();
const run = await app.start(stockDirector, { sku: "kettle" });
console.log(await run.output()); // {"units": 3, "reorder": true}
const events = await run.log();
console.log(events.map((event) => event.kind)); // ["run.started", "director.resolved", "intent.tools.run", "outcome.tools.run", "run.completed"]

// An input with no `sku` makes the Rust answer an error. `settled` says how
// a run ended without throwing its failure.
const refused = await app.start(stockDirector, {});
const { status, error } = await refused.settled();
console.log(status); // "failed"
console.log(error?.code); // "director-error"
console.log(error?.message); // "director stock threw deciding started: an order names a sku"

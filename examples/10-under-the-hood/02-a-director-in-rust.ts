// A director's whole `decide` can be a wasm function. The run's state and
// the cause go in, the commands come out, and the run drives it as it
// drives any other director. `defineDirector` adds what the Rust does not
// supply: the director's id and the tools it offers. The Rust is in
// examples/rust/stock/src/lib.rs, and its function has this signature:
//
//   fn decide((state, cause): (State, Cause)) -> Result<Vec<Command>, String>
//
// This one asks a tool how many of an item are in stock, and completes
// with whether to reorder. An error the Rust answers ends the run with code
// `director-error` and the error's message, as a panic would.

import { readFileSync } from "node:fs";
import { defineTool, runLocal } from "@corbits-experimental/core-local";
import type {
  Cause,
  Command,
  RunState,
} from "@corbits-experimental/core-protocol";
import { defineDirector, wasm } from "@corbits-experimental/core";
import { type } from "arktype";

const stockLevel = defineTool({
  name: "stock_level",
  description: "Units in stock of an item.",
  input: type({ sku: "string" }),
  handler: ({ sku }) => ({ sku, units: sku === "kettle" ? 3 : 40 }),
});

const stockLibrary = await wasm(
  readFileSync(new URL("../rust/stock/stock.wasm", import.meta.url)),
);
const stockDirector = defineDirector({
  id: "stock",
  decide: stockLibrary.fn<[RunState, Cause], Command[]>("decide"),
  tools: [stockLevel],
});

const result = await runLocal(stockDirector, { input: { sku: "kettle" } });
console.log(result.output); // {"units": 3, "reorder": true}
console.log(result.events.map((event) => event.kind)); // ["run.started", "director.resolved", "intent.tools.run", "outcome.tools.run", "run.completed"]

// An input with no `sku` makes the Rust answer an error.
const refused = await runLocal(stockDirector, { input: {} });
console.log(refused.status); // "failed"
console.log(refused.error?.code); // "director-error"
console.log(refused.error?.message); // "director stock threw deciding started: an order names a sku"

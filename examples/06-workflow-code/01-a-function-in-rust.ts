// The function of a compute step can also come from a WebAssembly library,
// written in any language. `await wasm(bytes)` loads the library, and
// `.fn(name)` gives a function that goes wherever an arrow function does.
// The Rust for this one is in examples/rust/tagline/src/lib.rs. In Rust the
// function is typed, and one line exports it:
//
//   fn measure(tagline: String) -> Result<Measured, String> { ... }
//   corbits_fn::export!(measure, too_long, trimmed);
//
// Here the compute of 03-workflow-steps/04-a-compute-step runs once in
// TypeScript and once in Rust, and both runs give the same log. A library
// may import nothing but its memory, so it can reach neither the host nor
// a clock. A library that imports more is refused.

import { readFileSync } from "node:fs";
import {
  runLocal,
  type RunLocalResult,
} from "@corbits-experimental/core-local";
import {
  compute,
  defineAgent,
  defineWorkflow,
  run,
  wasm,
} from "@corbits-experimental/core";

const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write a one-line tagline for the product you are given.",
});

const defineTaglineWorkflow = (measure: (tagline: string) => unknown) =>
  defineWorkflow({
    id: "tagline",
    steps: {
      draft: run(writer),
      measure: compute(measure, { after: ["draft"] }),
    },
  });

const inTypeScript = defineTaglineWorkflow((tagline) => ({
  tagline,
  words: tagline.split(/\s+/u).length,
}));
const taglineLibrary = await wasm(
  readFileSync(new URL("../rust/tagline/tagline.wasm", import.meta.url)),
);
const inRust = defineTaglineWorkflow(taglineLibrary.fn("measure"));

const script = ["Boil your water with nothing but sunshine."];
const typeScriptRun = await runLocal(inTypeScript, {
  input: "a solar kettle",
  script,
});
const rustRun = await runLocal(inRust, { input: "a solar kettle", script });

console.log(rustRun.output); // {"draft": "Boil your water with nothing but sunshine.", "measure": {"tagline": "Boil your water with nothing but sunshine.", "words": 7}}
// The two logs hold the same events, apart from ids, times and the
// workflow's hash. The hashes differ because a wasm function is hashed by
// its library's bytes and its name, and an arrow function by its source.
const fieldsThatDiffer = new Set([
  "id",
  "at",
  "actor",
  "causationId",
  "inputId",
  "signalId",
  "directorHash",
]);
const comparableEvents = (taglineRun: RunLocalResult): string =>
  JSON.stringify(taglineRun.events, (key, value: unknown) =>
    fieldsThatDiffer.has(key) ? undefined : value,
  ).replaceAll(String(taglineRun.state.status.runId), "run");
console.log(comparableEvents(typeScriptRun) === comparableEvents(rustRun)); // true
console.log(inTypeScript.hash === inRust.hash); // false

// A function that asks the host for the time (examples/rust/clock) is
// refused when it loads, before any workflow holds it.
const clockLibrary = readFileSync(
  new URL("../rust/clock/clock.wasm", import.meta.url),
);
const loadError = await wasm(clockLibrary).catch(String);
console.log(loadError); // "Error: wasm: the library imports env.now (function); a function may import only env.memory"

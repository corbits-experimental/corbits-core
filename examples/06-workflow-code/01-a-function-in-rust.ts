// What a workflow works out itself can also come from a WebAssembly
// library, written in any language. `await wasm(bytes)` loads the library,
// and `.fn(name)` gives a function that you call like any other. The Rust
// for this one is in examples/rust/tagline/src/lib.rs. In Rust the function
// is typed, and one line exports it:
//
//   fn measure(tagline: String) -> Measured { ... }
//   corbits_fn::export!(measure, too_long, trimmed);
//
// Here one workflow measures a tagline in TypeScript and one in Rust, and
// both runs give the same log. A workflow's function runs again from its
// top after every step, so what it calls must give the same each time. A
// library may import nothing but its memory, so it can reach neither the
// host nor a clock, and cannot do otherwise. A library that imports more is
// refused.

import { readFileSync } from "node:fs";
import {
  agent,
  type,
  wasm,
  workflow,
  type Event,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const rust = (path: string) =>
  readFileSync(new URL(`../rust/${path}`, import.meta.url));

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});

interface Measured {
  tagline: string;
  words: number;
}
const taglineWorkflow = (measure: (tagline: string) => Measured) =>
  workflow({
    name: "tagline",
    version: "1",
    input: type("string"),
    uses: [writer],
    *run(flow, product) {
      const draft = yield* flow.child(writer, product);
      return { draft, measure: measure(draft) };
    },
  });

const inTypeScript = taglineWorkflow((tagline) => ({
  tagline,
  words: tagline.split(/\s+/u).length,
}));
const taglineLibrary = await wasm(rust("tagline/tagline.wasm"));
const inRust = taglineWorkflow(
  taglineLibrary.fn<[string], Measured>("measure"),
);

const tagline = "Boil your water with nothing but sunshine.";
await using app = testRuntime({ replies: [tagline, tagline] });
const typeScriptRun = await app.start(inTypeScript, "a solar kettle");
await typeScriptRun.output();
const rustRun = await app.start(inRust, "a solar kettle");
console.log(await rustRun.output()); // {"draft": "Boil your water with nothing but sunshine.", "measure": {"tagline": "Boil your water with nothing but sunshine.", "words": 7}}
// The two logs hold the same events, apart from ids and times.
const fieldsThatDiffer = new Set([
  "id",
  "at",
  "actor",
  "causationId",
  "inputId",
  "signalId",
]);
const comparable = (events: readonly Event[], runId: string): string =>
  JSON.stringify(events, (key, value: unknown) =>
    fieldsThatDiffer.has(key) ? undefined : value,
  ).replaceAll(runId, "run");
const typeScriptLog = comparable(await typeScriptRun.log(), typeScriptRun.id);
console.log(typeScriptLog === comparable(await rustRun.log(), rustRun.id)); // true
// Their hashes are one too: a workflow is known by its name and version, and
// nobody looks into its code. So a change to the Rust that gives something
// else needs a new `version`, as a change to the TypeScript does.
console.log(inTypeScript.hash === inRust.hash); // true

// A function that asks the host for the time (examples/rust/clock) is
// refused when it loads, before any workflow holds it.
const loadError = await wasm(rust("clock/clock.wasm")).catch(String);
console.log(loadError); // "Error: wasm: the library imports env.now (function); a function may import only env.memory"

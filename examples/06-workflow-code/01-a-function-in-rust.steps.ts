// The function of a compute step can also come from a WebAssembly library,
// written in any language. `await wasm(bytes)` loads the library, and
// `.fn(name)` gives a function that goes wherever an arrow function does.
// The Rust for this one is in examples/rust/tagline/src/lib.rs.
//
// Here a plan's compute step runs once in TypeScript and once in Rust, and
// both runs give the same log. The step in Rust has something more: a
// document can name it, so this plan can be stored (03-a-stored-workflow).

import { readFileSync } from "node:fs";
import { agent, type, wasm, type Event } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});

interface Measured {
  tagline: string;
  words: number;
}
const taglinePlan = (measure: (tagline: string) => Measured) =>
  plan({ name: "tagline", input: type("string") }, (p) => {
    const draft = p.run("draft", writer, p.input);
    return { draft, measure: p.compute("measure", draft, measure) };
  });

const inTypeScript = taglinePlan((tagline) => ({
  tagline,
  words: tagline.split(/\s+/u).length,
}));
const taglineLibrary = await wasm(
  readFileSync(new URL("../rust/tagline/tagline.wasm", import.meta.url)),
);
const inRust = taglinePlan(taglineLibrary.fn<[string], Measured>("measure"));

const tagline = "Boil your water with nothing but sunshine.";
await using app = testRuntime({ replies: [tagline, tagline] });
const typeScriptRun = await app.start(inTypeScript, "a solar kettle");
await typeScriptRun.output();
const rustRun = await app.start(inRust, "a solar kettle");
console.log(await rustRun.output()); // {"draft": "Boil your water with nothing but sunshine.", "measure": {"tagline": "Boil your water with nothing but sunshine.", "words": 7}}
// The two logs hold the same events, apart from ids, times and the plan's
// hash. The hashes differ because a wasm function is hashed by its
// library's bytes and its name, and an arrow function by its source.
const fieldsThatDiffer = new Set([
  "id",
  "at",
  "actor",
  "causationId",
  "inputId",
  "signalId",
  "directorHash",
]);
const comparable = (events: readonly Event[], runId: string): string =>
  JSON.stringify(events, (key, value: unknown) =>
    fieldsThatDiffer.has(key) ? undefined : value,
  ).replaceAll(runId, "run");
const typeScriptLog = comparable(await typeScriptRun.log(), typeScriptRun.id);
console.log(typeScriptLog === comparable(await rustRun.log(), rustRun.id)); // true
console.log(inTypeScript.hash === inRust.hash); // false

// A function that asks the host for the time (examples/rust/clock) is
// refused when it loads, before any plan holds it.
const clockLibrary = readFileSync(
  new URL("../rust/clock/clock.wasm", import.meta.url),
);
const loadError = await wasm(clockLibrary).catch(String);
console.log(loadError); // "Error: wasm: the library imports env.now (function); a function may import only env.memory"

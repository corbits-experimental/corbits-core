// Two models in one runtime. An agent's `source.sourceId` names the model
// that answers it. `createInferenceRouted` joins several inference adapters
// into one inference port, and it sends each request to the adapter that
// `sourceId` names. Here both models are scripted. In an app, "fast" could
// be a small model and "smart" a large one.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createInferenceRouted } from "@corbits-experimental/core-adapter-kit";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const triager = defineAgent({
  id: "triager",
  systemPrompt: "Label the ticket: bug, question or idea. One word.",
  source: { sourceId: "fast" },
});
const writer = defineAgent({
  id: "writer",
  systemPrompt: "Draft a friendly reply to the ticket.",
  source: { sourceId: "smart" },
});

const inference = createInferenceRouted({
  adapters: {
    fast: createInferenceScripted({ script: ["bug"] }),
    smart: createInferenceScripted({ script: ["Sorry! A fix is coming."] }),
  },
});
await using runtime = createLocalRuntime({ ports: { inference } });

const input = "The export button does nothing.";
const triage = await runtime.run(triager, { input });
const draft = await runtime.run(writer, { input });

console.log(triage.output); // "bug"
console.log(draft.output); // "Sorry! A fix is coming."
console.log(draft.state.usage.bySource.map((row) => row.sourceId)); // ["smart"]

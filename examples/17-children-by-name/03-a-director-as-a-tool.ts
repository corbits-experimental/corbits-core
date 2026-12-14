// An agent can start a run as a tool call. `asTool` takes a director, held
// or named by its ref, and a call asks the access port once, with the
// director's word, before the child starts. With `wait: true` the call is
// answered by the child's end. With `wait: false` it is answered at once
// with the child's run id, and the child's end reaches the agent later as
// a turn of its own. An agent that ends asks its live children to stop.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createInferenceRouted } from "@corbits-experimental/core-adapter-kit";
import { callTool, createLocalRuntime } from "@corbits-experimental/core-local";
import { asTool, defineAgent } from "@corbits-experimental/core";

const reviewer = defineAgent({
  id: "reviewer",
  systemPrompt: "Review the change you are given in one line.",
  source: { sourceId: "reviewer" },
});
const lead = defineAgent({
  id: "lead",
  systemPrompt: "Have changes reviewed and report what the reviews say.",
  source: { sourceId: "lead" },
  conversation: "open",
  tools: [
    asTool(
      { ref: "reviewer" },
      { name: "review", description: "Review a change.", wait: true },
    ),
    asTool(
      { ref: "reviewer" },
      {
        name: "review_later",
        description: "Start a review and carry on.",
        wait: false,
      },
    ),
  ],
});

const inference = createInferenceRouted({
  adapters: {
    lead: createInferenceScripted({
      script: [
        callTool("review", { change: "Add pools." }),
        "The review says: looks good.",
        callTool("review_later", { change: "Drop version 1." }),
        "Started; I will report back.",
        "The later review says: it needs a migration.",
      ],
    }),
    reviewer: createInferenceScripted({
      script: ["Looks good.", "Needs a migration."],
    }),
  },
});
await using runtime = createLocalRuntime({
  directors: [reviewer],
  ports: { inference },
});

const first = await runtime.run(lead, { input: "Review Add pools." });
console.log(first.reply); // "The review says: looks good."

await runtime.send(first.runId, "Review Drop version 1; do not wait.");
const started = await runtime.run(first.runId);
const later = Object.values(started.state.children).at(-1);
console.log(later?.directorRef); // "reviewer"
console.log((await runtime.run(later?.childRunId ?? "")).output); // "Needs a migration."
console.log((await runtime.run(first.runId)).reply); // "The later review says: it needs a migration."

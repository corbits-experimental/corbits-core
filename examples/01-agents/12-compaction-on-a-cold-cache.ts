// Compacting when the provider's prompt cache has gone cold. A cached
// prefix costs a fraction of fresh input, so summarizing a conversation
// whose cache is warm throws that saving away. After a pause the cache has
// expired and the next request pays for every turn again: that is when a
// summary is cheapest. `before` asks for one with `compact` and a reason,
// which `turn.compacted` records. The policy asks only when a reply came
// before the pause. Right after a compaction no reply is left, so it can
// never ask on every cycle and summarize its own summary.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { textOf, type DecisionData } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

// How long a provider keeps a prompt cache warm, about five minutes.
const CACHE_LIFE_MS = 5 * 60_000;

const agent = defineAgent({
  id: "cook",
  systemPrompt: "Help the user decide what to cook. Be brief.",
  conversation: "open",
  // A pure compactor: what the user said, kept word for word.
  compactor: {
    name: "user-said",
    summarize: (turns) =>
      `The user said: ${turns
        .filter(({ role }) => role === "user")
        .map((turn) => textOf(turn))
        .join(" ")}`,
  },
  before: ({ state, cause }) => {
    const reply = state.conversation.findLast(
      ({ turn }) => turn.role === "assistant",
    );
    if (!reply || cause.type !== "input") return;
    const idle = Date.parse(cause.event.at) - Date.parse(reply.turn.at);
    if (idle > CACHE_LIFE_MS) return { compact: "cache-cold" };
  },
});

// A clock the example moves by hand, so ten minutes pass at once. The
// model stamps its replies from it too, so `before` measures the pause.
let now = Date.parse("2026-03-02T09:00:00Z");
const clock = (): Date => new Date(now);
const later = (minutes: number): void => {
  now += minutes * 60_000;
};

await using runtime = createLocalRuntime({
  clock,
  ports: {
    inference: createInferenceScripted({
      clock,
      script: ["Hi! Pasta or rice?", "Tomato or pesto?", "Pesto it is."],
    }),
  },
});

const { runId } = await runtime.run(agent, { input: "Hello!" });
later(1);
await runtime.send(runId, "Pasta.");
await runtime.run(runId);
later(10);
await runtime.send(runId, "Pesto.");
const { state } = await runtime.run(runId);

// One compaction, after the long pause, for the reason `before` gave.
const compactions = (await runtime.events(runId)).filter(
  (event) => event.kind === "turn.compacted",
);
console.log(
  compactions.map(
    (event) => (event.data as DecisionData<"turn.compacted">).reason,
  ),
); // ["cache-cold"]
console.log(state.conversation.map(({ turn }) => textOf(turn))); // ["The user said: Hello! Pasta.", "Pesto.", "Pesto it is."]

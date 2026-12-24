// Compacting when the provider's prompt cache has gone cold. A cached
// prefix costs a fraction of fresh input, so summarizing a conversation
// whose cache is warm throws that saving away. After a pause the cache has
// expired and the next request pays for every turn again: that is when a
// summary is cheapest. `before` asks for one with `compact` and a reason,
// which `turn.compacted` records. The policy asks only when a reply came
// before the pause. Right after a compaction no reply is left, so it can
// never ask on every cycle and summarize its own summary.

import { agent, ofKind, textOf } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

// How long a provider keeps a prompt cache warm, about five minutes.
const CACHE_LIFE_MS = 5 * 60_000;

const cook = agent({
  name: "cook",
  instructions: "Help the user decide what to cook. Be brief.",
  conversation: true,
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

await using app = testRuntime({
  replies: ["Hi! Pasta or rice?", "Tomato or pesto?", "Pesto it is."],
});

// Time in a `testRuntime` stands still until `pass` moves it, so ten
// minutes pass at once. The model stamps its replies with the same time.
const chat = app.chat(cook);
await chat.send("Hello!");
await app.pass("1m");
await chat.send("Pasta.");
await app.pass("10m");
await chat.send("Pesto.");

// One compaction, after the long pause, for the reason `before` gave.
const compactions = ofKind(await chat.run.log(), "turn.compacted");
console.log(compactions.map((event) => event.data.reason)); // ["cache-cold"]
const { conversation } = await chat.run.state();
console.log(conversation.map(({ turn }) => textOf(turn))); // ["The user said: Hello! Pasta.", "Pesto.", "Pesto it is."]

// An input that is not text reaches the model as its JSON, in one user
// turn. `output` is the shape of the agent's answer: the model is told it,
// a reply that does not fit is asked for again, and the caller gets data of
// that type instead of text.

import { agent, textOf, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const packer = agent({
  name: "packer",
  instructions: "List what to pack for the trip you are given.",
  output: type({ items: "string[]" }),
});

await using app = testRuntime({
  replies: ['{ "items": ["umbrella", "2 shirts"] }'],
});
const run = await app.start(packer, { city: "Lisbon", days: 2, rain: true });
const packingList = await run.output();

const { conversation } = await run.state();
console.log(conversation.map(({ turn }) => textOf(turn))); // ["{\"city\":\"Lisbon\",\"days\":2,\"rain\":true}", "{ \"items\": [\"umbrella\", \"2 shirts\"] }"]
console.log(packingList); // {"items": ["umbrella", "2 shirts"]}

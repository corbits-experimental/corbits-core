// An input that is not text reaches the model as its JSON, in one user
// turn. The output of an agent is always the text of its reply. So to get
// JSON out, the system prompt asks the model to reply in JSON, and the
// caller parses the text.

import { runLocal } from "@corbits-experimental/core-local";
import { textOf } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "packer",
  systemPrompt:
    'Reply with JSON only: { "items": string[] } for the trip you are given.',
});

const result = await runLocal(agent, {
  input: { city: "Lisbon", days: 2, rain: true },
  script: ['{ "items": ["umbrella", "2 shirts"] }'],
});

const conversationText = result.state.conversation.map(({ turn }) =>
  textOf(turn),
);
console.log(conversationText); // ["{\"city\":\"Lisbon\",\"days\":2,\"rain\":true}", "{ \"items\": [\"umbrella\", \"2 shirts\"] }"]
const packingList: unknown = JSON.parse(String(result.output));
console.log(packingList); // {"items": ["umbrella", "2 shirts"]}

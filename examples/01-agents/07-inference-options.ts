// `source` names the model that answers the agent, and `inference` holds
// options such as `maxTokens`, `temperature` and `thinking`. Both go to the
// model with every request, next to the system prompt. A run records what
// happens as a list of events, its log. Each request to the model is one
// event, `intent.inference.complete`, and it holds the options that were
// sent. The run's state also adds up the tokens of every reply in
// `usage.bySource`, one row for each source and model. The scripted model
// counts 10 tokens in and 5 out for each reply.

import { ofKind } from "@corbits-experimental/core-protocol";
import { runLocal } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "summarizer",
  systemPrompt: "Summarize the text in one line.",
  source: { sourceId: "default", model: "small" },
  inference: { maxTokens: 200, temperature: 0, thinking: { enabled: false } },
});

const result = await runLocal(agent, {
  input: "Mon rain. Tue rain. Wed rain. Thu rain. Fri rain.",
  script: ["Rain all week."],
});

const [modelRequest] = ofKind(result.events, "intent.inference.complete");
console.log(modelRequest?.data.input.options); // {"maxTokens": 200, "temperature": 0, "thinking": {"enabled": false}, "systemPrompt": "Summarize the text in one line."}
console.log(result.state.usage.bySource); // [{"sourceId": "default", "model": "small", "usage": {"input": 10, "output": 5, "cacheRead": 0, "cacheWrite": 0, "thinking": 0}}]

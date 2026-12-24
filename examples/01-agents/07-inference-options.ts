// `model` names the model that answers the agent, and `inference` holds
// options such as `maxTokens`, `temperature` and `thinking`. Both go to the
// model with every request, next to the instructions. A run records what
// happens as a list of events, its log. Each request to the model is one
// event, `intent.inference.complete`, and it holds the options that were
// sent. The run's state also adds up the tokens of every reply in
// `usage.bySource`, one row for each source and model. The scripted model
// counts 10 tokens in and 5 out for each reply.

import { agent, ofKind } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const summarizer = agent({
  name: "summarizer",
  instructions: "Summarize the text in one line.",
  model: { sourceId: "default", model: "small" },
  inference: { maxTokens: 200, temperature: 0, thinking: { enabled: false } },
});

await using app = testRuntime({ replies: ["Rain all week."] });
const run = await app.start(
  summarizer,
  "Mon rain. Tue rain. Wed rain. Thu rain. Fri rain.",
);
await run.output();

const [modelRequest] = ofKind(await run.log(), "intent.inference.complete");
console.log(modelRequest?.data.input.options); // {"maxTokens": 200, "temperature": 0, "thinking": {"enabled": false}, "systemPrompt": "Summarize the text in one line."}
const { usage } = await run.state();
console.log(usage.bySource); // [{"sourceId": "default", "model": "small", "usage": {"input": 10, "output": 5, "cacheRead": 0, "cacheWrite": 0, "thinking": 0}}]

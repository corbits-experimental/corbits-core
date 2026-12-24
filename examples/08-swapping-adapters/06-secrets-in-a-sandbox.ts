// An agent whose tool needs a secret. With `isolation`, the agent's tool
// calls run in a sidecar, here a separate process started from the
// companion file. The agent names the credential it needs, and the
// runtime's `secrets` hold its value. That value is sealed for the sidecar
// alone: the tool reads the key, and neither the model nor the log ever
// holds it.

import { join } from "node:path";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import { agent, toolResults } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import { forecast } from "./06-secrets-in-a-sandbox.sidecar.ts";

const weatherman = agent({
  name: "weatherman",
  instructions: "Forecast tomorrow's weather with your tool.",
  tools: [forecast],
  isolation: {
    spec: {
      command: [
        "bun",
        join(import.meta.dir, "06-secrets-in-a-sandbox.sidecar.ts"),
      ],
    },
    credentials: { apiKey: "weather-api-key" },
  },
});

await using isolation = createIsolationSubprocess();
await using app = testRuntime({
  replies: [forecast.calls(), "No: sunny, 24C."],
  secrets: { "weather-api-key": "sk-weather-7f3a" },
  adapters: { isolation },
});
const run = await app.start(weatherman, "Will it rain tomorrow?");
await run.output();
const state = await run.state();

// The tool found the key: it answers "no key" without it.
console.log(toolResults(state)[0]?.text); // "Sunny, 24C."
console.log(JSON.stringify(await run.log()).includes("sk-weather-7f3a")); // false
// The state knows that the sidecar holds `apiKey`, but it keeps only a
// hash of the sealed key.
console.log(Object.keys(state.isolation[0]?.delivered ?? {})); // ["apiKey"]
console.log(state.isolation[0]?.status); // "stopped"

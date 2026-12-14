// An agent whose tool needs a secret. With `isolation`, the agent's tool
// calls run in a sidecar, here a separate process started from the
// companion file. The agent names the credential it needs, and the
// runtime's `secrets` hold its value. That value is sealed for the sidecar
// alone: the tool reads the key, and neither the model nor the log ever
// holds it.

import { join } from "node:path";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import { callTool, runLocal } from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { forecast } from "./06-secrets-in-a-sandbox.sidecar.ts";

const agent = defineAgent({
  id: "weatherman",
  systemPrompt: "Forecast tomorrow's weather with your tool.",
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
const result = await runLocal(agent, {
  input: "Will it rain tomorrow?",
  script: [callTool("forecast"), "No: sunny, 24C."],
  secrets: { "weather-api-key": "sk-weather-7f3a" },
  ports: { isolation },
});

// The tool found the key: it answers "no key" without it.
console.log(toolResults(result.state)[0]?.text); // "Sunny, 24C."
console.log(JSON.stringify(result.events).includes("sk-weather-7f3a")); // false
// The state knows that the sidecar holds `apiKey`, but it keeps only a
// hash of the sealed key.
console.log(Object.keys(result.state.isolation[0]?.delivered ?? {})); // ["apiKey"]
console.log(result.state.isolation[0]?.status); // "stopped"

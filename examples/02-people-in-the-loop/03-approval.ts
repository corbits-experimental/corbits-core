// A person approves a tool call before it runs. Before each call, the agent
// asks the access port whether the call is allowed. Here the access adapter
// has one rule: a call to `deploy` must ask a person. So each deploy opens
// an approval gate that holds the call. The answer `decision: "approved"`
// runs the call. The answer `"denied"` does not run it, and the model is
// told it was refused and why.

import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const deploy = defineTool({
  name: "deploy",
  description: "Deploy the app to an environment.",
  input: type({ env: "string" }),
  handler: ({ env }) => `deployed to ${env}`,
});

const agent = defineAgent({
  id: "deployer",
  systemPrompt: "Deploy what you are asked to, where you are asked to.",
  tools: [deploy],
});

await using runtime = createLocalRuntime({
  ports: {
    access: createAccessStatic({
      rules: [{ action: "tool:deploy", resource: "*", decision: "ask" }],
    }),
  },
  script: [
    callTool("deploy", { env: "staging" }),
    callTool("deploy", { env: "production" }),
    "Staging is live; production was refused.",
  ],
});

const {
  runId,
  gates: [stagingGate],
} = await runtime.run(agent, { input: "Ship it everywhere." });
console.log(stagingGate?.type); // "approval"
console.log(stagingGate?.call?.arguments); // {"env": "staging"}
await runtime.answer(stagingGate, { decision: "approved", principal: "pat" });

const [productionGate] = (await runtime.run(runId)).gates;
const reason = "No deploys to production on Fridays.";
await runtime.answer(productionGate, {
  decision: "denied",
  reason,
  principal: "pat",
});
const done = await runtime.run(runId);

console.log(toolResults(done.state).map((result) => result.text)); // ["deployed to staging", "The request to run deploy was declined: No deploys to production on Fridays."]
console.log(done.status); // "completed"

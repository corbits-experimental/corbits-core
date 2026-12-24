// A person approves a tool call before it runs. `approve` on the tool gives
// the reason to ask, and here every call of `deploy` has one. So each deploy
// opens an approval gate that holds the call. `gate.approve` runs the call.
// `gate.deny` does not run it, and the model is told it was refused and why.

import { agent, tool, toolResults, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const deploy = tool({
  name: "deploy",
  description: "Deploy the app to an environment.",
  input: type({ env: "string" }),
  approve: "A person approves every deploy.",
  run: ({ env }) => `deployed to ${env}`,
});

const deployer = agent({
  name: "deployer",
  instructions: "Deploy what you are asked to, where you are asked to.",
  tools: [deploy],
});

await using app = testRuntime({
  replies: [
    deploy.calls({ env: "staging" }),
    deploy.calls({ env: "production" }),
    "Staging is live; production was refused.",
  ],
});

const run = await app.start(deployer, "Ship it everywhere.");
const staging = await run.gate("deploy");
console.log(staging.type); // "approval"
console.log(staging.call?.input); // {"env": "staging"}
await staging.approve({ principal: "pat" });

const production = await run.gate("deploy");
await production.deny("No deploys to production on Fridays.", {
  principal: "pat",
});
const { status } = await run.settled();

console.log(toolResults(await run.state()).map((result) => result.text)); // ["deployed to staging", "The request to run deploy was declined: No deploys to production on Fridays."]
console.log(status); // "completed"

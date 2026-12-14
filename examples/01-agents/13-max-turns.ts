// A model that never stops calling its tool. `maxTurns` limits how many
// turns an agent takes from the model for one answer: a message that comes
// once a reply has stood starts the count again, so an open conversation is
// bounded per task, not over its life. Past the limit the run fails and
// names the agent and the limit, instead of spending tokens forever.

import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const buildStatus = defineTool({
  name: "build_status",
  description: "The build's status now.",
  handler: () => "running",
});

const agent = defineAgent({
  id: "poller",
  systemPrompt: "Wait until the build is green, then say so.",
  tools: [buildStatus],
  maxTurns: 3,
});

const result = await runLocal(agent, {
  input: "Tell me when the build is green.",
  script: [
    callTool("build_status"),
    callTool("build_status"),
    callTool("build_status"),
  ],
});

console.log(result.status); // "failed"
console.log(result.error); // {"message": "agent poller asked for a tool and reached maxTurns (3) turns in one cycle; raise maxTurns if the task needs more", "code": "max-turns"}

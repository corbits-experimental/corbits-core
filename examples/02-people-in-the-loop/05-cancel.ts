// Stopping a run while a tool is still working. `watch` follows the run's
// log as it grows, so the caller can act as soon as the tool call starts.
// `cancel` ends the run as `cancelled` and records the reason and who asked.
// It also aborts the work in progress: the tool's `signal` fires, so a long
// job can stop early.

import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

let reportStopped = false;
const buildReport = defineTool({
  name: "build_report",
  description: "Build the yearly report. Takes a while.",
  handler: async (_args, { signal }) => {
    await new Promise((resolve) => {
      signal.addEventListener("abort", resolve);
    });
    reportStopped = true;
    return "stopped";
  },
});

const agent = defineAgent({
  id: "reporter",
  systemPrompt: "Build the report the user asks for.",
  tools: [buildReport],
});

await using runtime = createLocalRuntime({
  script: [callTool("build_report")],
});

const runId = await runtime.start(agent, { input: "The 2026 report, please." });
const runEnded = runtime.run(runId);
for await (const event of runtime.watch(runId)) {
  if (event.kind === "intent.tools.run") {
    await runtime.cancel(runId, {
      reason: "Not needed any more.",
      principal: "ada",
    });
  }
}
const { status, state } = await runEnded;

console.log(status); // "cancelled"
console.log(state.status.cancelRequested); // {"reason": "Not needed any more.", "origin": "operator", "principal": "ada"}
console.log(reportStopped); // true

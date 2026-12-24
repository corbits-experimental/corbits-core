// Stopping a run while a tool is still working. `events` follows the run's
// log as it grows, so the caller can act as soon as the tool call starts.
// `cancel` ends the run as `cancelled` and records the reason and who asked.
// It also aborts the work in progress: the tool's `signal` fires, so a long
// job can stop early.

import { agent, tool } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

let reportStopped = false;
const buildReport = tool({
  name: "build_report",
  description: "Build the yearly report. Takes a while.",
  run: async (_input, { signal }) => {
    await new Promise((resolve) => {
      signal.addEventListener("abort", resolve);
    });
    reportStopped = true;
    return "stopped";
  },
});

const reporter = agent({
  name: "reporter",
  instructions: "Build the report the user asks for.",
  tools: [buildReport],
});

await using app = testRuntime({ replies: [buildReport.calls()] });

const run = await app.start(reporter, "The 2026 report, please.");
for await (const event of run.events()) {
  if (event.kind === "intent.tools.run") {
    await run.cancel("Not needed any more.", { principal: "ada" });
  }
}
const { status } = await run.settled();

console.log(status); // "cancelled"
const state = await run.state();
console.log(state.status.cancelRequested); // {"reason": "Not needed any more.", "origin": "operator", "principal": "ada"}
console.log(reportStopped); // true

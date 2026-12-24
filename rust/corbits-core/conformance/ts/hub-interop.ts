// Level 5: the Rust worker claims and executes a run of the TypeScript hub as
// the executor its credential names; the TypeScript side reads the finished
// run back and checks every event with the reference. Prints one JSON line
// and exits non-zero on any disagreement.
//
//   bun ts/hub-interop.ts

import { executorId, judged, withWorker } from "./hub.ts";

await withWorker(
  "worker",
  { serves: ["demo/agent"] },
  async ({ client, stop }) => {
    const runId = await client.start("demo/agent", {
      trigger: { type: "chat", payload: { text: "hello from the hub" } },
    });
    const report = await client.run(runId, {
      signal: AbortSignal.timeout(15_000),
    });
    const events = await client.events(runId);
    const { status, problems } = judged(events);
    const actors = [...new Set(events.slice(1).map((e) => e.actor.executorId))];
    if (actors.length !== 1 || actors[0] !== executorId) {
      problems.push(
        `events after run.started by ${actors.join(", ")}, not ${executorId}`,
      );
    }
    const code = await stop();
    if (code !== 0) problems.push(`an interrupted worker exits ${code}`);
    const ok =
      problems.length === 0 &&
      report.state.status.status === "completed" &&
      status === "completed";
    console.log(
      JSON.stringify({
        ok,
        runId,
        status: report.state.status.status,
        output: report.state.status.output,
        kinds: events.map((e) => e.kind),
        actors: [...new Set(events.map((e) => e.actor.executorId))],
        problems,
      }),
    );
    process.exitCode = ok ? 0 : 1;
  },
);

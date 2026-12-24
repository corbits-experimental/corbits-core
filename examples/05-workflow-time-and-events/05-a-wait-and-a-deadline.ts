// Time in a workflow. `flow.sleep` waits so long, or until a `Date`. A
// `timeout` gives a step a deadline: past it, what the step waits on is
// let go and the step fails with the code `timeout`. Neither holds a
// process: a run that sleeps is only a line in the store. In a test, a
// sleep passes at once, and `app.pass` lets time pass beside an open
// question. To take a deadline as an outcome and not as a failure, race it
// (06-a-person-or-a-deadline).

import { type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const launch = workflow({
  name: "launch",
  version: "1",
  input: type({ draft: "string", askAt: "string" }),
  *run(flow, { draft, askAt }) {
    // A date made from the input is the same each time the function runs.
    yield* flow.sleep(new Date(askAt));
    yield* flow.ask("editor", `Publish this? ${draft}`, { timeout: "24h" });
  },
});

await using app = testRuntime({ now: "2026-03-02T09:00:00Z" });
const launched = await app.start(launch, {
  draft: "Boil water with sunshine.",
  askAt: "2026-03-02T10:00:00Z",
});
// An hour later the editor is asked.
await launched.gate("editor");
console.log((await launched.settled()).waitingOn); // "answer"

// Nobody answers for a day.
await app.pass("24h");
const { status, error, gates } = await launched.settled();
console.log(status); // "failed"
console.log(error?.code); // "timeout"
const { startedAt, endedAt } = (await launched.state()).status;
console.log([startedAt, endedAt]); // ["2026-03-02T09:00:00.000Z", "2026-03-03T10:00:00.000Z"]
// The deadline cleared the gate: nobody can answer it now.
console.log(gates); // []

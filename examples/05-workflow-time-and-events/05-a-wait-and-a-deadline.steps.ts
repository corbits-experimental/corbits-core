// Time in a workflow of steps. `p.wait` is a step that ends when its time
// comes: so long after it starts, or at the time that a reference gives,
// as ISO text. `timeout` gives any other step a deadline. Past it, what the
// step waits on is let go and the step fails with the code `timeout`.

import { pending, tool, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const askEditor = tool({
  name: "ask_editor",
  input: type({ draft: "string" }),
  run: ({ draft }) => pending<string>(`Publish this? ${draft}`),
});

const launch = plan(
  { name: "launch", input: type({ draft: "string", askAt: "string" }) },
  (p) => {
    const askAt = p.wait("waitUntilAskAt", p.input.askAt);
    p.call(
      "approve",
      askEditor,
      { draft: p.input.draft },
      { after: [askAt], timeout: "24h" },
    );
  },
);

await using app = testRuntime({ now: "2026-03-02T09:00:00Z" });
const launched = await app.start(launch, {
  draft: "Boil water with sunshine.",
  askAt: "2026-03-02T10:00:00Z",
});
await launched.gate("approve");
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

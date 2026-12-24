// `flow.race` starts several things, and the first to settle wins. Here an
// editor is asked, and a day's sleep is the deadline. The one that loses is
// cancelled, and the log records `cancel.propagated` with the winner as
// `by`. The race gives `{ winner, output }`, so an `if` on the winner says
// what comes next. A deadline that should fail the step is a `timeout`
// instead (05-a-wait-and-a-deadline).

import { ofKind, tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const publish = tool({
  name: "publish",
  input: type({ draft: "string" }),
  run: ({ draft }) => `published: ${draft}`,
});
const nudge = tool({
  name: "nudge",
  input: type({ to: "string", draft: "string" }),
  run: ({ to }) => `mailed ${to}: still waiting`,
});

const launch = workflow({
  name: "launch",
  version: "1",
  input: type("string"),
  uses: [publish, nudge],
  *run(flow, draft) {
    const { winner } = yield* flow.race({
      approved: flow.ask("editor", draft),
      expired: flow.sleep("24h"),
    });
    if (winner === "approved") yield* flow.call(publish, { draft });
    else yield* flow.call(nudge, { to: "editor@example.com", draft });
    return winner;
  },
});

await using app = testRuntime({ now: "2026-03-02T09:00:00Z" });
const draft = "Boil water with sunshine.";

const answered = await app.start(launch, draft);
const gate = await answered.gate("editor");
console.log((await answered.settled()).waitingOn); // "answer"
await gate.answer("Ship it.", { principal: "pat" });
console.log(await answered.output()); // "approved"
console.log((await answered.state()).steps["sleep"]?.phase); // "cancelled"

// When nobody answers, the question loses, and is cleared with it.
const unanswered = await app.start(launch, draft);
await unanswered.gate("editor");
await app.pass("24h");
const { output, gates } = await unanswered.settled();
const cancelled = ofKind(await unanswered.log(), "cancel.propagated");
console.log(cancelled.map((event) => event.data)); // [{"stepId": "editor", "by": "sleep"}]
console.log(output); // "expired"
const called = (await unanswered.calls()).map((call) => call.tool);
console.log(called); // ["nudge"]
console.log(gates); // []

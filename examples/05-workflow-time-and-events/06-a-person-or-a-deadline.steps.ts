// `p.race` starts several steps, its racers, on one input, and the first to
// settle wins. Here an editor is asked, and a day's wait is the deadline.
// The racer that loses is cancelled, and the log records
// `cancel.propagated` with the winner as `by`. The race gives
// `{ winner, output }`, so a later step says with `when` for which winner
// it runs. The others are skipped.

import { ofKind, pending, tool, type } from "@corbits-experimental/core";
import { is, plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const askEditor = tool({
  name: "ask_editor",
  input: type({ draft: "string" }),
  run: ({ draft }) => pending<string>(draft),
});
const publish = tool({
  name: "publish",
  input: type({ draft: "string" }),
  run: ({ draft }) => `published: ${draft}`,
});

const launch = plan(
  { name: "launch", input: type({ draft: "string" }) },
  (p) => {
    const answer = p.race("answer", p.input, (r) => ({
      approved: r.call(askEditor),
      expired: r.wait("24h"),
    }));
    p.call("publish", publish, p.input, {
      when: is(answer.winner, "approved"),
    });
    p.send("nudge", "editor@example.com", p.input, {
      subject: "Still waiting",
      when: is(answer.winner, "expired"),
    });
    return answer.winner;
  },
);

await using app = testRuntime({ now: "2026-03-02T09:00:00Z" });
const draft = "Boil water with sunshine.";

const answered = await app.start(launch, { draft });
const gate = await answered.gate("answer-approved");
console.log((await answered.settled()).waitingOn); // "answer"
await gate.answer("Ship it.", { principal: "pat" });
console.log(await answered.output()); // "approved"
console.log((await answered.state()).steps["answer-expired"]?.phase); // "cancelled"

// When nobody answers, the editor's racer loses, and its question is
// cleared with it.
const unanswered = await app.start(launch, { draft });
await unanswered.gate("answer-approved");
await app.pass("24h");
const { output, gates } = await unanswered.settled();
const cancelled = ofKind(await unanswered.log(), "cancel.propagated");
console.log(cancelled.map((event) => event.data)); // [{"stepId": "answer-approved", "by": "answer-expired"}]
console.log(output); // "expired"
const { steps } = await unanswered.state();
console.log(["publish", "nudge"].map((id) => steps[id]?.phase)); // ["skipped", "completed"]
console.log(gates); // []

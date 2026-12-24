// A run is its log. Everything the run does is an event, appended to the
// log in order: each input, each turn, and each call to a port, written as
// an intent before the call and an outcome after it. The state that
// `run.state()` gives is not stored anywhere. `runState.fold` computes it
// from the events, one after another, so anyone who holds the log gets the
// same state.

import { agent, tool } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import { runState } from "@corbits-experimental/core-protocol";

const clock = tool({
  name: "clock",
  description: "The time now.",
  run: () => "noon",
});
const timekeeper = agent({
  name: "timekeeper",
  instructions: "Tell the time.",
  tools: [clock],
});

await using app = testRuntime({ replies: [clock.calls(), "It is noon."] });
const run = await app.start(timekeeper, "What time is it?");
await run.output();
const events = await run.log();

console.log(events.map((event) => event.kind)); // ["run.started", "director.resolved", "turn.appended", "intent.inference.complete", "outcome.inference.complete", "turn.appended", "usage.recorded", "intent.access.decide", "outcome.access.decide", "intent.tools.run", "outcome.tools.run", "turn.appended", "intent.inference.complete", "outcome.inference.complete", "turn.appended", "usage.recorded", "run.completed"]

const folded = runState.fold(events);
console.log(Bun.deepEquals(folded, await run.state())); // true

// The first events of a log fold too. After the fourth event the model has
// been asked and has not answered yet.
const afterFourEvents = runState.fold(events.slice(0, 4));
console.log([afterFourEvents.status.status, afterFourEvents.inFlight.length]); // ["running", 1]

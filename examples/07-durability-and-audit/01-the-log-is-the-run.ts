// A run is its log. Everything the run does is an event, appended to the
// log in order: each input, each turn, and each call to a port, written as
// an intent before the call and an outcome after it. The state that
// `runLocal` returns is not stored anywhere. `runState.fold` computes it
// from the events, one after another, so anyone who holds the log gets the
// same state.

import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { runState } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const clock = defineTool({
  name: "clock",
  description: "The time now.",
  handler: () => "noon",
});
const agent = defineAgent({
  id: "timekeeper",
  systemPrompt: "Tell the time.",
  tools: [clock],
});

const result = await runLocal(agent, {
  input: "What time is it?",
  script: [callTool("clock"), "It is noon."],
});

console.log(result.events.map((event) => event.kind)); // ["run.started", "director.resolved", "turn.appended", "intent.inference.complete", "outcome.inference.complete", "turn.appended", "usage.recorded", "intent.access.decide", "outcome.access.decide", "intent.tools.run", "outcome.tools.run", "turn.appended", "intent.inference.complete", "outcome.inference.complete", "turn.appended", "usage.recorded", "run.completed"]

const folded = runState.fold(result.events);
console.log(Bun.deepEquals(folded, result.state)); // true

// The first events of a log fold too. After the fourth event the model has
// been asked and has not answered yet.
const afterFourEvents = runState.fold(result.events.slice(0, 4));
console.log([afterFourEvents.status.status, afterFourEvents.inFlight.length]); // ["running", 1]

// A module adds event kinds of its own to the log, beside the built-in
// ones. `defineModule` names them and gives their shapes. Its handles then
// build the commands a director returns, and read back what the run holds.
// The smallest module has only events, and its state is a list of each
// kind, in log order. The director here is written by hand, as in
// 10-under-the-hood/01-a-director-by-hand.

import { defineModule, type, type Director } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const notes = defineModule({
  name: "notes",
  events: { added: type({ text: "string" }) },
});

const journal: Director = {
  ref: "journal",
  hash: "journal-v1",
  // A run accepts the module's event kinds only from a director that
  // declares the module.
  modules: [notes],
  decide: (state, cause) =>
    cause.type === "started"
      ? [
          notes.events.added.append({ text: "opened" }),
          notes.events.added.append({
            text: String(state.status.trigger?.payload),
          }),
          { type: "complete" },
        ]
      : [],
};

await using app = testRuntime();
const run = await app.start(journal, "a first entry");

console.log((await run.settled()).status); // "completed"
console.log(notes.read(await run.state()).added); // [{"text": "opened"}, {"text": "a first entry"}]
const events = await run.log();
console.log(events.map((event) => event.kind).join(", ")); // "run.started, director.resolved, notes:added, notes:added, run.completed"

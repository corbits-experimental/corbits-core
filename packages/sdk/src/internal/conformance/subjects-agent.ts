import {
  moduleFold,
  type Cause,
  type Event,
} from "@corbits-experimental/core-protocol";
import { messageContent } from "../agent/show.ts";
import { agentOf } from "./agent-description.ts";
import { refusedOf, type Subject } from "./subjects-common.ts";

// The agent's subjects (rows under agent/ in the protocol's corpus): an
// agent built from its description (agent-description.ts) asked one
// decide, the refusal `defineAgent` gives a description, and how a message
// is shown to the model.

interface DecideGiven {
  readonly agent: Readonly<Record<string, unknown>>;
  readonly log: readonly Event[];
  readonly cause: Cause;
}

// The commands for `cause` on the state of `log`, folded as an executor
// folds it: with the modules the agent carries.
function decide(given: DecideGiven): unknown {
  const made = refusedOf(() => agentOf(given.agent));
  if ("refused" in made) return made;
  const director = made.value;
  const state = moduleFold(director.modules ?? []).fold(given.log);
  return director.decide(state, given.cause);
}

function define(given: { readonly agent: Readonly<Record<string, unknown>> }) {
  const made = refusedOf(() => agentOf(given.agent));
  return "refused" in made ? made : { defined: made.value.ref };
}

export const AGENT_SUBJECTS: Readonly<Record<string, Subject>> = {
  "sdk.agent.decide": (given) => decide(given as DecideGiven),
  "sdk.agent.define": (given) => define(given as never),
  "sdk.agent.show": (given) =>
    messageContent((given as { message: never }).message),
};

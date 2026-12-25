import {
  moduleFold,
  type Cause,
  type Event,
} from "@corbits-experimental/core-protocol";
import { messageContent } from "../agent/show.ts";
import { agentOf } from "./agent-description.ts";
import { answered, type Subject } from "./subjects-common.ts";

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
const decide = (given: DecideGiven): unknown =>
  answered(
    () => agentOf(given.agent),
    (director) => {
      const state = moduleFold(director.modules ?? []).fold(given.log);
      return director.decide(state, given.cause);
    },
  );

const define = (given: Pick<DecideGiven, "agent">): unknown =>
  answered(
    () => agentOf(given.agent),
    ({ ref }) => ({ defined: ref }),
  );

export const AGENT_SUBJECTS: Readonly<Record<string, Subject>> = {
  "sdk.agent.decide": (given) => decide(given as DecideGiven),
  "sdk.agent.define": (given) => define(given as never),
  "sdk.agent.show": (given) =>
    messageContent((given as { message: never }).message),
};

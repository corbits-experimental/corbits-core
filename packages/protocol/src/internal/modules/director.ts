import type { InputEvent } from "../events/inputs.ts";
import type { IntentEvent, OutcomeEvent } from "../events/intents.ts";
import type { DrivenPortName, OpName, PortIssued } from "../events/port-ops.ts";
import type { DecisionDraft } from "../events/schema.ts";
import type { IntentId, Name } from "../shapes/ids.ts";
import type {
  ModuleInputEvent,
  ModuleIntentEvent,
  ModuleOutcomeEvent,
} from "../events/module-events.ts";
import type { Module } from "./module.ts";
import type { RunState } from "../projections/run-state.ts";
import type { ToolDefinition } from "../shapes/inference.ts";
import type { Failure, IsoTime } from "../shapes/misc.ts";

// There is no "recovered" cause: recovery is the executor appending an
// outcome (`interrupted`, or the re-dispatched result) for each in-flight
// intent and deciding on each as usual. `outcome` carries the intent it
// answers so a director never has to remember what it asked for. Every cause
// carries its time: `started` the `run.started` event's `at`. A module's
// causes reach only a director that carries the module.
export type Cause =
  | { type: "started"; at: IsoTime }
  | { type: "input"; event: InputEvent }
  | { type: "outcome"; event: OutcomeEvent; intent: IntentEvent }
  | ModuleCause;

// A module's input, and the outcome of a module's op, which a director reads
// through its modules' handles (`read(cause)`, `outcome(cause)`).
export type ModuleCause =
  | { type: "input"; event: ModuleInputEvent }
  | { type: "outcome"; event: ModuleOutcomeEvent; intent: ModuleIntentEvent };

// `input` is the issued input of that port and op (PortIssued), what the
// intent records; the executor hydrates it into the port's input.
export type IssueCommand = {
  [P in DrivenPortName]: {
    [O in OpName<P>]: {
      type: "issue";
      port: P;
      op: O;
      input: PortIssued<P, O>;
      intentId?: IntentId;
    };
  }[OpName<P>];
}[DrivenPortName];

export type Command =
  // A director names only the kind and data; the executor fills the envelope.
  | { type: "append"; event: DecisionDraft }
  | IssueCommand
  | { type: "complete"; output?: { ref: string } }
  | { type: "fail"; error: Failure }
  | ModuleCommand;

// A module's decision (`kind` `<module>:<event>`) or a call of its op
// (`intent.<module>:<op>`), built by the module's handles: `data` is the
// module's payload, which the executor wraps.
export type ModuleCommand = {
  type: "module";
  kind: string;
  data: unknown;
  intentId?: IntentId;
  key?: string;
};

// `decide` is pure and never holds a port: the executor drives it and turns
// its commands into appends and intents. A decision with no issue, complete
// or fail (an empty list included) waits for the next cause. `directors` are
// the directors this one may start as children, so whoever holds a director
// can resolve every ref its runs spawn (`directorRegistry`). `tools` are the
// tools it offers, each perhaps carrying its handler for a node to run.
export interface Director {
  readonly ref: Name;
  readonly hash: string;
  readonly directors?: readonly Director[];
  readonly tools?: readonly ToolDefinition[];
  // The modules its runs may use, declared on `director.resolved`.
  readonly modules?: readonly Module[];
  decide(state: RunState, cause: Cause): Command[];
}

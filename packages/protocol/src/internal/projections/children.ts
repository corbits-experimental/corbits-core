import type { ChildStatus } from "../events/inputs.ts";
import type { DecisionData } from "../events/decisions.ts";
import type { Name, RunId, StepId } from "../shapes/ids.ts";
import type { SourceUsage } from "../shapes/inference.ts";
import type { Failure } from "../shapes/misc.ts";
import type { InboundMessage } from "../shapes/messages.ts";
import { keyed, list, type Reducer, type Writable } from "./projection.ts";

export interface ChildView {
  readonly childRunId: RunId;
  readonly directorRef: Name;
  readonly directorHash?: string;
  readonly pool?: Name;
  readonly scheduleToStartMs?: number;
  readonly stepId?: StepId;
  readonly input: { ref: string };
  readonly cancelRequested: boolean;
  // The module input the parent asked its node to push in place of a
  // cancel, until it asks for the cancel itself.
  readonly cancelInput?: DecisionData<"child.cancelRequested">["input"];
  readonly status?: ChildStatus;
  readonly output?: { ref: string };
  readonly error?: Failure;
  readonly usage?: readonly SourceUsage[];
  // The seq of its `child.spawned`: the view is keyed, and keys carry no
  // order, so a reader that wants the children in the order spawned sorts
  // by this (`spawnOrder`).
  readonly spawnedSeq: number;
}

export type ChildrenView = Readonly<Record<RunId, ChildView>>;

export const children: Reducer<ChildrenView, Writable<ChildrenView>> = {
  init: keyed,
  copy: keyed,
  step: (cell, event) => {
    switch (event.kind) {
      case "child.spawned":
        cell.edit()[event.data.childRunId] = {
          ...event.data,
          cancelRequested: false,
          spawnedSeq: event.seq,
        };
        break;
      case "child.cancelRequested": {
        const child = cell.view[event.data.childRunId];
        if (!child) return;
        const { cancelInput, ...rest } = child;
        const { input } = event.data;
        // A cancel outdoes an input, and the first input stands.
        const isAsked = child.cancelRequested && !cancelInput;
        if (isAsked || (cancelInput && input)) return;
        cell.edit()[child.childRunId] = {
          ...rest,
          cancelRequested: true,
          ...(input ? { cancelInput: input } : {}),
        };
        break;
      }
      case "input.childEnded": {
        const child = cell.view[event.data.childRunId];
        if (!child) return;
        const { status, output, error, usage } = event.data.end;
        cell.edit()[child.childRunId] = {
          ...child,
          status,
          ...(output ? { output } : {}),
          ...(error ? { error } : {}),
          ...(usage ? { usage } : {}),
        };
        break;
      }
    }
  },
};

// The `to` of a message to the run's parent; any other names a child.
export const TO_PARENT = "parent";

// A message the run sent its parent or a child, as its node owes it until
// the receiver's log holds an input of its id.
export interface SentMessage {
  readonly messageId: string;
  readonly to: RunId;
  readonly message: InboundMessage;
}

export type MessagesView = readonly SentMessage[];

// Every message sent stays listed, in the order sent: only the receiver's
// log says whether it arrived.
export const messages: Reducer<MessagesView, SentMessage[]> = {
  init: () => [],
  copy: list,
  step: (cell, event) => {
    if (event.kind === "message.sent") cell.edit().push(event.data);
  },
};

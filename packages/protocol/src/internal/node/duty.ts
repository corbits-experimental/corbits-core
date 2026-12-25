import { handOff } from "../blobs/bytes.ts";
import { instantMs } from "../clock.ts";
import type { NewInput } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import type { Blobs } from "../ports/blobs.ts";
import { TO_PARENT } from "../projections/children.ts";
import type { RunState } from "../projections/run-state.ts";
import type { StartDuty } from "./start.ts";
import { isTerminal } from "../projections/terminal.ts";
import { timerInput } from "../transition/timer.ts";

// An input a node owes a run. With `notBefore` the inbox holds it back
// until then; with `replaces`, an earlier push of the same
// input id is taken back first, since the inbox keeps the first of two.
export interface PushDuty {
  runId: RunId;
  input: NewInput;
  notBefore?: string;
  replaces?: true;
}

// An input a node takes back from a run's inbox before anyone pulls it.
export interface AckDuty {
  runId: RunId;
  inputId: string;
}

// What a run's state owes: runs to start, inputs to push, inputs to take
// back.
export interface NodeDuties {
  start: StartDuty[];
  push: PushDuty[];
  ack: AckDuty[];
}

// The run's own timed inputs while it is live: the firing of every timer it
// holds unfired, at its time, replacing a firing queued for an earlier time
// of a timer set again (§3.2).
export function timedDuties(run: RunState, runId: RunId): PushDuty[] {
  if (isTerminal(run)) return [];
  return run.timers.flatMap(({ timerId, at, fired }) =>
    fired
      ? []
      : [{ runId, input: timerInput(timerId), notBefore: at, replaces: true }],
  );
}

// What a node pushes of the inputs a run is owed, and when it must look
// again. With no `now`, a node whose inbox holds timed
// inputs back: every input, each `notBefore` kept. Given `now`, a node of
// one process on its own clock: the inputs due by then, pushed as due, and
// `nextAt`, the earliest `notBefore` of those left for a later call.
export interface PushPlan {
  readonly push: readonly PushDuty[];
  readonly nextAt?: string;
}

export function pushPlan(
  owed: readonly PushDuty[],
  now: number | undefined,
): PushPlan {
  if (now === undefined) return { push: owed };
  const push: PushDuty[] = [];
  let nextAt: string | undefined;
  for (const duty of owed) {
    const { notBefore, ...due } = duty;
    if (notBefore === undefined || instantMs(notBefore) <= now) push.push(due);
    else if (nextAt === undefined || instantMs(notBefore) < instantMs(nextAt))
      nextAt = notBefore;
  }
  return nextAt === undefined ? { push } : { push, nextAt };
}

// The firings an ended run no longer waits on, taken back from its inbox:
// one queued for a timer it left unfired would otherwise wait there for an
// executor with nothing to do (§3.2).
export function takenBack(run: RunState, runId: RunId): AckDuty[] {
  if (!isTerminal(run)) return [];
  return run.timers.flatMap(({ timerId, fired }) =>
    fired ? [] : [{ runId, inputId: timerInput(timerId).data.inputId }],
  );
}

// The messages `sender` owes `receiver`, in the order sent, `to` how the
// sender names it: each as an input under the message's own id, from the
// sender's run and on behalf of whoever it runs for. One the receiver
// already holds is left out.
function messageDuties(
  sender: RunState,
  to: string,
  receiver: { readonly runId: RunId; readonly state: RunState },
): PushDuty[] {
  const { runId: fromRunId = "", principal } = sender.status;
  return sender.messages.flatMap((sent) => {
    const inputId = sent.messageId;
    if (sent.to !== to || receiver.state.inputIds.has(inputId)) return [];
    const message = { ...sent.message, fromRunId };
    const data = {
      inputId,
      message,
      ...(principal === undefined ? {} : { principal }),
    };
    return [{ runId: receiver.runId, input: { kind: "input.message", data } }];
  });
}

// What a live parent and its started child owe each other of the messages
// they sent, the child's to it first; an ended child takes none.
export function messagesBetween(
  parent: RunState,
  childRunId: RunId,
  child: RunState,
): PushDuty[] {
  const { runId = "" } = parent.status;
  const up = messageDuties(child, TO_PARENT, { runId, state: parent });
  if (isTerminal(child)) return up;
  const receiver = { runId: childRunId, state: child };
  return [...up, ...messageDuties(parent, childRunId, receiver)];
}

// A child's end brings copies of the bytes its output names to its parent,
// under names of the parent's, and so does a run's message to the run it is
// for; any other input brings none.
export function handOffInput(
  blobs: Pick<Blobs, "get" | "put"> | undefined,
  to: RunId,
  input: NewInput,
  signal?: AbortSignal,
): Promise<NewInput> {
  const from =
    input.kind === "input.childEnded"
      ? input.data.childRunId
      : input.kind === "input.message"
        ? input.data.message.fromRunId
        : undefined;
  if (from === undefined) return Promise.resolve(input);
  return handOff(blobs, from, to, input, signal);
}

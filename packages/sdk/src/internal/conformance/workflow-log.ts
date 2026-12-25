import {
  parseEvent,
  type Cause,
  type Command,
  type Event,
  type IntentEvent,
} from "@corbits-experimental/core-protocol";

// How a workflow row writes a log (schemas/workflow-decide.schema.json): each
// event its `kind`, `data` and `causationId`, the rest of its envelope filled
// by one convention from the row's `clock`, unless the event writes it: seq
// its position from 1, id `e<seq>`, at `clock` plus seq seconds, run
// `run-1`, actor executor `exec` under lease 1.

export const RUN_ID = "run-1";
const ACTOR = { executorId: "exec", lease: 1 } as const;

export function envelope(clock: string, seq: number): Record<string, unknown> {
  const at = new Date(Date.parse(clock) + seq * 1000).toISOString();
  return { v: 1, runId: RUN_ID, seq, id: `e${String(seq)}`, at, actor: ACTOR };
}

// The next event of a log, its envelope filled out, read as a store would
// read it.
export function next(
  clock: string,
  log: readonly Event[],
  draft: object,
): Event {
  const parsed = parseEvent({ ...envelope(clock, log.length + 1), ...draft });
  if (!parsed.ok) throw new Error(parsed.issues.join("; "));
  return parsed.value;
}

// The log a row writes, each event filled out and none judged: a row may give
// a log that has lost something, to say what is read of it.
export function filled(clock: string, written: readonly object[]): Event[] {
  return written.map(
    (event, index) => ({ ...envelope(clock, index + 1), ...event }) as Event,
  );
}

// What a decision is written as under the event it answers. An intent is no
// answer to an event, so it names none.
export function decided(command: Command, causationId: string): object {
  const event = recorded(command);
  const { kind } = event as { kind: string };
  return kind.startsWith("intent.") ? event : { ...event, causationId };
}

// A cause as a row writes it: `started` with its time, or an input or
// outcome by the seq of its event in the log; an outcome's intent is the
// intent of the log that carries its intentId.
export type CauseGiven =
  | { readonly type: "started"; readonly at: string }
  | { readonly type: "input" | "outcome"; readonly seq: number };

function intentOf(log: readonly Event[], intentId: unknown): IntentEvent {
  const intent = log.find(
    (one): one is IntentEvent =>
      one.kind.startsWith("intent.") &&
      (one as IntentEvent).data.intentId === intentId,
  );
  if (intent === undefined) throw new Error(`no intent ${String(intentId)}`);
  return intent;
}

export function causeOf(log: readonly Event[], given: CauseGiven): Cause {
  if (given.type === "started") return given;
  const event = log[given.seq - 1];
  if (event === undefined) throw new Error(`no event ${String(given.seq)}`);
  if (given.type === "input") return { type: "input", event } as Cause;
  const { intentId } = event.data as { intentId?: string };
  return { type: "outcome", event, intent: intentOf(log, intentId) } as Cause;
}

export interface OutcomeGiven {
  readonly intentId: string;
  readonly result: unknown;
}

// The outcome a feed gives, as the event it is, and the intent it answers.
export function outcomeOf(
  log: readonly Event[],
  { intentId, result }: OutcomeGiven,
): { intent: IntentEvent; draft: object } {
  const intent = intentOf(log, intentId);
  const kind = intent.kind.replace("intent.", "outcome.");
  const data = { intentId, result };
  return { intent, draft: { kind, data, causationId: intent.id } };
}

// The event a command puts in the log, as an executor writes it.
export function recorded(command: Command): object {
  switch (command.type) {
    case "append":
      return command.event;
    case "module": {
      const { kind, data, intentId, key } = command;
      if (!kind.startsWith("intent.")) return { kind, data: { data } };
      return { kind, data: { intentId, input: data, ...(key ? { key } : {}) } };
    }
    case "issue": {
      const { port, op, input, intentId } = command;
      return { kind: `intent.${port}.${op}`, data: { intentId, input } };
    }
    case "complete": {
      const { output } = command;
      return { kind: "run.completed", data: output ? { output } : {} };
    }
    case "fail":
      return { kind: "run.failed", data: { error: command.error } };
  }
}

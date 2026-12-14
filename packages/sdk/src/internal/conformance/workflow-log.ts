import type {
  Cause,
  Event,
  IntentEvent,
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

// The log a row writes, each event filled out.
export function filled(clock: string, written: readonly object[]): Event[] {
  return written.map(
    (event, index) => ({ ...envelope(clock, index + 1), ...event }) as Event,
  );
}

// A cause as a row writes it: `started` with its time, or an input or
// outcome by the seq of its event in the log; an outcome's intent is the
// intent of the log that carries its intentId.
export type CauseGiven =
  | { readonly type: "started"; readonly at: string }
  | { readonly type: "input" | "outcome"; readonly seq: number };

function intentOf(log: readonly Event[], event: Event): IntentEvent {
  const { intentId } = event.data as { intentId?: string };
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
  return { type: "outcome", event, intent: intentOf(log, event) } as Cause;
}

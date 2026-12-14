import {
  runState,
  type Cause,
  type Command,
  type DecisionDraft,
  type DrivenPortName,
  type Event,
  type IntentEvent,
  type NewInput,
  type OpName,
  type OutcomeEvent,
  type PortIssued,
  type PortResult,
  type RecordedOutput,
  type RunState,
  validateTransition,
} from "@corbits-experimental/core-protocol";

export const RUN = "run-1";

export const append = (event: DecisionDraft): Command => ({
  type: "append",
  event,
});
const T0 = Date.parse("2026-11-24T10:00:00.000Z");

export function at(seq: number): string {
  return new Date(T0 + seq * 1000).toISOString();
}

// The `started` cause of a log begun with `started`, at its `run.started`.
export const STARTED: Cause = { type: "started", at: at(1) };

// A hand-written log: each helper appends one event with the next seq and a
// time of one second per seq, so expected commands can name both.
export class Log {
  readonly events: Event[] = [];
  private lastCause: unknown;

  private envelope(): Record<string, unknown> {
    const seq = this.events.length + 1;
    return {
      v: 1,
      runId: RUN,
      seq,
      id: `e${String(seq)}`,
      at: at(seq),
      actor: {
        executorId: "exec",
        lease: 1,
      },
    };
  }

  private push<E extends Event>(event: Record<string, unknown>): E {
    const full = { ...this.envelope(), ...event } as E;
    // Every hand-written and every decided event must be a legal transition,
    // so the expected commands are ones the executor would accept.
    const legal = validateTransition(this.state(), full);
    if (!legal.ok) throw new Error(`${full.kind}: ${legal.error.message}`);
    this.events.push(full);
    return full;
  }

  // The node's run.started (1) and the executor's director.resolved (2).
  started(payload: unknown, directorRef = "director", type = "manual"): this {
    const started = this.push({
      kind: "run.started",
      data: { directorRef, trigger: { type, payload } },
    });
    this.push({
      kind: "director.resolved",
      data: { directorRef, directorHash: "h" },
      causationId: started.id,
    });
    this.lastCause = started.id;
    return this;
  }

  // Names the latest cause, as the executor would for a decision made on it.
  decision(draft: DecisionDraft): this {
    this.push({ ...draft, causationId: this.lastCause });
    return this;
  }

  input(input: NewInput): Event {
    const event = this.push(input);
    this.lastCause = event.id;
    return event;
  }

  intent<P extends DrivenPortName, O extends OpName<P>>(
    port: P,
    op: O,
    input: PortIssued<P, O>,
    intentId: string,
  ): IntentEvent {
    return this.push({
      kind: `intent.${port}.${op}`,
      data: { intentId, input },
    });
  }

  outcome<P extends DrivenPortName, O extends OpName<P>>(
    intent: IntentEvent,
    result: PortResult<RecordedOutput<P, O>>,
  ): Cause {
    const event = this.push<OutcomeEvent>({
      kind: intent.kind.replace("intent.", "outcome."),
      causationId: intent.id,
      data: { intentId: intent.data.intentId, result },
    });
    this.lastCause = event.id;
    return { type: "outcome", event, intent };
  }

  cause(input: NewInput): Cause {
    const event = this.input(input);
    return { type: "input", event } as Cause;
  }

  get head(): number {
    return this.events.length;
  }

  state(): RunState {
    return runState.fold(this.events);
  }
}

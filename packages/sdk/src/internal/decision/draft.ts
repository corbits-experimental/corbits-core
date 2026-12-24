import {
  applyDecision,
  type Cause,
  type Command,
  type DecisionDraft,
  type DrivenPortName,
  type Failure,
  type GateAnswer,
  type GateId,
  type GateView,
  type OpName,
  type PortIssued,
  type ResultContent,
  type RunState,
  type StepId,
  type ToolCall,
  type Turn,
} from "@corbits-experimental/core-protocol";
import { safeId } from "../definition/ids.ts";

export interface RetryPolicy {
  // Total attempts, the first included.
  readonly attempts: number;
  // The wait before the first retry; it doubles for each one after.
  readonly backoffMs: number;
}

// The longest a retry waits.
const DAY_MS = 86_400_000;

// Collects one decide's commands and folds each appended decision into a
// working copy of the state, so later rules in the same decide see what
// earlier ones decided (a tool result just appended counts as answered).
export class Draft {
  state: RunState;
  readonly commands: Command[] = [];
  readonly head: number;
  readonly at: string;
  readonly cause: Cause;
  // A parked workflow's: what comes is booked, and nothing begins.
  held = false;

  constructor(state: RunState, cause: Cause) {
    this.state = state;
    this.cause = cause;
    this.head = state.head;
    // When the decision is due: the time of its cause, so a replayed decide
    // stamps turns and timers exactly as the first one did.
    this.at = cause.type === "started" ? cause.at : cause.event.at;
  }

  get now(): number {
    const parsed = Date.parse(this.at);
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  // A run being decided on has started, so its id is always set.
  get runId(): string {
    return this.state.status.runId ?? "";
  }

  append(event: DecisionDraft): void {
    this.commands.push({ type: "append", event });
    this.state = applyDecision(this.state, event, this.at);
  }

  turn(turn: Turn): void {
    this.append({ kind: "turn.appended", data: { turn } });
  }

  timer(timerId: string, at: string): void {
    this.append({ kind: "timer.set", data: { timerId, at } });
  }

  // Only a timer still pending is cleared: one that fired, or was never
  // set, has nothing left to stop.
  clearTimer(timerId: string): void {
    const pending = this.state.timers.some(
      (timer) => timer.timerId === timerId && !timer.fired,
    );
    if (pending) this.append({ kind: "timer.cleared", data: { timerId } });
  }

  // A gate holds an agent's call, a workflow's step or an agent's next
  // request until a person answers.
  gate(
    gateId: string,
    type: "answer" | "approval",
    holds: {
      call?: ToolCall;
      stepId?: StepId;
      reason?: string;
      expiresAt?: string;
      parked?: NonNullable<GateView["parked"]>;
    },
    request?: unknown,
  ): void {
    this.append({
      kind: "gate.opened",
      data: {
        gateId: safeId(gateId),
        type,
        ...holds,
        ...(request === undefined ? {} : { request }),
      },
    });
  }

  // The open gate an answer names, now cleared; none for a stale answer.
  clear(gateId: GateId): GateView | undefined {
    const gate = this.state.gates.find((g) => g.gateId === gateId);
    if (gate) this.append({ kind: "gate.cleared", data: { gateId } });
    return gate;
  }

  // When the retry after `failures` failures is due: `backoffMs`, doubled
  // for each failure before the last, or `atLeastMs` (a Failure's
  // `retryAfterMs`, a day at most) when that is longer, and never more than
  // a day out, so the doubling never runs past what a timestamp holds.
  retryAt(policy: RetryPolicy, failures: number, atLeastMs = 0): string {
    const backoff = policy.backoffMs * 2 ** (failures - 1);
    const wait = Math.min(Math.max(backoff, atLeastMs), DAY_MS);
    return new Date(this.now + wait).toISOString();
  }

  issue<P extends DrivenPortName, O extends OpName<P>>(
    port: P,
    op: O,
    input: PortIssued<P, O>,
    intentId: string,
  ): void {
    // TypeScript cannot tie a generic port and op to one member of the
    // union; the signature already has.
    this.commands.push({
      type: "issue",
      port,
      op,
      input,
      intentId: safeId(intentId),
    } as Extract<Command, { type: "issue" }>);
  }

  // A module's command, built by its handle.
  module(command: Command): void {
    this.commands.push(command);
  }

  complete(output?: { ref: string }): void {
    this.commands.push(
      output ? { type: "complete", output } : { type: "complete" },
    );
  }

  fail(error: Failure): void {
    this.commands.push({ type: "fail", error });
  }

  // The run's end is decided: nothing more is issued.
  get ended(): boolean {
    return this.commands.some(
      (c) => c.type === "complete" || c.type === "fail",
    );
  }

  // An empty list is a wait: nothing to do until the next cause.
  done(): Command[] {
    return this.commands;
  }
}

// An answer gate's result is the answer's content, for an agent's tool call
// and a workflow's action alike; an answer with none gives its reason.
export function answerContent(answer: GateAnswer): ResultContent {
  return answer.content ?? answer.reason ?? "";
}

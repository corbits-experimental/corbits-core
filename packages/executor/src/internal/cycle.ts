import {
  isTerminal,
  isUnrecorded,
  type AnyIntentEvent,
  type Cause,
  type EventId,
  type InputEvent,
  type ModuleInputEvent,
  type ExecutorOptions,
  type RunOutcome,
  type RunResult,
  type RunState,
  decideSafely,
  isIdempotent,
  resolvedDraft,
} from "@corbits-experimental/core-protocol";
import { elapsedMs } from "./ambient.ts";
import { isRejection, type Batch, type Draft, type Pulled } from "./batch.ts";
import { applyCommands, stageInput } from "./commands.ts";
import {
  abortedOutcome,
  callPort,
  interrupted,
  isStop,
  sidecarStops,
  type CallDeps,
  unrecordable,
} from "./dispatch.ts";
import { ackInputs, pullInputs, Rest, type Linger } from "./inbox.ts";
import type { HeldLease } from "./lease.ts";
import type { RunLog } from "./run-log.ts";
import { repeat, sequence } from "./sequence.ts";

export interface CycleDeps extends CallDeps {
  readonly ports: ExecutorOptions["ports"];
  readonly log: RunLog;
  readonly lease: HeldLease;
  readonly ids: () => string;
  readonly linger: Linger;
}

interface Settled {
  readonly intent: AnyIntentEvent;
  readonly outcome: Draft;
}

type Step = RunOutcome | "continue";

// One run driven to quiescence. Beyond the folded log it
// holds only what is in motion: calls started, outcomes not yet appended.
export class Cycle {
  private readonly pending = new Set<string>();
  private readonly settled: Settled[] = [];
  private readonly abortCalls = new AbortController();
  private readonly calls: AbortSignal;
  private wakeUp = new AbortController();
  private readonly rest: Rest;

  constructor(private readonly deps: CycleDeps) {
    this.calls = AbortSignal.any([deps.lease.halt, this.abortCalls.signal]);
    this.rest = new Rest(deps.linger, elapsedMs);
    deps.lease.halt.addEventListener("abort", () => {
      this.wakeUp.abort();
    });
  }

  private get state(): RunState {
    return this.deps.log.state;
  }

  private get halted(): boolean {
    return this.deps.lease.halt.aborted;
  }

  async run(): Promise<RunResult> {
    // What a previous holder left in flight, before open() adds to it.
    const inFlight = this.state.inFlight;
    try {
      if (!(await this.open())) return this.result("lost");
      if (!(await this.recover(inFlight))) return this.result("lost");
      return this.result(await repeat(() => this.step()));
    } finally {
      // A cycle that throws leaves no call running whose outcome it will
      // never append.
      this.abortCalls.abort();
    }
  }

  // A node starts a run by appending run.started alone,
  // so the first executor to hold a log at head 1 owes it the started
  // decision; so is any open run whose ref nothing resolves, before
  // recovery calls a port for a director that is not there (§5.1 step 4).
  private open(): Promise<boolean> {
    const { head, status } = this.state;
    const owed = head === 1 || this.deps.director === undefined;
    if (!owed || isTerminal(this.state) || status.startedId === undefined) {
      return Promise.resolve(true);
    }
    const batch = this.deps.log.begin();
    const started = { type: "started", at: status.startedAt ?? "" } as const;
    this.decide(batch, started, status.startedId);
    return this.commit(batch);
  }

  private result(status: RunOutcome): RunResult {
    return { status, head: this.state.head };
  }

  private async step(): Promise<Step> {
    if (this.halted) return "lost";
    const next = this.settled.shift();
    if (next) {
      const appended = await this.appendOutcome(next.intent, next.outcome);
      return appended ? "continue" : "lost";
    }
    if (isTerminal(this.state) && this.pending.size > 0) {
      return this.waitForCalls();
    }
    return this.inputs();
  }

  private async waitForCalls(): Promise<Step> {
    // A fresh signal: an old one may already have fired, and an aborted
    // signal never dispatches "abort" again.
    this.wakeUp = new AbortController();
    const { signal } = this.wakeUp;
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    return "continue";
  }

  // Nothing is decided once the run has ended: what follows its terminal
  // event is recorded only. A decision is led by the director deciding it
  // when the log last names another (§3.1). A cancel is decided once, keeps
  // only the decisions it appends (cancel wins) and ends the run's batch.
  private decide(batch: Batch, cause: Cause, causationId: EventId): void {
    if (isTerminal(batch.state)) return;
    this.decideOn(batch, cause, causationId);
    if (!isTerminal(batch.state)) return;
    for (const stop of sidecarStops(batch.state)) batch.must(stop);
  }

  private decideOn(batch: Batch, cause: Cause, causationId: EventId): void {
    const { director } = this.deps;
    const resolved = resolvedDraft(batch.state, director, causationId);
    if (resolved) batch.must(resolved);
    if (director === undefined) {
      const { directorRef } = batch.state.status;
      const message = `no director resolves ${String(directorRef)}`;
      const error = { code: "director-not-found", message };
      batch.must({ kind: "run.failed", data: { error }, causationId });
      return;
    }
    const cancel =
      cause.type === "input" && cause.event.kind === "input.cancel";
    const decided = decideSafely(director, batch.state, cause);
    // A cancel keeps only the decisions it appends, and wins even over a
    // director that threw deciding it.
    const failure = Array.isArray(decided)
      ? applyCommands(
          batch,
          cancel ? decided.filter((c) => c.type === "append") : decided,
          { ids: this.deps.ids, causationId, director },
        )
      : decided;
    if (cancel) {
      batch.must({ kind: "run.cancelled", data: {}, causationId });
    } else if (failure) {
      const data = { error: failure };
      batch.must({ kind: "run.failed", data, causationId });
    }
  }

  private async commit(batch: Batch): Promise<boolean> {
    if (!(await this.deps.log.commit(batch))) {
      // One whose append its stop aborted is still this executor's to
      // release: only the store's refusal loses it.
      if (!this.halted) this.deps.lease.lose();
      return false;
    }
    // An ended run issues nothing more: what is still in flight is aborted
    // and its outcome recorded after the terminal event.
    if (isTerminal(this.state)) this.abortCalls.abort();
    for (const { intent, state } of batch.intents())
      this.dispatch(intent, state);
    return true;
  }

  // Starts the call for an intent just appended, hydrated from the run's
  // state as of the intent. Calls run concurrently; their outcomes are
  // appended in completion order.
  private dispatch(intent: AnyIntentEvent, state: RunState): void {
    this.pending.add(intent.data.intentId);
    // The run's end aborts every call but a stop, which it asks for.
    const signal = isStop(intent) ? this.deps.lease.halt : this.calls;
    void callPort(this.deps, { intent, state }, signal).then((outcome) => {
      this.settled.push({ intent, outcome });
      this.wakeUp.abort();
    });
  }

  private appendOutcome(
    intent: AnyIntentEvent,
    outcome: Draft,
  ): Promise<boolean> {
    this.pending.delete(intent.data.intentId);
    if (this.halted) return Promise.resolve(false);
    const batch = this.deps.log.begin();
    let added = batch.add(outcome);
    if (isRejection(added) && added.reason === "malformed") {
      added = batch.must(unrecordable(intent, added));
    } else if (isRejection(added)) {
      throw new Error(`${outcome.kind} rejected: ${added.message}`);
    }
    // An outcome of a module's op answers that module's intent.
    const cause = { type: "outcome", event: added, intent } as Cause;
    this.decide(batch, cause, added.id);
    return this.commit(batch);
  }

  // An in-flight intent in the log has lost its call.
  // Idempotent ones are called again and the rest recorded interrupted, each
  // decided on as a live outcome; once the run has ended only a stop is
  // called again, the rest recorded aborted as their executor would have.
  // Whether it has ended is read per intent, since a recovered outcome may
  // end it.
  private recover(inFlight: readonly AnyIntentEvent[]): Promise<boolean> {
    return sequence(inFlight, async (intent) => {
      const ended = isTerminal(this.state);
      let outcome: Draft;
      if (ended && !isStop(intent)) outcome = abortedOutcome(intent);
      else if (isIdempotent(this.deps.director, intent.kind)) {
        const signal = ended ? this.deps.lease.halt : this.calls;
        // An idempotent op reads nothing a later event changes, so the
        // state now hydrates it as the state at the intent would.
        const state = this.state;
        outcome = await callPort(this.deps, { intent, state }, signal);
      } else outcome = interrupted(intent);
      return this.appendOutcome(intent, outcome);
    });
  }

  // While calls are in flight the pull waits for a push, and a settling
  // call wakes it; with nothing in flight an empty inbox means idle once its
  // linger is spent, or done once the run ended and the queue is recorded.
  private async inputs(): Promise<Step> {
    const waiting = this.pending.size > 0;
    if (waiting) this.wakeUp = new AbortController();
    const wake = waiting ? this.wakeUp.signal : undefined;
    const rest = this.rest.next(waiting || isTerminal(this.state));
    const inputs = await pullInputs(this.deps, wake, rest);
    if (inputs === "lost") return "lost";
    const acked: string[] = [];
    const kept = await sequence(inputs, (input) =>
      this.takeInput(input, acked),
    );
    if (!kept || !(await ackInputs(this.deps, acked))) return "lost";
    if (inputs.length > 0 || waiting) this.rest.reset();
    else if (rest === 0) return isTerminal(this.state) ? "done" : "idle";
    return "continue";
  }

  private async takeInput(pulled: Pulled, acked: string[]): Promise<boolean> {
    const { inputId } = pulled.input.data;
    if (isUnrecorded(this.state, pulled.input)) {
      acked.push(inputId);
      return true;
    }
    // Once the run has ended an input is recorded refused, so every input
    // a node took has a record; nothing decides on it.
    const batch = this.deps.log.begin();
    const event = stageInput(batch, this.deps.director, pulled);
    if (event) {
      const cause = { type: "input", event: unsigned(event) } as Cause;
      this.decide(batch, cause, event.id);
    }
    if (!(await this.commit(batch))) return false;
    acked.push(inputId);
    return true;
  }
}

// A director decides on an input without the signatures beside its `principal`
//: they are for a reader to check against the log, and
// kilobytes of proof have no place in what a director hands its model.
function unsigned(
  event: InputEvent | ModuleInputEvent,
): InputEvent | ModuleInputEvent {
  if (event.kind === "input.answer") {
    const { sigs: _sigs, ...answer } = event.data.answer;
    return { ...event, data: { ...event.data, answer } };
  }
  if (!("sigs" in event.data)) return event;
  const { sigs: _sigs, ...data } = event.data;
  return { ...event, data } as InputEvent | ModuleInputEvent;
}

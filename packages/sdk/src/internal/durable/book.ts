import {
  applyDecision,
  parentOf,
  refValue,
  type Cause,
  type Command,
  type DecisionDraft,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { isOpen } from "../decision/views.ts";
import { childRunId } from "../definition/ids.ts";
import { fail, give, type Gave } from "./answers.ts";
import { lackOf, type Lack, type Parts } from "./carried.ts";
import { isSame, isSameUndo } from "./changed.ts";
import {
  parkedAt,
  undoOf,
  undoneBy,
  type Asked,
  type DurableState,
} from "./format.ts";
import { durableState } from "./noted.ts";
import { begun, inOrder, recordOf } from "./records.ts";

// The book of a run's steps in one decision: the state its log folds to,
// and what the decision writes, which the state follows at once. Nothing in
// it depends on what the function now is.
export class Book {
  readonly commands: Command[] = [];
  d: DurableState;
  // The function's steps in the order begun, and those that settled for good
  // in this decision, in the order they did.
  readonly steps: string[];
  readonly settled: string[] = [];
  // The steps begun whose answer was there already, in the order begun.
  readonly ready: string[] = [];
  // The steps not settled. The view is not asked again at every wait.
  private readonly working: Set<string>;

  constructor(
    public state: RunState,
    readonly cause: Cause,
    // What the function's code carries beside it.
    private readonly parts: Parts = {},
  ) {
    this.d = durableState(state);
    this.steps = begun(state).map(({ id }) => id);
    this.working = new Set(
      Object.values(state.steps)
        .filter((view) => isOpen(view))
        .map((view) => view.stepId as string),
    );
  }

  get now(): string {
    return this.cause.type === "started" ? this.cause.at : this.cause.event.at;
  }

  get runId(): string {
    return this.state.status.runId ?? "";
  }

  // What the function is given. A child is given what its parent gave it, not
  // the wrapper its node starts it with.
  get input(): unknown {
    const parent = parentOf(this.state);
    if (parent !== undefined) return refValue(parent.input);
    return this.state.status.trigger?.payload;
  }

  // The function is over: it failed, was stopped or was denied.
  get isEnded(): boolean {
    return this.d.ended.length > 0;
  }

  // The gate a parked run waits at.
  get parkedAt(): string | undefined {
    return parkedAt(this.state, this.d);
  }

  append(kind: DecisionDraft["kind"], data: object): void {
    const event = { kind, data } as DecisionDraft;
    this.commands.push({ type: "append", event });
    this.state = applyDecision(this.state, event, this.now);
    const { stepId } = data as { stepId?: string };
    if (stepId === undefined) return;
    if (isOpen(this.state.steps[stepId])) this.working.add(stepId);
    else this.working.delete(stepId);
  }

  // Has a port or a module called, as the event `kind` will say. The state
  // holds the call as in flight at once: a step let go in the decision that
  // began it is still answered.
  issue(command: Command, kind: string, data: object): void {
    this.commands.push(command);
    const event = { kind, data } as never;
    this.state = applyDecision(this.state, event, this.now);
  }

  note(
    name: "kept" | "doubted" | "late" | "parked" | "ended",
    data: object,
  ): void {
    this.commands.push({ type: "module", kind: `durable:${name}`, data });
    this.d = { ...this.d, [name]: [...this.d[name], data] };
  }

  // What a step asks for: nothing, where its record cannot be read.
  record(step: string): Asked {
    return (recordOf(this.state.steps[step] ?? {}) ?? {}) as Asked;
  }

  // Why the code that has the run cannot make what a step or its undo asks
  // for, where it cannot.
  lacks(asked: Asked): Lack | undefined {
    return lackOf(this.state, this.parts, asked);
  }

  // Whether the log holds the step `id` as this very one: then it goes on by
  // the log, whatever the code lacks by now. The undo is held against the
  // record's where it is what lacks, since the step alone may have been asked
  // for a second time without it.
  holds(id: string, asked: Asked): boolean {
    const view = this.state.steps[id];
    if (view === undefined) return false;
    const held = this.record(id);
    const undo = undoOf(asked);
    if (!isSame(held, asked)) return false;
    return (
      undo === undefined ||
      this.lacks(undo) === undefined ||
      isSameUndo(undoOf(held), undo)
    );
  }

  answer(step: string): Gave | undefined {
    const view = this.state.steps[step];
    if (view?.phase === "completed") return give(refValue(view.output));
    if (view?.phase === "failed" && view.error) return fail(view.error);
    return undefined;
  }

  isOpen(step: string): boolean {
    return this.working.has(step);
  }

  // The steps not settled.
  open(): string[] {
    return inOrder(this.state, [...this.working]);
  }

  // The first step at work on an attempt that `is` holds for.
  running(is: (id: string, attempt: number) => boolean): string | undefined {
    return this.open().find((id) => {
      const { phase, attempt } = this.state.steps[id]!;
      return phase === "running" && is(id, attempt);
    });
  }

  // The `undo` steps at work that await the undo of `step`, or of any.
  awaiting(step?: string): string[] {
    const all = [...this.working].filter((id) => {
      if (this.state.steps[id]!.phase !== "running") return false;
      const awaited = undoneBy(this.record(id));
      return awaited !== undefined && (step === undefined || awaited === step);
    });
    return inOrder(this.state, all);
  }

  childId(step: string, attempt: number): string {
    return childRunId(this.runId, step, attempt);
  }

  setTimer(timerId: string, ms: number): string {
    const at = new Date(Date.parse(this.now) + ms).toISOString();
    this.append("timer.set", { timerId, at });
    return at;
  }

  clearTimer(timerId: string): void {
    const isSet = this.state.timers.some(
      (t) => t.timerId === timerId && !t.fired,
    );
    if (isSet) this.append("timer.cleared", { timerId });
  }
}

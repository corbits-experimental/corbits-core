import {
  UNSERVED_CODES,
  jcs,
  type Failure,
  type RunState,
} from "@corbits-experimental/core-protocol";
import type { Gave } from "./answers.ts";
import type { Book } from "./book.ts";
import { Changed, isSame } from "./changed.ts";
import { Flow } from "./flow.ts";
import {
  Names,
  undoOf,
  undoneBy,
  type Asked,
  type StepRecord,
  type Undo,
} from "./format.ts";
import type { Flowing, Host } from "./step.ts";
import { letGo } from "./release.ts";
import { begin, settleReady } from "./steps.ts";
import { LetGo, StepFailed, failureOf } from "./thrown.ts";

export type DurableFunction = (flow: Flow, input: never) => Flowing<unknown>;

// Something the function asked for. It has an id once the function has come
// to wait with it still wanted; one let go before that is recorded nowhere.
interface Op {
  readonly at: number;
  readonly name: string;
  readonly asked: Omit<StepRecord, "n">;
  id?: string;
  answer?: Gave;
  dropped?: true;
}

// The error of a function that is over. A code only a node may write is a
// child's here, and an executor would refuse the end that holds it.
const endedBy = (error: Failure): Failure =>
  UNSERVED_CODES.has(error.code ?? "")
    ? { ...error, code: "child-failed" }
    : error;

type Ended = { value: unknown } | { error: Failure };

// The function run from its start against its log, in one decision. It is
// handed the log's settled steps in the order they settled, and until it
// has been handed all it had been before, what it does is checked against
// the log and written nowhere. Kept, it is run on in the next decision.
export class Replay implements Host {
  readonly runId: string;
  readonly answered: number[] = [];
  private ops: Op[] = [];
  private at = new Map<string, Op>();
  // The steps it waits for: begun, and neither answered nor let go.
  private waiting = 0;
  private names = new Names();
  // What the function did since it last waited.
  private began: Op[] = [];
  private dropped: Op[] = [];
  // The steps that had settled when this decision ran the function, still to
  // be handed over, last first; then those that settle as it runs.
  private settled: string[];
  private heard: number;
  // The step last handed.
  private by: string | undefined;
  private isClosing = false;
  private isLive: boolean;
  private flow: Flowing<unknown>;
  // The steps this decision handed over, and those it began or let go.
  private handed: string[] = [];
  private touched: string[] = [];

  constructor(
    private book: Book,
    fn: DurableFunction,
    // The settledSeq of the last step it was handed in an earlier decision.
    private readonly seen: number,
  ) {
    const { state, steps } = book;
    this.runId = book.runId;
    this.isLive = steps.length === 0;
    this.settled = steps
      .map((id) => state.steps[id]!)
      .filter(({ phase }) => phase === "completed" || phase === "failed")
      .toSorted((a, b) => b.settledSeq! - a.settledSeq!)
      .map(({ stepId }) => stepId);
    this.heard = book.settled.length;
    this.flow = fn(new Flow(this), book.input as never);
  }

  // --- what the function asks

  begin(name: string, asked: Asked, undo?: Undo): number {
    if (this.isClosing) throw new LetGo();
    this.checkUndoing(asked, undo);
    const whole = undo ? { ...asked, undo } : asked;
    const lack = this.book.lacks(whole as Asked);
    if (lack && !this.isHeld(name, whole as Asked)) throw new StepFailed(lack);
    const op: Op = { at: this.ops.length, name, asked: whole };
    this.began.push(op);
    this.waiting += 1;
    return this.ops.push(op) - 1;
  }

  // Whether the log holds what is asked for as the step it would be, were
  // the function to wait here: what it began since it last waited comes first.
  private isHeld(name: string, asked: Asked): boolean {
    const names = this.names.copy();
    for (const op of this.began) if (!op.dropped) names.next(op.name);
    return this.book.holds(names.next(name), asked);
  }

  // A step's undo is awaited only once the function no longer waits for the
  // step. It is judged by what the function has done, and so the same way
  // whenever it is run again.
  private checkUndoing(asked: Asked, undo?: Undo): void {
    const step = undoneBy(asked);
    if (step === undefined) return;
    const op = this.at.get(step);
    if (undo !== undefined) throw new TypeError("an undo has no undo");
    if (op === undefined) throw new TypeError(`"${step}" is no step begun`);
    if (!op.dropped && !op.answer) {
      throw new TypeError(`"${step}" is still waited for`);
    }
    if (undoOf(this.book.record(step)) === undefined) {
      throw new TypeError(`"${step}" has no undo`);
    }
  }

  idOf(op: number): string | undefined {
    return this.ops[op]!.id;
  }

  answer(op: number): { value: unknown } | { error: Failure } | undefined {
    const gave = this.ops[op]!.answer;
    if (gave === undefined) return undefined;
    return gave.ok ? { value: gave.value } : { error: gave.error };
  }

  drop(op: number): void {
    const one = this.ops[op]!;
    one.dropped = true;
    this.waiting -= 1;
    if (one.id !== undefined) this.dropped.push(one);
  }

  closing(close: () => void): void {
    const was = this.isClosing;
    this.isClosing = true;
    try {
      close();
    } catch {
      // What its clean-up made of being let go is nobody's to hear.
    } finally {
      this.isClosing = was;
    }
  }

  // --- running it

  run(): Ended | undefined {
    for (;;) {
      const ended = this.poll();
      if (ended && !this.isLive) throw new Changed({ why: "ends" });
      this.flush(ended && "error" in ended ? ended.error.code : undefined);
      if (ended) return ended;
      if (!this.handOver()) return undefined;
    }
  }

  // Runs the function on in a later decision, from where it stands.
  goOn(book: Book): Ended | undefined {
    this.book = book;
    this.settled = [];
    this.heard = 0;
    this.handed = [];
    this.touched = [];
    return this.handOver() ? this.run() : undefined;
  }

  // Whether the log holds what the last decision did as that decision left
  // it: another process may have decided in its place.
  fits(state: RunState): boolean {
    const seqs = this.handed.map((id) => state.steps[id]?.settledSeq ?? 0);
    if (seqs.some((seq, i) => i > 0 && seq < seqs[i - 1]!)) return false;
    return [...this.handed, ...this.touched].every((id) => {
      const held = this.book.state.steps[id]!;
      const view = state.steps[id];
      if (view === undefined || view.attempt !== held.attempt) return false;
      const phase = view.phase === "pending" ? "scheduled" : view.phase;
      return (
        phase === held.phase &&
        view.input?.ref === held.input?.ref &&
        view.output?.ref === held.output?.ref &&
        jcs(view.error ?? null) === jcs(held.error ?? null)
      );
    });
  }

  private poll(): Ended | undefined {
    try {
      const next = this.flow.next();
      if (next.done === true) return { value: next.value };
      if (this.waiting > 0) return undefined;
      const message = "the function waits for something that is no step";
      return { error: { code: "not-a-step", message } };
    } catch (thrown) {
      return { error: endedBy(failureOf(thrown)) };
    }
  }

  // What is still open when the function has returned is let go.
  leave(): void {
    for (const step of this.book.open()) letGo(this.book, step, this.by);
  }

  // The step the function was last handed, which what it lets go lost to.
  get lastHanded(): string | undefined {
    return this.by;
  }

  // What the function did since it last waited: what it let go, then what it
  // began, each in the order begun. Written when it is new, else checked.
  // `stopping` is why the function is over, where it failed.
  private flush(stopping?: string): void {
    const { book } = this;
    for (const { id } of this.dropped
      .splice(0)
      .toSorted((a, b) => a.at - b.at)) {
      if (id === undefined || !book.isOpen(id)) continue;
      if (!this.isLive) throw new Changed({ why: "lets-go", step: id });
      letGo(book, id, this.by, stopping);
      this.touched.push(id);
    }
    for (const op of this.began.splice(0)) {
      if (op.dropped) continue;
      const id = this.name(op);
      if (this.isLive) {
        const n = book.steps.length + 1;
        begin(book, id, { n, ...op.asked } as StepRecord);
        this.touched.push(id);
      } else if (!book.state.steps[id]) {
        throw new Changed({ why: "begins", step: id });
      } else if (!isSame(book.record(id), op.asked as Asked)) {
        throw new Changed({ why: "asks", step: id });
      }
    }
  }

  private name(op: Op): string {
    const id = this.names.next(op.name);
    this.at.set(id, op);
    return (op.id = id);
  }

  // Hands the function the step that settled next, by the log's own order.
  private handOver(): boolean {
    const { book } = this;
    for (;;) {
      const old = this.settled.pop();
      const next = old ?? book.settled[this.heard];
      const isNew =
        old === undefined || book.state.steps[old]!.settledSeq! > this.seen;
      if (isNew && !this.isLive) this.goLive();
      if (next === undefined) {
        if (!settleReady(book)) return false;
        continue;
      }
      if (old === undefined) this.heard += 1;
      const op = this.at.get(next);
      if (op === undefined) throw new Changed({ why: "gone", step: next });
      // It let go of the step, which has settled since.
      if (op.dropped) continue;
      op.answer = book.answer(next)!;
      this.answered.push(op.at);
      this.waiting -= 1;
      this.by = next;
      this.handed.push(next);
      return true;
    }
  }

  // The function stands where it stood: from here on what it does is new.
  // It has begun every step the log holds, and waits for none let go.
  private goLive(): void {
    const { state, steps } = this.book;
    for (const step of steps) {
      const op = this.at.get(step);
      if (op === undefined) throw new Changed({ why: "gone", step });
      const isLetGo = state.steps[step]?.phase === "cancelled";
      if (isLetGo && !op.dropped) throw new Changed({ why: "waits", step });
    }
    this.isLive = true;
  }
}

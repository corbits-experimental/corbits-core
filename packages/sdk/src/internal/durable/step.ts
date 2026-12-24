import type { Failure } from "@corbits-experimental/core-protocol";
import { StepFailed } from "./thrown.ts";
import { checkAsked, checkUndo } from "./refused.ts";
import type { Asked, Retry, Undo } from "./format.ts";

// How a generator of a flow runs: it yields only where it waits, and one
// step alone says which it waits for, so that a group need not run on a
// branch that has nothing to hear.
export type Flowing<T> = Generator<number | void, T, void>;

// What the engine gives a flow: every step is begun, looked at and let go
// through it.
export interface Host {
  readonly runId: string;
  begin(name: string, asked: Asked, undo?: Undo): number;
  answer(op: number): { value: unknown } | { error: Failure } | undefined;
  // The steps handed to the function so far, in that order.
  readonly answered: readonly number[];
  drop(op: number): void;
  // The id of the step, once it is recorded.
  idOf(op: number): string | undefined;
  // Runs what lets a branch go: code of the branch that runs because of it,
  // a `finally` say, begins no step.
  closing(close: () => void): void;
}

export interface Options {
  readonly name?: string;
  readonly retry?: Retry;
  readonly timeoutMs?: number;
  readonly idempotent?: boolean;
  readonly undo?: Step<unknown>;
  // Of an undo alone: the argument that is given its step's output. The
  // argument is left out where the output is not known.
  readonly outputAs?: string;
}

// How often an undo is tried where its author does not say: an engine makes
// up no policy, so the record holds one.
const UNDO_RETRY: Retry = { attempts: 10, backoffMs: 1000 };

// One thing a function waits for: `yield* flow.call("charge", { cents })`.
// It begins when it is first waited for, so one never waited for never
// happens.
export class Step<T> {
  private op: number | undefined;

  constructor(
    private readonly host: Host,
    private readonly named: string,
    readonly asked: Asked,
    private readonly options: Options = {},
  ) {}

  asking(): Asked {
    const { retry, timeoutMs, idempotent } = this.options;
    const asked = {
      ...this.asked,
      ...(retry ? { retry } : {}),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(idempotent ? { idempotent } : {}),
    };
    checkAsked(asked);
    return asked;
  }

  // The step's id in the log, once the function has waited for it.
  get id(): string | undefined {
    return this.op === undefined ? undefined : this.host.idOf(this.op);
  }

  private undoing(): Undo {
    const { outputAs, undo: another } = this.options;
    if (another !== undefined) throw new TypeError("an undo has no undo");
    const undo = {
      retry: UNDO_RETRY,
      ...this.asking(),
      // It may be made twice, whatever its author says of it.
      idempotent: true as const,
      ...(outputAs === undefined ? {} : { outputAs }),
    };
    checkUndo(undo);
    return undo;
  }

  *[Symbol.iterator](): Flowing<T> {
    const { host } = this;
    const { name = this.named, undo, outputAs } = this.options;
    if (outputAs !== undefined) {
      throw new TypeError("only an undo is given a step's output");
    }
    const op = host.begin(name, this.asking(), undo?.undoing());
    this.op = op;
    let answer = host.answer(op);
    try {
      while (answer === undefined) {
        yield op;
        answer = host.answer(op);
      }
    } finally {
      if (answer === undefined) host.drop(op);
    }
    if ("error" in answer) throw new StepFailed(answer.error);
    return answer.value as T;
  }
}

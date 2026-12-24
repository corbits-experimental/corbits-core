import type {
  InputHandle,
  PortOutput,
} from "@corbits-experimental/core-protocol";
import type { AnyOp, Callable, InOf, OutOf } from "../flow/listed.ts";
import type { Duration } from "../json.ts";
import type { Shape } from "../shape.ts";
import type { WorkflowStep } from "../../lower.ts";
import type { Tool } from "../tool.ts";
import type { AnyDirector, Typed } from "../typed.ts";
import type { Logged } from "../wrapped.ts";
import type { Limits, Only, Placed, Shaped, Timed, Where } from "./options.ts";
import type { Computed, GIVES, Put, PutOf, Ref, Step, Whole } from "./ref.ts";

/** A child by its name, which whoever serves it runs: no code of it need be here. */
export interface ByName {
  readonly ref: string | Whole<string>;
  readonly hash?: string;
  readonly refs?: readonly string[];
}
/** A tool's arguments are an object: anything else is given to it as `{ input }`. */
export type Arguments<T> = T extends readonly unknown[]
  ? { readonly input: T }
  : T extends object
    ? T
    : { readonly input: T };
/** What a path reads of a call: a module's op is there as it stands. */
type Read<W> = W extends AnyOp ? OutOf<W> : Logged<OutOf<W>>;
/** `What`, where it takes an `I`. */
export type Takes<I, W, As = I> = [As] extends [InOf<W>]
  ? unknown
  : "this does not take the race's input";
/** A tool's arguments, or the one thing a tool that takes `{ input }` is given. */
type Text<I> = I | (I extends { readonly input: infer T } ? T : never);

/** One that races. */
export interface Racer<out O> {
  readonly [GIVES]: O;
  readonly step: WorkflowStep;
  readonly tool?: Tool;
}
/** What may race: each starts on the race's input. */
export interface Racers<I> {
  call<W extends Tool>(
    what: W & Takes<I, W, Arguments<I>>,
    options?: Limits,
  ): Racer<Logged<OutOf<W>>>;
  run<W extends AnyDirector>(
    child: W & Takes<I, W>,
    options?: Limits,
  ): Racer<OutOf<W>>;
  loop<O>(child: Typed<I, O>, options: Rounds<I, O>): Racer<Looped<I, O>>;
  receive<T>(
    input: InputHandle<T>,
    options?: Timed & { where?: (data: T, of: I) => boolean },
  ): Racer<T>;
  wait(time: Duration): Racer<I>;
}

/** One time round of a loop: what it was given, what it gave, and its number from 1. */
interface Round<I, O> {
  readonly input: I;
  readonly output: O;
  readonly iteration: number;
}
/** `while` says whether to go round again, `carry` what with: what the last gave, unless given. Both only compute. */
export type Rounds<I, O> = {
  while(round: Round<I, O>): boolean;
  readonly maxIterations: number;
} & ([O] extends [I]
  ? { carry?(round: Round<I, O>): I }
  : { carry(round: Round<I, O>): I });
/** What a loop gives: the last time round. */
export interface Looped<I, O> {
  readonly iterations: number;
  readonly input: I;
  readonly output: O;
}
type Ended<W> = {
  [K in keyof W & string]: {
    readonly winner: K;
    readonly output: W[K] extends Racer<infer O> ? O : never;
  };
}[keyof W & string];
type Sent = PortOutput<"messaging", "send">;
type Now<O> = O extends Promise<unknown> ? never : O;
/** What a child gives: what its `output` says here, or what it is known to give. */
type GivenBy<W, O> = O extends { readonly output: Shape<infer T> }
  ? T
  : W extends AnyDirector
    ? OutOf<W>
    : unknown;
type TakenBy<W> = W extends AnyDirector ? InOf<W> : unknown;

type CallOptions = Placed & Limits & Shaped;
type RunOptions = CallOptions & Where;
type EachOptions = Placed &
  Timed & { readonly concurrency?: number; readonly tolerate?: number };
type SendOptions = Placed & Limits & { readonly subject?: string };

export interface Plan<In> {
  readonly input: Ref<In>;
  /** Calls a tool, or a module's op. */
  call<
    W extends Callable,
    const S extends Put<Text<InOf<W>>>,
    const O extends CallOptions = Record<never, never>,
  >(
    id: string,
    what: W,
    input: S,
    options?: O & Only<O, CallOptions>,
  ): Step<Read<W>, S, O>;
  /** Runs an agent or another workflow. */
  run<
    W extends AnyDirector | ByName,
    const S extends Put<TakenBy<W>>,
    const O extends RunOptions = Record<never, never>,
  >(
    id: string,
    child: W,
    input: S,
    options?: O & Only<O, RunOptions>,
  ): Step<GivenBy<W, O>, S, O>;
  /** Runs a child again and again, until `while` says no. */
  loop<
    I,
    Out,
    const S extends Put<I>,
    const O extends Placed & Timed & Where = Record<never, never>,
  >(
    id: string,
    child: Typed<I, Out>,
    input: S,
    options: Rounds<NoInfer<I>, NoInfer<Out>> & O,
  ): Step<Looped<I, Out>, S, O>;
  /** Starts several on one input; the first to settle wins and the others are let go. Branch on `is(race.winner, ..)` and read `gave(race, ..)`. */
  race<
    const S,
    const W extends Readonly<Record<string, Racer<unknown>>>,
    const O extends Placed = Record<never, never>,
  >(
    id: string,
    input: S,
    racers: (r: Racers<PutOf<S>>) => W,
    options?: O & Only<O, Placed>,
  ): Step<Ended<W>, S, O>;
  /** Sends a message through the runtime's messaging port, and gives its receipt. */
  send<const S, const O extends SendOptions = Record<never, never>>(
    id: string,
    to: string,
    message: S,
    options?: O & Only<O, SendOptions>,
  ): Step<Sent, S, O>;
  /** A pure function of what it reads; it runs again whenever the run is read, and may use nothing else. */
  compute<const S, T, const O extends Placed & Shaped = Record<never, never>>(
    id: string,
    input: S,
    fn: (input: PutOf<S>) => Now<T>,
    options?: O & Only<O, Placed & Shaped>,
  ): Step<Computed<T>, S, O>;
  /** Waits for the next input of a module's kind, or the next that `where` takes; `of` is what `where` is asked with. */
  receive<
    T,
    const S = null,
    const O extends Placed & Timed = Record<never, never>,
  >(
    id: string,
    input: InputHandle<T>,
    options?: O & {
      readonly of?: S;
      readonly where?: (data: T, of: PutOf<S>) => boolean;
    },
  ): Step<T, S, O>;
  /** One call of a tool or a module's op, or one run of a child, for each of a list. `tolerate`: how many may fail, each giving `null`. */
  each<
    W extends Tool | AnyOp | AnyDirector,
    const S extends Put<readonly Text<InOf<W>>[]>,
    const O extends EachOptions = Record<never, never>,
  >(
    id: string,
    items: S,
    what: W,
    options?: O & Only<O, EachOptions>,
  ): Step<((W extends Tool ? Read<W> : OutOf<W>) | null)[], S, O>;
  /** Waits so long, or until a time (ISO), and gives `input` on. */
  wait<const S = null, const O extends Placed = Record<never, never>>(
    id: string,
    time: Duration | Whole<string>,
    options?: O & { readonly input?: S },
  ): Step<PutOf<S>, S, O>;
}

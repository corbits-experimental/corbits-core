import type { Type } from "arktype";
import type { Cause, Command } from "../director.ts";
import type { PortResult } from "../events/intents.ts";
import type { NewInput } from "../events/schema.ts";
import type { RunState } from "../projections/run-state.ts";
import type { PortContext } from "../ports/driven.ts";
import {
  defaultReducer,
  eventHandles,
  inputHandles,
  opHandles,
  type InputOptions,
} from "./handles.ts";
import type {
  Module,
  ModuleAdapter,
  ModuleReducer,
  OpDefinition,
} from "./module.ts";
import { check } from "./check.ts";
import { moduleStateOf, type Received } from "./slots.ts";

type Shapes = Readonly<Record<string, Type>>;

// An op: its input and output shapes, and whether a call interrupted by a
// crash may be made again with the same intent id (default false, the safe
// choice: it is recorded `interrupted` instead).
export interface OpSpec {
  readonly input: Type;
  readonly output: Type;
  readonly idempotent?: boolean;
}
type OpSpecs = Readonly<Record<string, OpSpec>>;

type OpIn<O extends OpSpec> = O["input"]["infer"];
type OpOut<O extends OpSpec> = O["output"]["infer"];

// Every event of a module as its reducer reads it, typed by its shapes.
export type ModuleEventOf<
  E extends Shapes,
  O extends OpSpecs,
  I extends Shapes,
> =
  | {
      [K in keyof E & string]: {
        readonly class: "decision";
        readonly name: K;
        readonly version: number;
        readonly data: E[K]["infer"];
      };
    }[keyof E & string]
  | {
      [K in keyof O & string]: {
        readonly class: "intent";
        readonly name: K;
        readonly version: number;
        readonly intentId: string;
        readonly input: OpIn<O[K]>;
      };
    }[keyof O & string]
  | {
      [K in keyof O & string]: {
        readonly class: "outcome";
        readonly name: K;
        readonly version: number;
        readonly intentId: string;
        readonly result: PortResult<OpOut<O[K]>>;
      };
    }[keyof O & string]
  | {
      [K in keyof I & string]: {
        readonly class: "input";
        readonly name: K;
        readonly version: number;
        readonly inputId: string;
        readonly principal?: string;
        readonly data: I[K]["infer"];
      };
    }[keyof I & string];

// A module's state when it gives no reducer: what each of its events,
// inputs and ops recorded, as a list per name, in log order.
export type DefaultState<
  E extends Shapes,
  O extends OpSpecs,
  I extends Shapes,
> = {
  readonly [K in keyof E | keyof I | keyof O]: K extends keyof E
    ? readonly E[K]["infer"][]
    : K extends keyof I
      ? readonly I[K]["infer"][]
      : K extends keyof O
        ? readonly PortResult<OpOut<O[K]>>[]
        : never;
};

export interface ModuleSpec<
  N extends string,
  E extends Shapes,
  O extends OpSpecs,
  I extends Shapes,
  S,
> {
  readonly name: N;
  // A positive integer, 1 unless given. A change to any shape below, or to
  // what the reducer makes of it, is a new version.
  readonly version?: number;
  // The older versions whose events the reducer folds, branching on
  // `event.version`; without them a run written under another version is
  // refused rather than folded wrong.
  readonly reads?: readonly number[];
  readonly events?: E;
  readonly ops?: O;
  readonly inputs?: I;
  // Default: `DefaultState`.
  readonly state?: ModuleReducer<S, ModuleEventOf<E, O, I>>;
}

export interface EventHandle<T> {
  readonly schema: Type;
  readonly kind: string;
  // The command that appends this decision.
  append(data: T): Command;
}

export interface OpHandle<In, Out> extends OpDefinition {
  readonly module: Module;
  readonly name: string;
  readonly kind: string;
  // `<module>@<version>/<op>`, how a director's hash names it.
  readonly ref: string;
  // The command that calls the op, with the intent id given or one the
  // executor mints.
  issue(input: In, intentId?: string): Command;
  // The op's result when `cause` is its outcome, else undefined.
  outcome(cause: Cause): PortResult<Out> | undefined;
  // What the op was called with when `cause` is its outcome, else undefined.
  issued(cause: Cause): In | undefined;
}

// The input and output of an op, from its handle: `OpInput<typeof
// payments.ops.charge>`.
export type OpInput<H> = H extends OpHandle<infer I, infer _O> ? I : never;
export type OpOutput<H> = H extends OpHandle<infer _I, infer O> ? O : never;

export interface InputHandle<T> {
  // The input to push: `{ kind, data: { inputId: "<module>:<id>", data } }`.
  (data: T, options: InputOptions): NewInput;
  readonly module: Module;
  readonly name: string;
  readonly schema: Type;
  readonly kind: string;
  // `<module>@<version>/<input>`, how a director's hash names it.
  readonly ref: string;
  // The input as the run took it when `cause` is this input (its data, its
  // id, who sent it, its seq), else undefined.
  read(cause: Cause): Received<T> | undefined;
}

// What a module's op is called with beside its input: the run, the intent,
// and the call's idempotency key, the director's or else the intent id.
export type ModuleContext = PortContext & { readonly key: string };

// The typed adapter for a module's ops; each may answer at once or later.
export type AdapterOf<O extends OpSpecs> = {
  readonly [K in keyof O]: (
    input: OpIn<O[K]>,
    context: ModuleContext,
    signal: AbortSignal,
  ) => PortResult<OpOut<O[K]>> | Promise<PortResult<OpOut<O[K]>>>;
};

export interface DefinedModule<
  N extends string,
  E extends Shapes,
  O extends OpSpecs,
  I extends Shapes,
  S,
> extends Module {
  readonly name: N;
  readonly events: {
    readonly [K in keyof E & string]: EventHandle<E[K]["infer"]>;
  };
  readonly ops: {
    readonly [K in keyof O & string]: OpHandle<OpIn<O[K]>, OpOut<O[K]>>;
  };
  readonly inputs: {
    readonly [K in keyof I & string]: InputHandle<I[K]["infer"]>;
  };
  readonly state: ModuleReducer<S, ModuleEventOf<E, O, I>>;
  // The module's state in a run's state folded with it (`readRun`, or what a
  // director receives); its initial state when the fold held no module.
  read(state: RunState): S;
  // Types an adapter for its ops, for a node's `ports` under the module's
  // name.
  adapter(ops: AdapterOf<O>): ModuleAdapter<N>;
}

// A module. Everything but `name` has a default: version
// 1, no events, ops or inputs, and `DefaultState` as its state.
export function defineModule<
  const N extends string,
  const E extends Shapes = Record<never, never>,
  const O extends OpSpecs = Record<never, never>,
  const I extends Shapes = Record<never, never>,
  S = DefaultState<E, O, I>,
>(spec: ModuleSpec<N, E, O, I, S>): DefinedModule<N, E, O, I, S> {
  check(spec);
  const module = {
    name: spec.name,
    version: spec.version ?? 1,
    ...(spec.reads === undefined ? {} : { reads: [...spec.reads] }),
    state: spec.state ?? defaultReducer(spec),
  } as Record<string, unknown>;
  const built = module as unknown as DefinedModule<N, E, O, I, S>;
  Object.assign(module, {
    events: eventHandles(built, spec.events ?? {}),
    ops: opHandles(built, spec.ops ?? {}),
    inputs: inputHandles(built, spec.inputs ?? {}),
    read: (state: RunState) => moduleStateOf(state, built),
    adapter: (ops: AdapterOf<O>) => ops as unknown as ModuleAdapter<N>,
  });
  return built;
}

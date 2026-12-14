import type { Type } from "arktype";
import type { PortResult } from "../events/intents.ts";
import type { RunState } from "../projections/run-state.ts";
import type { PortContext } from "../ports/driven.ts";

// A module as the executor, a node and a reader hold it:
// its name and version, the shape of every payload it owns, and the one
// reducer its state folds by. `defineModule` makes one with typed handles
// beside these; nothing here is typed by the module's own shapes.
export interface Module {
  readonly name: string;
  // Names its shapes and their meaning exactly: any change to them is a new
  // version. `reads` lists the older versions whose events its reducer
  // folds; it is the reader's, never recorded.
  readonly version: number;
  readonly reads?: readonly number[];
  readonly events: Readonly<Record<string, { readonly schema: Type }>>;
  readonly ops: Readonly<Record<string, OpDefinition>>;
  readonly inputs: Readonly<Record<string, { readonly schema: Type }>>;
  readonly state: ModuleReducer<unknown, ModuleEventView>;
}

export interface OpDefinition {
  readonly input: Type;
  readonly output: Type;
  // Re-called with the same run and intent id after a crash, or recorded
  // `interrupted`; false unless the module says otherwise.
  readonly idempotent: boolean;
}

// One event of the module, as its reducer reads it: its class, its local
// name, the version of the module it was written under (the module's own,
// or one it `reads`) and its payload, the wrapper unwrapped.
export type ModuleEventView =
  | {
      readonly class: "decision";
      readonly name: string;
      readonly version: number;
      readonly data: unknown;
    }
  | {
      readonly class: "intent";
      readonly name: string;
      readonly version: number;
      readonly intentId: string;
      readonly input: unknown;
    }
  | {
      readonly class: "outcome";
      readonly name: string;
      readonly version: number;
      readonly intentId: string;
      readonly result: PortResult<unknown>;
    }
  | {
      readonly class: "input";
      readonly name: string;
      readonly version: number;
      readonly inputId: string;
      readonly principal?: string;
      readonly data: unknown;
    };

// A pure fold over the module's own events, reading the run's kernel state
// as of each and never changing it. Methods, so a module typed by its own
// shapes is one of these.
export interface ModuleReducer<S, E> {
  init(): S;
  reduce(state: S, event: E, kernel: RunState): S;
}

// What an executor is given under a module's name in its `ports`: one function
// per op, called as a driven port's op is. `context.key` is the
// call's idempotency identity: the director's key, or the intent id. It may
// answer at once or later.
export type ModuleOp = (
  input: unknown,
  context: PortContext,
  signal: AbortSignal,
) => PortResult<unknown> | Promise<PortResult<unknown>>;

// A module's `adapter(...)` brands it with the module's name, so a node's
// `ports` takes it under that name and nothing else there (`CheckedPorts`).
declare const ADAPTS: unique symbol;
export type ModuleAdapter<N extends string = string> = Readonly<
  Record<string, ModuleOp>
> & { readonly [ADAPTS]: N };

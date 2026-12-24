import type { Type } from "arktype";
import type { Cause, ModuleCommand } from "./director.ts";
import type { PortResult } from "../events/intents.ts";
import type { NewInput } from "../events/schema.ts";
import type { Sigs } from "../shapes/proof.ts";
import { AppendList } from "../projections/append-list.ts";
import { moduleKind } from "../events/kinds.ts";
import type { Module, ModuleEventView, ModuleReducer } from "./module.ts";
import { receivedInput, type Received } from "./slots.ts";

// The typed handles `defineModule` hangs on a module. Each builds or reads
// a module's command, cause or input by its kind; the kernel never calls
// one. Their types are `define.ts`'s, which the module's shapes fill in.

type Handles = Record<string, unknown>;

function command(
  kind: string,
  data: unknown,
  intentId?: string,
): ModuleCommand {
  return intentId === undefined
    ? { type: "module", kind, data }
    : { type: "module", kind, data, intentId };
}

// How an op or input is named across versions, `payments@2/charge`.
function refOf(module: Module, name: string): string {
  return `${module.name}@${String(module.version)}/${name}`;
}

export function eventHandles(
  module: Module,
  shapes: Readonly<Record<string, Type>>,
): Handles {
  return Object.fromEntries(
    Object.entries(shapes).map(([name, schema]) => {
      const kind = moduleKind("decision", module.name, name);
      return [
        name,
        { schema, kind, append: (data: unknown) => command(kind, data) },
      ];
    }),
  );
}

// The op's result when `cause` is its outcome. The executor recorded only an
// output its schema took, so the log's value is the typed one.
function outcomeOf(
  kind: string,
  cause: Cause,
): PortResult<unknown> | undefined {
  if (cause.type !== "outcome" || cause.event.kind !== kind) return undefined;
  return cause.event.data.result;
}

// What the op was called with when `cause` is its outcome: the input its
// intent recorded, which the executor appended only once it fitted.
function issuedOf(kind: string, cause: Cause): unknown {
  if (cause.type !== "outcome" || cause.event.kind !== kind) return undefined;
  return (cause.intent.data as { input: unknown }).input;
}

// The input as the run took it when `cause` is it.
function receivedFrom(
  kind: string,
  name: string,
  cause: Cause,
): Received | undefined {
  if (cause.type !== "input" || cause.event.kind !== kind) return undefined;
  const { seq, data } = cause.event;
  return receivedInput(
    name,
    data as { inputId: string; principal?: string; data: unknown },
    seq,
  );
}

export function opHandles(
  module: Module,
  ops: Readonly<
    Record<string, { input: Type; output: Type; idempotent?: boolean }>
  >,
): Handles {
  return Object.fromEntries(
    Object.entries(ops).map(([name, op]) => {
      const kind = moduleKind("intent", module.name, name);
      const answered = moduleKind("outcome", module.name, name);
      return [
        name,
        {
          input: op.input,
          output: op.output,
          idempotent: op.idempotent ?? false,
          module,
          name,
          kind,
          ref: refOf(module, name),
          issue: (input: unknown, intentId?: string) =>
            command(kind, input, intentId),
          outcome: (cause: Cause) => outcomeOf(answered, cause),
          issued: (cause: Cause) => issuedOf(answered, cause),
        },
      ];
    }),
  );
}

// `id` is the input's identity at its source, such as a provider's event
// id: a webhook delivered twice is pushed twice with one id, and appended
// once. There is no default, since a fresh id would append it twice.
// `sigs` is what `principal` signed.
export interface InputOptions {
  readonly id: string;
  readonly principal?: string;
  readonly sigs?: Sigs;
}

export function inputHandles(
  module: Module,
  shapes: Readonly<Record<string, Type>>,
): Handles {
  return Object.fromEntries(
    Object.entries(shapes).map(([name, schema]) => {
      const kind = moduleKind("input", module.name, name);
      const build = (
        data: unknown,
        options?: Partial<InputOptions>,
      ): NewInput => {
        const { id, principal, sigs } = options ?? {};
        if (typeof id !== "string" || id === "") {
          throw new Error(
            `${kind}: give the input's id, the same each time it is pushed`,
          );
        }
        const inputId = `${module.name}:${id}`;
        return {
          kind: kind as NewInput["kind"],
          data: {
            inputId,
            ...(principal === undefined ? {} : { principal }),
            ...(sigs === undefined ? {} : { sigs }),
            data,
          },
        } as NewInput;
      };
      const read = (cause: Cause) => receivedFrom(kind, name, cause);
      const fields = {
        module,
        name,
        schema,
        kind,
        ref: refOf(module, name),
        read,
      };
      // A function's own `name` is read-only but configurable.
      const handle = Object.defineProperties(
        build,
        Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [key, { value }]),
        ),
      );
      return [name, handle];
    }),
  );
}

// What a module's state is when it gives no reducer: each event, input and
// op answer appended to the list of its name.
export function defaultReducer(spec: {
  readonly events?: object;
  readonly ops?: object;
  readonly inputs?: object;
}): ModuleReducer<unknown, ModuleEventView> {
  const names = [spec.events, spec.inputs, spec.ops].flatMap((group) =>
    Object.keys(group ?? {}),
  );
  return {
    init: () =>
      listsState(
        Object.fromEntries(names.map((name) => [name, AppendList.empty()])),
      ),
    reduce: (state, event) => {
      if (event.class === "intent") return state;
      const value = event.class === "outcome" ? event.result : event.data;
      const lists = backing.get(state as object) ?? {};
      const list = lists[event.name] ?? AppendList.empty();
      return listsState({ ...lists, [event.name]: list.with(value) });
    },
  };
}

const backing = new WeakMap<object, Lists>();
type Lists = Readonly<Record<string, AppendList<unknown>>>;

// The default state: a list per name, each read as an array, made when it
// is first read. Each event appends in constant time, so a run of many
// events folds in time linear in them.
function listsState(lists: Lists): object {
  const state = Object.defineProperties(
    {},
    Object.fromEntries(
      Object.entries(lists).map(([name, list]) => [
        name,
        { enumerable: true, get: () => list.items() },
      ]),
    ),
  );
  backing.set(state, lists);
  return state;
}

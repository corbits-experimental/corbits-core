import type { Flow } from "../durable/flow.ts";
import type { Asked, Retry } from "../durable/format.ts";
import type { DurableFunction } from "../durable/replay.ts";
import type { Flowing, Step } from "../durable/step.ts";
import { LetGo, StepFailed, failureOf } from "../durable/thrown.ts";

// The program a durable row gives (schemas/durable-run.schema.json): a
// function in a language of its own, so a row can hold one. It is run by a
// durable function written with the public API, as every language writes it.

type Vars = Readonly<Record<string, unknown>>;

export type Selector =
  | { readonly from: string }
  | { readonly literal: unknown }
  | { readonly object: Readonly<Record<string, Selector>> };

interface Condition {
  readonly equals: readonly [Selector, Selector];
}

type Ask = Readonly<Record<string, never>> & {
  readonly name?: string;
  readonly retry?: Retry;
  readonly timeoutMs?: number;
  readonly idempotent?: true;
  readonly undo?: Ask;
  readonly outputAs?: string;
};

export type Statement =
  | { readonly await: Ask; readonly as?: string }
  | {
      readonly try: readonly Statement[];
      readonly catch?: readonly Statement[];
      readonly finally?: readonly Statement[];
      readonly as?: string;
    }
  | {
      readonly all: readonly (readonly Statement[])[];
      readonly most?: number;
      readonly as?: string;
    }
  | {
      readonly each: Selector;
      readonly item: string;
      readonly do: readonly Statement[];
      readonly most?: number;
      readonly as?: string;
    }
  | {
      // A list: a JSON object has no order in every language.
      readonly race: readonly {
        readonly name: string;
        readonly do: readonly Statement[];
      }[];
      readonly as?: string;
    }
  | { readonly repeat: readonly Statement[]; readonly until: Condition }
  | {
      readonly if: Condition;
      readonly then?: readonly Statement[];
      readonly else?: readonly Statement[];
    }
  | { readonly set: string; readonly to: Selector }
  | { readonly return: Selector }
  | { readonly fail: { readonly code: string; readonly message: string } };

export type Program = readonly Statement[];

// A name leads into an object alone, and to what it holds itself.
function at(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return null;
  if (Array.isArray(value) || !Object.hasOwn(value, key)) return null;
  return (value as Vars)[key];
}

function select(vars: Vars, of: Selector): unknown {
  if ("literal" in of) return of.literal;
  if ("object" in of) {
    const fields = Object.entries(of.object);
    return Object.fromEntries(fields.map(([k, s]) => [k, select(vars, s)]));
  }
  return of.from
    .split(".")
    .reduce<unknown>((value, key) => at(value, key), vars);
}

function step(flow: Flow, vars: Vars, ask: Ask): Step<unknown> {
  const { name, retry, timeoutMs, idempotent, outputAs, ...rest } = ask;
  const { undo: policy, ...what } = rest;
  // `undo` is what is asked for where nothing else is, and it names a step;
  // else it is the step's own undo.
  const isAsked =
    Object.keys(what).length === 0 && Object.hasOwn(policy ?? {}, "step");
  const undo = isAsked ? undefined : (policy as Ask | undefined);
  const options = {
    ...(name === undefined
      ? {}
      : { name: String(select(vars, asSelector(name))) }),
    ...(retry ? { retry } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(idempotent ? { idempotent } : {}),
    ...(outputAs === undefined ? {} : { outputAs }),
    ...(undo ? { undo: step(flow, vars, undo) } : {}),
  };
  const [usual, asked] = askedFor(vars, isAsked ? rest : what);
  return flow.step(usual, asked as Asked, options);
}

// The usual name of a step, and what it asks for: every key a row gives, a
// wrong one too, so that the engine is what refuses it.
function askedFor(vars: Vars, what: object): [usual: string, asked: object] {
  const all = Object.entries(what).map(([kind, given]) =>
    askedOne(vars, kind, given as Record<string, never>),
  );
  const asked = Object.assign({}, ...all.map(([, one]) => one)) as object;
  return [all[0]?.[0] ?? "nothing", asked];
}

function askedOne(
  vars: Vars,
  kind: string,
  given: Record<string, never>,
): [usual: string, asked: object] {
  const field = (key: string): unknown => select(vars, given[key]!);
  switch (kind) {
    case "call":
    case "child":
    case "op": {
      const usual = { call: "tool", child: "director", op: "op" }[kind];
      const asked = { ...(given as object), with: field("with") };
      return [String(given[usual]), { [kind]: asked }];
    }
    case "prompt":
      return [
        kind,
        {
          prompt: { ...(given as object), about: field("about") },
        },
      ];
    case "gate": {
      const { request, ...gate } = given as { request?: Selector };
      const asks = request ? { request: select(vars, request) } : {};
      return [kind, { gate: { ...gate, ...asks } }];
    }
    case "signal":
      return [String(given["name"]), { signal: given }];
    case "input":
      return ["input", { input: given }];
    case "undo":
      return [`undoing-${String(given["step"])}`, { undo: given }];
    case "until":
      return ["sleep", { until: { at: field("at") } }];
    default:
      return [kind, { [kind]: given }];
  }
}

const asSelector = (name: unknown): Selector =>
  typeof name === "string" ? { literal: name } : (name as Selector);

function holds(vars: Vars, { equals: [a, b] }: Condition): boolean {
  return Bun.deepEquals(select(vars, a), select(vars, b));
}

// A block's own value, when it came to a `return`.
type Gave = { readonly value: unknown } | undefined;

function* block(
  flow: Flow,
  vars: Record<string, unknown>,
  all: Program,
): Flowing<Gave> {
  for (const one of all) {
    const gave = yield* statement(flow, vars, one);
    if (gave) return gave;
  }
  return undefined;
}

// A branch has the variables as they stood, and its own from there on.
function* branch(flow: Flow, vars: Vars, all: Program): Flowing<unknown> {
  return (yield* block(flow, { ...vars }, all))?.value ?? null;
}

type Try = Extract<Statement, { readonly try: Program }>;

function* tried(
  flow: Flow,
  vars: Record<string, unknown>,
  one: Try,
): Flowing<Gave> {
  try {
    return yield* block(flow, vars, one.try);
  } catch (thrown) {
    if (!one.catch || thrown instanceof LetGo) throw thrown;
    const { code, message } = failureOf(thrown);
    if (one.as !== undefined) vars[one.as] = { code, message };
    return yield* block(flow, vars, one.catch);
  } finally {
    yield* block(flow, vars, one.finally ?? []);
  }
}

function* statement(
  flow: Flow,
  vars: Record<string, unknown>,
  one: Statement,
): Flowing<Gave> {
  const keep = (value: unknown): void => {
    if ("as" in one && one.as !== undefined) vars[one.as] = value;
  };
  if ("await" in one) keep(yield* step(flow, vars, one.await));
  else if ("try" in one) return yield* tried(flow, vars, one);
  else if ("all" in one) {
    keep(
      yield* flow.all(
        one.all.map((b) => branch(flow, vars, b)),
        one.most,
      ),
    );
  } else if ("each" in one) {
    const items = select(vars, one.each) as unknown[];
    const each = items.map((item) =>
      branch(flow, { ...vars, [one.item]: item }, one.do),
    );
    keep(yield* flow.all(each, one.most));
  } else if ("race" in one) {
    const racers = one.race.map(
      (racer) => [racer.name, branch(flow, vars, racer.do)] as const,
    );
    keep(yield* flow.raceOf(racers));
  } else if ("repeat" in one) {
    do {
      const gave = yield* block(flow, vars, one.repeat);
      if (gave) return gave;
    } while (!holds(vars, one.until));
  } else if ("if" in one) {
    const taken = holds(vars, one.if) ? one.then : one.else;
    return yield* block(flow, vars, taken ?? []);
  } else if ("set" in one) vars[one.set] = select(vars, one.to);
  else if ("return" in one) return { value: select(vars, one.return) };
  else throw new StepFailed(one.fail);
  return undefined;
}

export const programmed =
  (program: Program): DurableFunction =>
  (flow, input) =>
    branch(flow, { input }, program);

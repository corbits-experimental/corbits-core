import { type } from "arktype";
import {
  applyDecision,
  defineModule,
  readRun,
  runState,
  type DecisionDraft,
  type Event,
} from "../index.ts";
import { eventsOf, type TransitionGiven } from "./fixtures.ts";
import { plain } from "./subjects-reads.ts";

// A module's reducer is code, so a row names the module it holds from a
// small registry, as it names an integrity scheme: `payments` folds by
// default, a list per event, op (its results) and input; `payments-traps`
// is the same module whose reducer throws, to show who runs module code.
// `ledger-v1` and `ledger-v2` are a module before and after a version
// bump, and `ledger-versions` is version 2 reading 1, whose state is the
// version each event it folded was written under.

const shapes = {
  name: "payments",
  events: { noted: type({ text: "string" }) },
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { receipt: type({ chargeId: "string" }) },
} as const;

const trap = (): never => {
  throw new Error("module code ran");
};

const ledger = {
  name: "ledger",
  events: { charged: type({ chargeId: "string", cents: "number" }) },
} as const;

export const MODULES = {
  payments: defineModule(shapes),
  "payments-traps": defineModule({
    ...shapes,
    state: { init: trap, reduce: trap },
  }),
  "ledger-v1": defineModule(ledger),
  "ledger-v2": defineModule({ ...ledger, version: 2 }),
  "ledger-versions": defineModule({
    ...ledger,
    version: 2,
    reads: [1],
    state: {
      init: (): number[] => [],
      reduce: (state, event) => [...state, event.version],
    },
  }),
} as const;

export type Held = keyof typeof MODULES;

// `module.read`: what `readRun` answers of a log holding the `modules`
// named: its refusal, or the kernel's state, each held module's state,
// and what it found `unknown` and `absent`; `{ threw: true }` when module
// code threw.
function read(given: { run: TransitionGiven; modules?: readonly Held[] }) {
  const events: readonly Event[] = eventsOf("run", given.run);
  const held = (given.modules ?? []).map((name) => MODULES[name]);
  try {
    const got = readRun(events, { modules: held });
    if (!got.ok) return { error: got.error };
    const states = Object.fromEntries(
      held.map((module, i) => [given.modules?.[i], module.read(got.state)]),
    );
    const { unknown, absent } = got;
    return plain({ state: got.state, modules: states, unknown, absent });
  } catch {
    return { threw: true };
  }
}

// `run.apply-decision`: the state with `draft` folded on as the next event.
function apply(given: { run: TransitionGiven; draft: DecisionDraft }) {
  const state = runState.fold(eventsOf("run", given.run));
  return plain(applyDecision(state, given.draft));
}

export const MODULE_SUBJECTS: Readonly<
  Record<string, (given: never) => unknown>
> = {
  "module.read": read,
  "run.apply-decision": apply,
};

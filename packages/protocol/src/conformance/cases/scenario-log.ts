import {
  FORMAT,
  parseEvent,
  runState,
  validateTransition,
  type Cause,
  type Command,
  type Director,
  type Event,
  type Inbox,
  type LogStore,
  type NewEvent,
  type RunState,
} from "../../index.ts";
import type { Scenario, ScenarioEvent } from "../scenarios.ts";
import { MODULES, type Held } from "../subjects-modules.ts";
import type { Ledger } from "./scenario-ledger.ts";
import { withPending } from "./scenario-blobs.ts";
import { json, matches, type World } from "./scenario-world.ts";

// How a scenario's entries become events and back, its director, and how
// what an executor did is compared.

// Every scenario's run.
export const RUN_ID = "run-1";

export function eventOf(entry: ScenarioEvent, at: string): NewEvent {
  return {
    v: FORMAT,
    runId: RUN_ID,
    id: `e${String(entry.seq)}`,
    actor: entry.actor,
    at: entry.at ?? at,
    kind: entry.kind,
    data: entry.data,
    ...(entry.cause === undefined
      ? {}
      : { causationId: `e${String(entry.cause)}` }),
    ...(entry.blobs === undefined ? {} : { blobs: entry.blobs }),
  } as NewEvent;
}

// An appended event as a scenario writes it, once the fields filled in by
// rule are checked.
export function entryOf(
  event: Event,
  seqOf: ReadonlyMap<string, number>,
  clock: string,
  problems: string[],
): ScenarioEvent {
  const { v, runId, at, causationId, seq, kind, actor, data, blobs } = event;
  const broken = (what: string): string =>
    `seq ${String(seq)}: ${what} [scenario.compare.envelope]`;
  if (v !== FORMAT) problems.push(broken(`v ${String(v)}`));
  if (runId !== RUN_ID) problems.push(broken(`run ${runId}`));
  if (at !== clock) problems.push(broken(`at ${at}, not the clock's`));
  const cause = causationId === undefined ? undefined : seqOf.get(causationId);
  if (causationId !== undefined && cause === undefined) {
    problems.push(broken(`causationId ${causationId} names no event`));
  }
  return json({ seq, kind, actor, cause, data, blobs }) as ScenarioEvent;
}

// The fixture's stores as the world serves them: each append checked and,
// once answered ok, written to the ledger; each ack checked against it.
export function ledgered<S extends LogStore>(store: S, ledger: Ledger): S {
  const append: LogStore["append"] = async (req, signal) => {
    ledger.appending(req);
    const result = await store.append(req, signal);
    if (result.ok) ledger.appended(req, result.head);
    return result;
  };
  return wrapped(store, "append", append);
}

export function ackChecked<I extends Inbox>(inbox: I, ledger: Ledger): I {
  const ack: Inbox["ack"] = (req, signal) => {
    ledger.acking(req.inputIds);
    return inbox.ack(req, signal);
  };
  return wrapped(inbox, "ack", ack);
}

function wrapped<T extends object>(target: T, name: string, fn: unknown): T {
  return new Proxy(target, {
    get: (object, key): unknown => {
      const value: unknown = Reflect.get(object, key, object);
      if (key === name) return fn;
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

// The starting log must be one a node or an executor could have written.
export function checkStart(scenario: Pick<Scenario, "log" | "clock">): void {
  const { init, reduce } = runState;
  scenario.log.reduce((state: RunState, entry) => {
    const where = `start seq ${String(entry.seq)}`;
    const event = { ...eventOf(entry, scenario.clock), seq: entry.seq };
    const parsed = parseEvent(event);
    if (!parsed.ok)
      throw new Error(
        `${where}: ${parsed.issues.join("; ")} [scenario.start.broken]`,
      );
    const legal = validateTransition(state, parsed.value);
    if (!legal.ok)
      throw new Error(
        `${where}: ${legal.error.message} [scenario.start.broken]`,
      );
    return reduce(state, parsed.value);
  }, init());
}

// The director every executor of the scenario holds, its hash as each is
// told: one script of decisions, taken in order across them all.
export function scriptedDirector(
  scenario: Pick<Scenario, "director">,
  problems: string[],
  ledger: Ledger,
): { of(hash?: string): Director; left(): number } {
  let taken = 0;
  const decide = (state: RunState, cause: Cause): Command[] => {
    taken += 1;
    const decision = scenario.director.decisions[taken - 1];
    const seen = { cause: json(cause), state: json(state) };
    const which = `decide ${String(taken)}`;
    ledger.deciding(cause, which);
    if (decision === undefined) {
      problems.push(
        `${which} is not scripted: ${JSON.stringify(seen.cause)} [scenario.decision.past-last]`,
      );
      return [];
    }
    if (!matches(seen.cause, decision.cause, true)) {
      problems.push(
        `${which}: cause ${JSON.stringify(seen.cause)} [scenario.decision.mismatch]`,
      );
    }
    const { state: pattern } = decision;
    if (pattern !== undefined && !matches(seen.state, pattern, true)) {
      problems.push(
        `${which}: state ${JSON.stringify(seen.state)} [scenario.decision.mismatch]`,
      );
    }
    if (decision.throws !== undefined) throw new Error(decision.throws);
    return withPending(json(decision.commands ?? [])) as Command[];
  };
  const { ref, modules: named } = scenario.director;
  const modules = named?.map((name) => MODULES[name as Held]);
  const carried = modules === undefined ? {} : { modules };
  return {
    of: (hash = scenario.director.hash): Director => ({
      ref,
      hash,
      ...carried,
      decide,
    }),
    left: (): number => scenario.director.decisions.length - taken,
  };
}

// The adapters of the modules `given` names, each op of its module, or those
// listed, scripted as a driven port's is.
export function adaptersOf(
  world: Pick<World, "call">,
  executor: string,
  given: Scenario["executors"][string]["adapters"] = {},
): Record<string, object> {
  const named = Object.entries(given).map(([name, only]) => {
    const ops = only === true ? Object.keys(MODULES[name as Held].ops) : only;
    const scripted = ops.map((op) => [op, world.call(executor, name, op)]);
    return [name, Object.fromEntries(scripted)] as [string, object];
  });
  return Object.fromEntries(named);
}

// A run that does not return within `bound` milliseconds has stopped on something
// the world will never do.
export async function returns(
  run: Promise<unknown> | undefined,
  bound = 10_000,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("a run never returned [scenario.step.await.bounded]"));
    }, bound);
  });
  try {
    await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Runs `each` on every item, one after another.
export function inTurn<T>(
  items: readonly T[],
  each: (item: T) => Promise<void>,
): Promise<void> {
  return items.reduce<Promise<void>>(
    (done, item) => done.then(() => each(item)),
    Promise.resolve(),
  );
}

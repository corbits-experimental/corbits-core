// Subject `runner.scenario`: what the runner of executor scenarios makes of
// an executor that is scripted too. A row gives a scenario and the acts of
// each of its executors, one list a run, and the runner answers whether the
// scenario passes, the rules of the problems it recorded, the parts of
// `expect` that differ, and what each act was answered. A runner in another
// language proves with these rows that it fails the executors it must.

import type {
  AppendRequest,
  Cause,
  ExecutorFactory,
  ExecutorOptions,
  PortContext,
  RunResult,
  RunState,
} from "@corbits-experimental/core-protocol";
import {
  observeScenario,
  scenarioMisses,
  worldOf,
  type Scenario,
  type ScenarioEvent,
} from "@corbits-experimental/core-protocol/conformance";
import { memory } from "./harness.ts";

const RUN = "run-1";
// An awaited run is given up after this long, so a row that never returns
// costs a moment.
const BOUND_MS = 200;

// One act: an op of a port the executor was given, or a use of what else it
// was made with. `later` leaves its answer unawaited.
interface Act {
  readonly do: string;
  readonly later?: true;
  readonly [key: string]: unknown;
}

export interface RunnerGiven {
  readonly scenario: Omit<Scenario, "id" | "rule">;
  readonly acts: Readonly<Record<string, readonly (readonly Act[])[]>>;
}

// An entry as the event an executor appends: the envelope a sound one would
// write, but for the fields `over` gives.
function appended(
  entry: ScenarioEvent & { readonly over?: Record<string, unknown> },
  clock: string,
): unknown {
  const { seq, cause, over, ...rest } = entry;
  const causationId = cause === undefined ? {} : { causationId: `e${cause}` };
  const id = `e${String(seq)}`;
  return { v: 1, runId: RUN, id, at: clock, ...causationId, ...rest, ...over };
}

class Acting {
  readonly saw: unknown[];
  private lease = 0;

  constructor(
    private readonly options: ExecutorOptions,
    private readonly clock: string,
    saw: unknown[],
  ) {
    this.saw = saw;
  }

  // What each act does; an op of a port is asked with the act's own fields.
  private perform(act: Act): unknown {
    const { do: name, later: _later, ...given } = act;
    const { ports, executorId } = this.options;
    const { lease, inbox } = ports;
    const run = { runId: RUN };
    const held = { ...run, lease: this.lease };
    switch (name) {
      case "acquire":
        return this.acquire();
      case "renew":
        return lease.renew({ ...held, ttlMs: 1_000, ...given });
      case "release":
        return lease.release({ ...held, ...given });
      case "holder":
        return (lease as unknown as Queries).holder(run);
      case "abandoned":
        return (lease as unknown as Queries).abandoned({ limit: 10 });
      case "append":
        return this.append(given);
      case "pull":
        return inbox.pull({ ...run, max: 10, ...given });
      case "ack":
        return inbox.ack({ ...run, inputIds: [], ...given });
      case "call":
        return this.call(given);
      case "resolve":
        return this.resolve(given);
      case "decide":
        return this.decide(given);
      case "mint":
        return this.options.ids?.();
      case "made":
        return {
          executorId,
          clock: this.options.clock?.().toISOString(),
          leaseTtlMs: this.options.leaseTtlMs,
          failUnresolved: this.options.failUnresolved?.("any") ?? false,
          ports: Object.keys(ports).toSorted(),
        };
      default:
        throw new Error(`no act ${name}`);
    }
  }

  private async acquire(): Promise<unknown> {
    const { ports, executorId, leaseTtlMs = 1 } = this.options;
    const claim = { runId: RUN, executorId, ttlMs: leaseTtlMs };
    const got = await ports.lease.acquire(claim);
    if (got.ok) this.lease = got.lease;
    return got;
  }

  private append(given: Record<string, unknown>): unknown {
    const entries = (given["events"] ?? []) as ScenarioEvent[];
    const first = entries[0]?.seq;
    const request = {
      runId: RUN,
      lease: this.lease,
      ...(first === undefined ? {} : { expectedSeq: first - 1 }),
      events: entries.map((entry) => appended(entry, this.clock)),
    };
    return this.options.ports.logStore.append(request as AppendRequest);
  }

  private call(given: Record<string, unknown>): unknown {
    const { port, op, intentId, input = {} } = given as Record<string, string>;
    const ports = this.options.ports as unknown as Record<
      string,
      Record<string, (...args: unknown[]) => unknown>
    >;
    const context = { runId: RUN, intentId, directorRef: "d" };
    const { signal } = new AbortController();
    return ports[port ?? ""]?.[op ?? ""]?.(
      input,
      context as unknown as PortContext,
      signal,
    );
  }

  private async resolve(given: Record<string, unknown>): Promise<unknown> {
    const { ref = "d", hash } = given as { ref?: string; hash?: string };
    const director = await this.options.directors(ref, hash);
    if (director === undefined) return;
    const { decide: _decide, ...held } = director;
    return held;
  }

  private async decide(given: Record<string, unknown>): Promise<unknown> {
    const director = await this.options.directors("d");
    const { cause, state = {} } = given as { cause: Cause; state?: RunState };
    return director?.decide(state as RunState, cause);
  }

  async run(acts: readonly Act[]): Promise<RunResult> {
    let result: unknown = { status: "done", head: 1 };
    for (const act of acts) {
      if (act.do === "return") result = act["result"];
      // eslint-disable-next-line no-await-in-loop -- one act at a time
      else await this.one(act);
    }
    return result as RunResult;
  }

  private async one(act: Act): Promise<void> {
    if (act.do === "never") return new Promise(() => {});
    const at = this.saw.push(null) - 1;
    const done = Promise.resolve()
      .then(() => this.perform(act))
      .catch((error: unknown) => ({ rejects: (error as Error).message }))
      .then((answer) => {
        this.saw[at] = answer ?? null;
      });
    if (act.later === undefined) await done;
  }
}

interface Queries {
  holder(request: object): unknown;
  abandoned(request: object): unknown;
}

const RULE = /\[(scenario\.[a-z.-]+)\]/gu;
const rulesIn = (text: string): string[] =>
  [...text.matchAll(RULE)].map(([, id = ""]) => id);
const PARTS = /^(results|log|calls|releases|inbox|order)[/ ]/u;

export async function runnerAnswer(given: RunnerGiven): Promise<unknown> {
  const scenario = { id: "given", rule: "given", ...given.scenario };
  const saw: unknown[] = [];
  const make: ExecutorFactory = (options) => {
    const acting = new Acting(options, scenario.clock, saw);
    const runs = [...(given.acts[options.executorId] ?? [])];
    return {
      run: () => acting.run(runs.shift() ?? []),
      stop: () => {
        saw.push({ stopped: options.executorId });
        return Promise.resolve();
      },
    };
  };
  try {
    const world = worldOf(scenario);
    const seen = await observeScenario(world, make, memory, BOUND_MS);
    const misses = scenarioMisses(scenario, seen);
    return {
      passes: misses.length === 0,
      problems: [...new Set(seen.problems.flatMap(rulesIn))],
      differs: misses.flatMap((miss) => PARTS.exec(miss)?.[1] ?? []),
      saw,
    };
  } catch (error) {
    // A scenario that cannot be run fails as one, not its executor.
    return { broken: rulesIn((error as Error).message), saw };
  }
}

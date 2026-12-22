import type {
  Blobs,
  Executor,
  ExecutorFactory,
  Inbox,
  RunResult,
} from "../../index.ts";
import {
  scenarioMisses,
  worldOf,
  type ScenarioAnswer,
  type ScenarioWorld,
  type WorldStep,
} from "../scenario-rows.ts";
import { executorScenarios, type Scenario } from "../scenarios.ts";
import type { ExecutorFixture, Stores } from "./executor-support.ts";
import { inFormats, scenarioBlobs } from "./scenario-blobs.ts";
import { Faults } from "./scenario-faults.ts";
import {
  ackChecked,
  adaptersOf,
  checkStart,
  entryOf,
  eventOf,
  inTurn,
  ledgered,
  returns,
  RUN_ID,
  scriptedDirector,
} from "./scenario-log.ts";
import { ordered } from "./scenario-order.ts";
import { json, World, type CallRecord } from "./scenario-world.ts";
import { live, type Case } from "./support.ts";

// Runs one executor scenario against
// an executor factory, on the fixture's log store and inbox and the
// scenario's scripted world, and throws naming every way the executor
// strays from it.

const TTL_MS = 60_000;

// The world of one scenario, with its executors made on first use.
class Stage {
  readonly world: World;
  readonly director: ReturnType<typeof scriptedDirector>;
  readonly logStore: Stores["logStore"];
  readonly inbox: Inbox;
  readonly lease: ReturnType<World["lease"]>;
  readonly executors = new Map<string, Executor>();
  readonly faults = new Faults();
  readonly runs: Promise<unknown>[] = [];
  private readonly latest = new Map<string, Promise<unknown>>();

  readonly blobs: Blobs | undefined;

  constructor(
    private readonly scenario: ScenarioWorld,
    private readonly make: ExecutorFactory,
    readonly stores: Stores,
    private readonly bound?: number,
  ) {
    this.world = new World(scenario.calls);
    this.blobs = scenario.blobs && scenarioBlobs(scenario.blobs);
    const { ledger, problems } = this.world;
    this.logStore = this.world.tracked(ledgered(stores.logStore, ledger));
    this.inbox = this.world.tracked(ackChecked(stores.inbox, ledger));
    const leases = scenario.log.map((e) => e.actor.lease);
    this.lease = this.world.lease(Math.max(0, ...leases), this.clock);
    this.director = scriptedDirector(scenario, problems, ledger);
  }

  readonly clock = (): Date => new Date(this.scenario.clock);

  async begin(): Promise<void> {
    await inTurn(this.scenario.log, async (entry) => {
      const events = [eventOf(entry, this.scenario.clock)];
      const { lease } = entry.actor;
      const req = { runId: RUN_ID, expectedSeq: entry.seq - 1, lease };
      const appended = await this.logStore.append({ ...req, events }, live());
      if (!appended.ok) {
        throw new Error(
          `start seq ${String(entry.seq)}: ${appended.error} [scenario.start.refused]`,
        );
      }
    });
    this.world.ledger.starting = false;
  }

  executor(name: string): Executor {
    const known = this.executors.get(name);
    if (known) return known;
    const spec = this.scenario.executors[name];
    if (spec === undefined) throw new Error(`no executor ${name}`);
    const own = this.director.of(spec.hash);
    const { world, clock } = this;
    let minted = 0;
    const made = this.make({
      executorId: name,
      ports: {
        ...world.ports(name, spec.ports),
        ...adaptersOf(world, name, spec.adapters),
        ...this.served(),
      },
      directors: (ref, hash) => {
        world.ledger.resolving(name, hash);
        const resolves = spec.resolves !== false && ref === own.ref;
        const kept = hash !== undefined && spec.previous?.includes(hash);
        const held = kept === true ? this.director.of(hash) : own;
        return Promise.resolve(resolves ? held : undefined);
      },
      ...(spec.failUnresolved === true ? { failUnresolved: () => true } : {}),
      clock,
      ids: () => {
        minted += 1;
        return `${name}-${String(minted)}`;
      },
      leaseTtlMs: this.scenario.leaseTtlMs ?? TTL_MS,
    });
    this.executors.set(name, made);
    return made;
  }

  // The stores and lease every executor is given, as the faults leave them.
  private served(): Pick<Stores, "logStore" | "lease" | "inbox"> {
    const { faults, lease, blobs, world } = this;
    const logStore = inFormats(this.logStore, this.scenario.log);
    const held = blobs === undefined ? {} : { blobs: world.tracked(blobs) };
    const seen = ordered(
      { logStore, lease, inbox: this.inbox, ...held },
      world.order,
    );
    return {
      ...seen,
      logStore: faults.wrap(seen.logStore, "logStore"),
      lease: faults.wrap(seen.lease, "lease"),
      inbox: faults.wrap(seen.inbox, "inbox"),
    };
  }

  async perform(step: WorldStep): Promise<void> {
    if ("run" in step) {
      const running = this.executor(step.run)
        .run(RUN_ID)
        .then(
          (result: RunResult) => json(result),
          () => "rejects",
        );
      this.runs.push(running);
      this.latest.set(step.run, running);
    } else if ("await" in step) {
      await returns(this.latest.get(step.await), this.bound);
    } else if ("push" in step) {
      this.world.ledger.push(step.push);
      const input = { runId: RUN_ID, input: step.push };
      const pushed = await this.inbox.push(input, live());
      if (!pushed.ok)
        this.world.problems.push("a push was refused [scenario.step.push]");
    } else if ("answer" in step) {
      this.world.answer(step.answer);
    } else if ("expire" in step) {
      this.lease.expire();
    } else if ("fault" in step) {
      this.faults.set(step.fault);
    } else if ("wait" in step) {
      await Bun.sleep(step.wait);
    } else {
      await returns(this.executor(step.stop).stop(), this.bound);
    }
  }

  async observed(): Promise<ScenarioAnswer> {
    const { world, director, stores, scenario } = this;
    const problems = [...world.problems];
    if (director.left() > 0) {
      problems.push(
        `${String(director.left())} decisions never asked for [scenario.decision.never-taken]`,
      );
    }
    const events = await stores.logStore.read({ runId: RUN_ID }, live());
    const seqOf = new Map(events.map((e) => [e.id, e.seq]));
    if (seqOf.size !== events.length)
      problems.push("an event id repeats [scenario.compare.envelope]");
    const log = events
      .slice(scenario.log.length)
      .map((e) => entryOf(e, seqOf, scenario.clock, problems));
    const results = await Promise.all(this.runs);
    const pull = { runId: RUN_ID, max: 1_000 };
    const queued = await stores.inbox.pull(pull, live());
    const inbox = queued.map((input) => input.data.inputId);
    const { releases, order } = world;
    const calls = this.calls();
    return { results, log, calls, releases, inbox, order, problems };
  }

  // Every call as a record, in the log order of its intent: the order the
  // calls started is the executor's own (r[scenario.calls.set]).
  private calls(): ScenarioAnswer["calls"] {
    const { ledger } = this.world;
    const seq = (c: CallRecord): number => ledger.seqOf(c.intentId) ?? 0;
    return this.world.calls
      .toSorted((x, y) => seq(x) - seq(y))
      .map(({ executor, port, op, intentId, input, context, aborted }) =>
        json({ executor, port, op, intentId, input, context, aborted }),
      ) as ScenarioAnswer["calls"];
  }
}

// What the executor does in the scenario's world, step by step, each
// followed by its rest; every executor is stopped once the steps are done.
// An awaited run or stop is given up after `bound` milliseconds.
export async function observeScenario(
  scenario: ScenarioWorld,
  make: ExecutorFactory,
  fixture: ExecutorFixture,
  bound?: number,
): Promise<ScenarioAnswer> {
  checkStart(scenario);
  const stage = new Stage(scenario, make, await fixture.stores(), bound);
  await stage.begin();
  try {
    await inTurn(scenario.steps, async (step) => {
      await stage.perform(step);
      await stage.world.settle();
    });
  } finally {
    await Promise.all([...stage.executors.values()].map((e) => e.stop()));
  }
  return stage.observed();
}

export async function runScenario(
  scenario: Scenario,
  make: ExecutorFactory,
  fixture: ExecutorFixture,
): Promise<void> {
  const seen = await observeScenario(worldOf(scenario), make, fixture);
  const misses = scenarioMisses(scenario, seen);
  if (misses.length > 0) {
    throw new Error(`scenario ${scenario.id}: ${misses.join("; ")}`);
  }
}

// One case per scenario, for `executorCases`.
export const scenarioCases: readonly Case<ExecutorFactory, ExecutorFixture>[] =
  executorScenarios.map((scenario) => ({
    name: `scenario ${scenario.id}: ${scenario.rule}`,
    run: (make, fixture) => runScenario(scenario, make, fixture),
  }));

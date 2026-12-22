import {
  readAll,
  type BytesReader,
  type DrivenPortName,
  type PortContext,
  type PortResult,
  type Ports,
} from "../../index.ts";
import { PORT_OP_SCHEMAS } from "../../internal/events/port-ops.ts";
import type { ScenarioCall } from "../scenarios.ts";
import { isRecord, keys, same } from "./assert.ts";
import { withPending } from "./scenario-blobs.ts";
import { worldLease, type WorldLease } from "./scenario-lease.ts";
import { Ledger } from "./scenario-ledger.ts";

// The world a scenario runs an executor in: stores whose calls it counts, a lease it hands over when the
// scenario says so, and driven ports that answer when the scenario says so.
// Nothing in it moves by wall time, so the executor only ever waits on the
// world, and the world moves one step at a time once the executor rests.

export interface CallRecord {
  readonly executor: string;
  readonly port: string;
  readonly op: string;
  readonly intentId: string;
  readonly input: unknown;
  readonly context: unknown;
  aborted: boolean;
  done: boolean;
  // Answered at the next rest; otherwise only by a step, or never.
  readonly auto: boolean;
  deliver?: () => void;
}

export const json = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const ABORTED: PortResult<unknown> = {
  ok: false,
  error: { code: "aborted", message: "aborted" },
};

// A pattern's `{ "$text": [...] }` is any string holding each part, and
// `{ "$exact": value }` is `value` exactly, inside a partial pattern too.
function matcher(
  expected: Record<string, unknown>,
): ((actual: unknown) => boolean) | undefined {
  const [key, ...rest] = keys(expected);
  if (rest.length > 0) return undefined;
  if (key === "$text") {
    const parts = expected[key] as string[];
    return (actual) =>
      typeof actual === "string" && parts.every((p) => actual.includes(p));
  }
  if (key === "$exact") {
    return (actual) => matches(actual, expected[key], false);
  }
  return undefined;
}

// Whether `actual` is `expected`: with `partial`, every key `expected`
// names, at any depth (arrays always whole, in order); without, every key.
export function matches(
  actual: unknown,
  expected: unknown,
  partial: boolean,
): boolean {
  if (!isRecord(expected)) return same(actual, expected);
  const special = Array.isArray(expected) ? undefined : matcher(expected);
  if (special) return special(actual);
  if (!isRecord(actual) || Array.isArray(actual) !== Array.isArray(expected)) {
    return false;
  }
  if (Array.isArray(expected)) {
    const list = actual as unknown as unknown[];
    return (
      list.length === expected.length &&
      expected.every((item, i) => matches(list[i], item, partial))
    );
  }
  const named = keys(expected);
  if (!partial && keys(actual).length !== named.length) return false;
  return named.every((key) => matches(actual[key], expected[key], partial));
}

export class World {
  // Bumped by every store call that settles and every port call made or
  // answered: unchanged across a turn of the event loop with nothing busy,
  // the executor rests.
  activity = 0;
  busy = 0;
  readonly calls: CallRecord[] = [];
  readonly releases: { executor: string; unfinished: boolean }[] = [];
  readonly order: string[] = [];
  readonly problems: string[] = [];
  readonly ledger = new Ledger(this.problems);
  private readonly scripts = new Map<string, ScenarioCall[]>();

  constructor(
    calls: Readonly<Record<string, ScenarioCall | ScenarioCall[]>> = {},
  ) {
    for (const [intentId, script] of Object.entries(calls)) {
      this.scripts.set(
        intentId,
        Array.isArray(script) ? [...script] : [script],
      );
    }
  }

  // A store whose every call is counted busy until it settles, but a
  // waiting pull, which waits on the world.
  tracked<T extends object>(target: T): T {
    return new Proxy(target, {
      get: (object, key, receiver): unknown => {
        const value: unknown = Reflect.get(object, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown => {
          const request = args[0] as { waitMs?: number } | undefined;
          const waits = key === "pull" && (request?.waitMs ?? 0) > 0;
          if (!waits) this.busy += 1;
          const done = (): void => {
            if (!waits) this.busy -= 1;
            this.activity += 1;
          };
          const result = (value as (...a: unknown[]) => Promise<unknown>).apply(
            object,
            args,
          );
          return result.finally(done);
        };
      },
    });
  }

  // Resolves once the executor has done all it can without the world: no
  // store call in flight and nothing new over three turns of the event loop.
  async rest(
    deadline = Date.now() + 10_000,
    seen = -1,
    quiet = 0,
  ): Promise<void> {
    if (quiet === 3) return;
    if (Date.now() > deadline) throw new Error("the executor never rested");
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    const still = this.busy === 0 && this.activity === seen;
    await this.rest(deadline, this.activity, still ? quiet + 1 : 0);
  }

  // Rests, then answers each call due an answer, the one whose intent the
  // log holds lowest first (so no log depends on the order calls start),
  // resting after each.
  async settle(): Promise<void> {
    await this.rest();
    const seq = (c: CallRecord): number =>
      this.ledger.seqOf(c.intentId) ?? Infinity;
    const due = this.calls.filter((c) => c.auto && !c.done);
    const next = due.toSorted((x, y) => seq(x) - seq(y))[0];
    if (next === undefined) return;
    next.deliver?.();
    await this.settle();
  }

  answer(intentId: string): void {
    const call = this.calls.find(
      (c) => c.intentId === intentId && !c.done && !c.auto && c.deliver,
    );
    if (call?.deliver) call.deliver();
    else
      this.problems.push(
        `no held call of ${intentId} to answer [scenario.step.answer]`,
      );
  }

  // One op of a port, driven or a module's, as `executor` calls it.
  call(
    executor: string,
    port: string,
    op: string,
  ): (
    input: unknown,
    context: PortContext,
    signal: AbortSignal,
  ) => Promise<PortResult<unknown>> {
    return (input, context, signal) => {
      // The bytes reader is a function, which no scenario names.
      const { bytes: reader, ...named } = context;
      const { intentId } = context;
      const script = this.scripts.get(intentId)?.shift();
      const made = `${executor} called ${port}.${op} for ${intentId}`;
      if (script === undefined) {
        this.problems.push(`${made}, unscripted [scenario.call.unscripted]`);
      }
      this.ledger.calling(executor, intentId, made);
      const auto = script !== undefined && !("hang" in script) && !held(script);
      const record: CallRecord = {
        executor,
        port,
        op,
        intentId,
        input: json(input),
        context: json(named),
        aborted: false,
        done: false,
        auto,
      };
      this.calls.push(record);
      this.order.push(`call ${intentId}`);
      this.activity += 1;
      return this.answered(record, script, signal, reader);
    };
  }

  // The call's answer, once its script or its signal gives one.
  private answered(
    record: CallRecord,
    script: ScenarioCall | undefined,
    signal: AbortSignal,
    reader: BytesReader,
  ): Promise<PortResult<unknown>> {
    return new Promise((resolve, reject) => {
      const finish = (settle: () => void): void => {
        if (record.done) return;
        record.done = true;
        if (!record.aborted) this.order.push(`answer ${record.intentId}`);
        this.activity += 1;
        settle();
      };
      // A driven op answers an aborted signal `aborted`.
      const abort = (): void => {
        if (record.done) return;
        record.aborted = true;
        this.order.push(`abort ${record.intentId}`);
        if (!(script !== undefined && "answer" in script && script.deaf)) {
          finish(() => resolve(ABORTED));
        }
      };
      if (signal.aborted) abort();
      signal.addEventListener("abort", abort, { once: true });
      if (script === undefined || "hang" in script) return;
      const answer = (): void => {
        finish(() => {
          if ("throws" in script) reject(new Error(script.throws));
          else resolve(withPending(json(script.answer)) as PortResult<unknown>);
        });
      };
      const reads = "reads" in script ? script.reads : undefined;
      record.deliver = (): void => {
        if (reads === undefined) return answer();
        void reader
          .open(reads, undefined, signal)
          .then(readAll)
          .then(answer, (error: unknown) => finish(() => reject(error)));
      };
    });
  }

  // The driven ports given to one executor: `given`, or every one.
  ports(
    executor: string,
    given?: readonly DrivenPortName[],
  ): Partial<Pick<Ports, DrivenPortName>> {
    return Object.fromEntries(
      Object.entries(PORT_OP_SCHEMAS)
        .filter(([port]) => given?.includes(port as DrivenPortName) ?? true)
        .map(([port, ops]) => [
          port,
          Object.fromEntries(
            Object.keys(ops).map((op) => [op, this.call(executor, port, op)]),
          ),
        ]),
    ) as Partial<Pick<Ports, DrivenPortName>>;
  }

  // One run's lease (scenario-lease.ts).
  lease(last: number, clock: () => Date): WorldLease {
    return worldLease(this, last, clock);
  }
}

function held(script: ScenarioCall): boolean {
  return "answer" in script && script.held === true;
}

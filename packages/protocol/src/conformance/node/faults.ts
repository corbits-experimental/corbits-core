import { DESCRIBED } from "../../internal/ports/describe.ts";

// The fault wrapper of a node conversation: it stands between the node and the deployer's stores
// and, when a row arms it, fails one call the node makes, or holds it
// until the row lets it go, so a lease can lapse or another actor act at
// that exact point. Calls are named as port descriptions name them
// (`blobs.delete`, `log-store.append`) and counted per name from the
// world's opening; the row's own calls to the stores are never counted.

// The refusal a failed call is answered with, by the node operation that
// made it as by the call itself.
export class Fault extends Error {
  readonly code = "fault";
  constructor(call: string) {
    super(`the conversation failed ${call}`);
    this.name = "Fault";
  }
}

interface Hold {
  readonly reached: PromiseWithResolvers<void>;
  readonly go: PromiseWithResolvers<void>;
}

type Armed = { readonly fail: true } | { readonly hold: Hold };

export interface Faults {
  // `port` with every operation counted, and failed or held when armed.
  wrap<P extends object>(name: string, port: P): P;
  fail(call: string, nth: number): void;
  hold(call: string, nth: number): void;
  // Settles once the held call has reached the store.
  reached(call: string): Promise<void>;
  go(call: string): void;
  // The calls the node made since the last time this was asked, in order.
  calls(): string[];
}

// The described operation of `port` a method is, by its method name.
function operations(): Map<string, string> {
  const named = new Map<string, string>();
  for (const [operation, row] of Object.entries(DESCRIBED)) {
    const [port = ""] = operation.split(".");
    named.set(`${port} ${row.method}`, operation);
  }
  return named;
}

const OPERATIONS = operations();

type Method = (...args: unknown[]) => Promise<unknown>;

interface Held {
  readonly counts: Map<string, number>;
  readonly armed: Map<string, Armed>;
  readonly holds: Map<string, Hold>;
  made: string[];
}

// One call the node makes: counted, logged, then failed, held or made.
async function counted(
  held: Held,
  call: string,
  run: () => Promise<unknown>,
): Promise<unknown> {
  const n = (held.counts.get(call) ?? 0) + 1;
  held.counts.set(call, n);
  held.made.push(call);
  const now = held.armed.get(`${call}#${String(n)}`);
  if (now !== undefined && "fail" in now) throw new Fault(call);
  if (now !== undefined) {
    now.hold.reached.resolve();
    await now.hold.go.promise;
  }
  return run();
}

// `port` behind a proxy, so a port whose methods live on its prototype is
// wrapped too.
function wrapped<P extends object>(held: Held, name: string, port: P): P {
  return new Proxy(port, {
    get: (target, key, receiver) => {
      const value: unknown = Reflect.get(target, key, receiver);
      const call =
        typeof key === "string" ? OPERATIONS.get(`${name} ${key}`) : undefined;
      if (typeof value !== "function" || call === undefined) return value;
      const method = (value as Method).bind(target);
      return (...args: unknown[]) => counted(held, call, () => method(...args));
    },
  });
}

export function faults(): Faults {
  const held: Held = {
    counts: new Map(),
    armed: new Map(),
    holds: new Map(),
    made: [],
  };
  const holdOf = (call: string): Hold => {
    const found = held.holds.get(call);
    if (found === undefined) throw new Error(`no call ${call} is held`);
    return found;
  };
  return {
    wrap: (name, port) => wrapped(held, name, port),
    fail: (call, nth) =>
      held.armed.set(`${call}#${String(nth)}`, { fail: true }),
    hold: (call, nth) => {
      const hold = {
        reached: Promise.withResolvers<void>(),
        go: Promise.withResolvers<void>(),
      };
      held.holds.set(call, hold);
      held.armed.set(`${call}#${String(nth)}`, { hold });
    },
    reached: (call) => holdOf(call).reached.promise,
    go: (call) => {
      holdOf(call).go.resolve();
      held.holds.delete(call);
    },
    calls: () => {
      const since = held.made;
      held.made = [];
      return since;
    },
  };
}

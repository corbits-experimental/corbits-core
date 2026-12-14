import { createExecutor } from "@corbits-experimental/core-executor";
import type {
  DrivenPortName,
  ExecutorFactory,
  ExecutorPorts,
} from "@corbits-experimental/core-protocol";

// A legal variant of the reference executor (`panel-executor-order`): the
// same executor making other free choices, as its world sees them. It
// starts the calls one turn starts in the reverse order, reads the log
// again before every append and before it takes a lease, renews a lease
// as soon as it holds it, and pulls one input at a time. Every scenario
// must pass under it too: one that fails pins choreography no rule makes
// protocol. Recovery calls stay one after another, as the reference makes
// them (each awaits the last), so none is reversed.

const DRIVEN: readonly DrivenPortName[] = [
  "inference",
  "tools",
  "messaging",
  "access",
  "secrets",
  "isolation",
];

// How many times calls started in one turn were started in reverse, so a
// test can tell the variant did vary.
export const reversed = { batches: 0 };

type Op = (...args: unknown[]) => Promise<unknown>;

// Every op of the driven ports, its calls held to the end of the turn they
// are made in, then started last made first.
function reversing(ports: ExecutorPorts): Partial<ExecutorPorts> {
  let held: (() => void)[] = [];
  const later = (start: () => void): void => {
    held.push(start);
    if (held.length > 1) return;
    setImmediate(() => {
      const turn = held.toReversed();
      held = [];
      if (turn.length > 1) reversed.batches += 1;
      for (const go of turn) go();
    });
  };
  const wrap =
    (op: Op): Op =>
    (...args) =>
      new Promise((resolve, reject) => {
        later(() => void op(...args).then(resolve, reject));
      });
  return Object.fromEntries(
    DRIVEN.flatMap((name) => {
      const port = ports[name] as Record<string, Op> | undefined;
      if (port === undefined) return [];
      const ops = Object.entries(port).map(([op, fn]) => [op, wrap(fn)]);
      return [[name, Object.fromEntries(ops)]];
    }),
  );
}

function stores(ports: ExecutorPorts): Partial<ExecutorPorts> {
  const { logStore, lease, inbox } = ports;
  return {
    logStore: override(logStore, {
      append: async (req, signal) => {
        await logStore.read({ runId: req.runId }, signal);
        return logStore.append(req, signal);
      },
    }),
    lease: override(lease, {
      acquire: async (req, signal) => {
        await logStore.read({ runId: req.runId }, signal);
        const got = await lease.acquire(req, signal);
        if (!got.ok) return got;
        const again = { runId: req.runId, lease: got.lease, ttlMs: req.ttlMs };
        const renewed = await lease.renew(again, signal);
        return renewed.ok ? { ...got, expiresAt: renewed.expiresAt } : got;
      },
    }),
    inbox: override(inbox, {
      pull: (req, signal) => inbox.pull({ ...req, max: 1 }, signal),
    }),
  };
}

// `port` with the methods `by` names in place of its own.
function override<T extends object>(port: T, by: Partial<T>): T {
  return new Proxy(port, {
    get: (object, key): unknown => {
      if (Object.hasOwn(by, key)) return by[key as keyof T];
      const value: unknown = Reflect.get(object, key, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

export const legalVariant: ExecutorFactory = (options) =>
  createExecutor({
    ...options,
    ports: {
      ...options.ports,
      ...stores(options.ports),
      ...reversing(options.ports),
    },
  });

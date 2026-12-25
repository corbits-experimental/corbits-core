import type { Blobs } from "../../index.ts";
import type { Stores } from "./executor-support.ts";

// What the executors of a scenario did at their ports, one entry each in the
// order the world saw it: `acquire`, `fence` (an append of no events),
// `log <seqs>`, one seq or `<first>-<last>` of a batch, `put` and `ack <inputId>`, each once answered,
// `release` as it is asked, and `call`, `abort` and `answer <intentId>`.
// No executor is bound to another's order, so an expectation is a pattern
// over it, naming only what a rule fixes.

interface Wrapped extends Stores {
  readonly blobs?: Blobs;
}

export function ordered(ports: Wrapped, order: string[]): Wrapped {
  const { logStore, lease, inbox, blobs } = ports;
  const watched: Wrapped = {
    logStore: override(logStore, {
      append: async (req, signal) => {
        const result = await logStore.append(req, signal);
        if (!result.ok) return result;
        const first = result.head - req.events.length + 1;
        if (req.events.length === 0) order.push("fence");
        else order.push(`log ${batchOf(first, result.head)}`);
        return result;
      },
    }),
    lease: override(lease, {
      acquire: async (req, signal) => {
        const result = await lease.acquire(req, signal);
        if (result.ok) order.push("acquire");
        return result;
      },
      release: (req, signal) => {
        order.push("release");
        return lease.release(req, signal);
      },
    }),
    inbox: override(inbox, {
      ack: async (req, signal) => {
        await inbox.ack(req, signal);
        for (const id of req.inputIds) order.push(`ack ${id}`);
      },
    }),
  };
  if (blobs === undefined) return watched;
  const put: Blobs["put"] = async (req, signal) => {
    const result = await blobs.put(req, signal);
    order.push("put");
    return result;
  };
  return { ...watched, blobs: { ...blobs, put } };
}

const batchOf = (first: number, last: number): string =>
  first === last ? String(first) : `${String(first)}-${String(last)}`;

// `port` with the methods `by` names in place of its own.
export function override<T extends object>(port: T, by: Partial<T>): T {
  return new Proxy(port, {
    get: (object, key): unknown => {
      if (Object.hasOwn(by, key)) return by[key as keyof T];
      const value: unknown = Reflect.get(object, key, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

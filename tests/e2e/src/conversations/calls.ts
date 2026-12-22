// A conversation testee from a world whose calls are named functions over
// JSON: what the testees of this folder share. `within` bounds a wait, so a
// message that never comes fails its step rather than hanging the run.

import type {
  ConversationTestee,
  Outcome,
  Started,
} from "@corbits-experimental/core-protocol/conformance";

export type Asked = Readonly<Record<string, unknown>>;

export type Op = (asked: Asked, signal: AbortSignal) => Promise<unknown>;

export interface CallWorld {
  readonly calls: Readonly<Record<string, Op>>;
  advance?(ms: number): Promise<void>;
  now?(): number;
  close(): Promise<void>;
}

type Json = Extract<Outcome, { answer: unknown }>["answer"];

const WAIT_MS = 5000;

export function within<T>(what: string, promise: Promise<T>): Promise<T> {
  const { promise: late, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    reject(new Error(`${what} never came`));
  }, WAIT_MS);
  return Promise.race([promise, late]).finally(() => {
    clearTimeout(timer);
  });
}

// What came, in order, for a reader that takes it in order.
export class Queue<T> {
  private readonly held: T[] = [];
  private readonly waiting: ((item: T) => void)[] = [];

  put(item: T): void {
    const next = this.waiting.shift();
    if (next === undefined) this.held.push(item);
    else next(item);
  }

  take(what: string): Promise<T> {
    if (this.held.length > 0) return Promise.resolve(this.held.shift() as T);
    const { promise, resolve } = Promise.withResolvers<T>();
    this.waiting.push(resolve);
    return within(what, promise);
  }
}

const plain = (value: unknown): Json =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value)) as Json);

// What a rejection may say its code in: its own, or its Failure's.
interface Thrown {
  readonly name: string;
  readonly code: unknown;
  readonly failure: { readonly code?: string };
}

function outcomeOf(running: Promise<unknown>): Promise<Outcome> {
  return running.then(
    (answer): Outcome => ({ answer: plain(answer) }),
    (error: unknown): Outcome => {
      const { name, code, failure } = error as Partial<Thrown>;
      if (name === "AbortError") return { refused: ["aborted"] };
      const refused = failure?.code ?? code;
      if (typeof refused === "string") return { refused: [refused] };
      return { refused: ["rejected"] };
    },
  );
}

export function callsTestee(
  implementation: string,
  open: (clock: string | undefined) => CallWorld,
): Omit<ConversationTestee, "hello"> {
  let world: CallWorld | undefined;
  const aborts = new Map<number, AbortController>();
  let next = 0;
  const start = (op: string, asked: Asked, aborted: boolean): Started => {
    const call = world?.calls[op];
    const id = (next += 1);
    if (call === undefined) {
      const unsupported = `${implementation} has no call ${op}`;
      return { id, outcome: Promise.resolve({ unsupported }) };
    }
    const abort = new AbortController();
    if (aborted) abort.abort();
    aborts.set(id, abort);
    const outcome = outcomeOf(call(asked, abort.signal));
    return { id, outcome: outcome.finally(() => aborts.delete(id)) };
  };
  return {
    open: (_port, clock) => {
      world = open(clock);
      return Promise.resolve({});
    },
    another: () => Promise.reject(new Error("one handle is all there is")),
    call: (_handle, op, asked, _bytes, options) =>
      start(op, (asked ?? {}) as Asked, options.aborted === true),
    feed: () => Promise.reject(new Error("no call here takes fed bytes")),
    cancel: (started) => aborts.get(started.id)?.abort(),
    advance: (ms) => world?.advance?.(ms) ?? Promise.resolve(),
    now: () => world?.now?.() ?? Date.now(),
    close: async () => {
      await world?.close();
      world = undefined;
    },
  };
}

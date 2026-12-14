import { DESCRIBED } from "../../internal/ports/describe.ts";
import { chunksOf, decode, isBytes } from "../stepped/bytes.ts";
import { canonical, refusalOf } from "../stepped/canonical.ts";
import {
  TesteeBroke,
  type Json,
  type Outcome,
  type Started,
  type Testee,
} from "../stepped/row.ts";
import { Fault } from "./faults.ts";
import { NODE_OPS } from "./ops.ts";
import { openWorld, type Wire, type Wiring, type World } from "./world.ts";

// The node testee: the stepped-row
// testee contract for rows of port `node`, over a node wired to the
// deployer's four stores. A call names a node operation (`node.erase-run`),
// a fault wrapper operation (`faults.hold`), or a store operation as its
// port description names it (`log-store.append`, `blobs.stat`), which the
// row makes itself, as another party, on the same stores. Every call is on
// the one world `open` made; a handle names nothing more.

// What the testee offers beside `node`: an injected clock, the fault
// wrapper, and pending calls.
const OFFERS = ["clock", "faults", "held"];

const STORE_KEYS: Readonly<Record<string, keyof Wiring>> = {
  "log-store": "logStore",
  lease: "lease",
  inbox: "inbox",
  blobs: "blobs",
};

function native(value: Json): unknown {
  if (isBytes(value) && "base64" in value) return decode(value);
  if (Array.isArray(value)) return value.map((item) => native(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, native(item)]),
  );
}

function streamOf(bytes: Json): ReadableStream<Uint8Array> {
  const { chunks, end } = chunksOf(bytes);
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (end === "close") controller.close();
      else controller.error(new Error("the bytes ended in an error"));
    },
  });
}

type Method = (req: unknown, signal: AbortSignal) => Promise<unknown>;

// A store operation the row makes, or undefined for a name that is none.
function storeCall(
  world: World,
  op: string,
  req: unknown,
  signal: AbortSignal,
): Promise<unknown> | undefined {
  const row = (DESCRIBED as Record<string, { method: string } | undefined>)[op];
  const key = STORE_KEYS[op.split(".")[0] ?? ""];
  if (row === undefined || key === undefined) return undefined;
  const port = world.stores[key] as unknown as Record<string, Method>;
  const method = port[row.method];
  return method === undefined
    ? undefined
    : (Reflect.apply(method, port, [req, signal]) as Promise<unknown>);
}

async function outcomeOf(running: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { answer: await canonical(await running()) };
  } catch (error) {
    if (error instanceof Fault) return { refused: [error.code] };
    return { refused: refusalOf(error) };
  }
}

interface State {
  world?: World | undefined;
  injected?: number | undefined;
  ids: number;
  readonly controllers: Map<number, AbortController>;
}

function call(
  state: State,
  [, op, request, bytes, options]: Parameters<Testee["call"]>,
): Started {
  const id = (state.ids += 1);
  const controller = new AbortController();
  state.controllers.set(id, controller);
  if (options.aborted) controller.abort();
  const { world } = state;
  if (world === undefined) throw new TesteeBroke("no world is open");
  const req = native(request ?? {}) as Record<string, unknown>;
  const full = bytes === undefined ? req : { ...req, bytes: streamOf(bytes) };
  const { signal } = controller;
  const node = NODE_OPS[op];
  if (node !== undefined) {
    return { id, outcome: outcomeOf(() => node(world, req, signal)) };
  }
  const made = storeCall(world, op, full, signal);
  if (made === undefined) {
    return {
      id,
      outcome: Promise.resolve({ unsupported: `no operation ${op}` }),
    };
  }
  return { id, outcome: outcomeOf(() => made) };
}

// A testee over the node `wire` opens; `implementation` names the wiring,
// `wired(log-store=..., lease=..., inbox=..., blobs=...)`, for the report.
export function nodeTestee(wire: Wire, implementation: string): Testee {
  const state: State = { ids: 0, controllers: new Map() };
  const now = (): number => state.injected ?? Date.now();
  const read = (): Date => new Date(now());
  return {
    hello: () =>
      Promise.resolve({ implementation, ports: ["node"], offers: OFFERS }),
    open: async (_port, clock) => {
      state.injected = clock === undefined ? undefined : Date.parse(clock);
      state.world = await openWorld(
        wire,
        clock === undefined ? undefined : read,
      );
      return {};
    },
    another: () =>
      Promise.reject(new TesteeBroke("a node world has one handle")),
    call: (...args) => call(state, args),
    feed: () => Promise.reject(new TesteeBroke("a node world feeds no bytes")),
    cancel: (started) => state.controllers.get(started.id)?.abort(),
    advance: (ms) => {
      if (state.injected === undefined) {
        return new Promise((resolve) => {
          setTimeout(resolve, ms);
        });
      }
      state.injected += ms;
      return Promise.resolve();
    },
    now,
    close: async () => {
      await state.world?.stores.dispose?.();
      state.world = undefined;
      state.controllers.clear();
    },
  };
}

import type { Clock } from "../../internal/clock.ts";
import { PORT_OP_SCHEMAS } from "../../internal/events/port-ops.ts";
import { CRYPTO_DESCRIBED } from "../../internal/ports/describe-crypto.ts";
import { DESCRIBED } from "../../internal/ports/describe.ts";
import { context, sleep, type Harness } from "../cases/support.ts";
import { chunksOf, decode, isBytes } from "./bytes.ts";
import { canonical, refusalOf } from "./canonical.ts";
import {
  TesteeBroke,
  type Json,
  type Outcome,
  type Started,
  type Testee,
} from "./row.ts";

// The in-process testee: a TypeScript port object behind
// the testee interface, so the reference runner plays a conversation on
// any adapter in this process. Operations are called by their method in
// the port description; requests' `{ "base64" }` values become bytes.

export interface Target {
  // A fresh port on a fresh backing, reading time from `clock` when given;
  // `another` opens a second handle on the same backing.
  make(clock?: Clock): Promise<Harness<unknown>>;
  // Whether `make` honours a clock.
  readonly clocked?: boolean;
  readonly fixture?: Json;
  // Capabilities beside the testee's own (a fixture's `reader`, say).
  readonly offers?: readonly string[];
}

type Kind = "store" | "listen" | "crypto" | "driven";

function methods(): Map<string, { method: string; kind: Kind }> {
  const table = new Map<string, { method: string; kind: Kind }>();
  for (const [operation, row] of Object.entries(DESCRIBED)) {
    const kind = row.method === "listen" ? "listen" : "store";
    table.set(operation, { method: row.method, kind });
  }
  for (const [op, row] of Object.entries(CRYPTO_DESCRIBED)) {
    table.set(`crypto.${op}`, { method: row.method, kind: "crypto" });
  }
  for (const [port, ops] of Object.entries(PORT_OP_SCHEMAS)) {
    for (const op of Object.keys(ops)) {
      table.set(`${port}.${op}`, { method: op, kind: "driven" });
    }
  }
  return table;
}

const METHODS = methods();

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

// A stream the runner feeds: no high-water mark, so `reading` settles
// only once the port asks for its first bytes.
function fedStream() {
  const reading = Promise.withResolvers<void>();
  let send: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>(
    {
      start: (controller) => {
        send = controller;
      },
      pull: () => reading.resolve(),
    },
    { highWaterMark: 0 },
  );
  return { stream, reading: reading.promise, send: () => send };
}

type Call = (...args: unknown[]) => Promise<unknown>;

function invoke(
  port: unknown,
  kind: Kind,
  method: string,
  request: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const fn = (port as Record<string, Call | undefined>)[method];
  if (fn === undefined) throw new TypeError(`no ${method} on this port`);
  const bound = fn.bind(port) as Call;
  if (kind === "listen") return bound(signal);
  if (kind === "driven") return bound(request, context(), signal);
  if (kind === "crypto" && request === undefined) return bound(signal);
  return bound(request, signal);
}

async function outcomeOf(running: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { answer: await canonical(await running()) };
  } catch (error) {
    return { refused: refusalOf(error) };
  }
}

const OWN = [
  "another",
  "cancel",
  "held",
  "race",
  "raw-request",
  "fed-bytes",
  "timing",
  "node-ops",
];

// What an in-process testee holds between calls.
interface State {
  readonly target: Target;
  readonly handles: Map<string, unknown>;
  readonly controllers: Map<number, AbortController>;
  readonly feeds: Map<number, ReturnType<typeof fedStream>>;
  harness?: Harness<unknown> | undefined;
  injected?: number | undefined;
  opened: string;
  ids: number;
}

function startCall(
  state: State,
  [handle, op, request, bytes, options]: Parameters<Testee["call"]>,
): Started {
  const id = (state.ids += 1);
  const found = METHODS.get(`${state.opened}.${op}`);
  const controller = new AbortController();
  state.controllers.set(id, controller);
  if (options.aborted) controller.abort();
  const fed = options.fed ? fedStream() : undefined;
  if (fed) state.feeds.set(id, fed);
  const stream =
    fed?.stream ?? (bytes === undefined ? undefined : streamOf(bytes));
  const req = native(request ?? null);
  const full =
    stream === undefined ? req : { ...(req as object), bytes: stream };
  const outcome =
    found === undefined
      ? Promise.resolve({ unsupported: `no operation ${op}` })
      : outcomeOf(() =>
          invoke(
            state.handles.get(handle),
            found.kind,
            found.method,
            request === undefined ? undefined : full,
            controller.signal,
          ),
        );
  return { id, outcome, ...(fed ? { reading: fed.reading } : {}) };
}

async function openOn(
  state: State,
  port: string,
  clock: string | undefined,
): Promise<{ fixture?: Json }> {
  state.opened = port;
  state.injected = clock === undefined ? undefined : Date.parse(clock);
  const read = () => new Date(state.injected ?? Date.now());
  state.harness = await state.target.make(
    clock === undefined ? undefined : read,
  );
  state.handles.set("main", state.harness.port);
  const { fixture } = state.target;
  return fixture === undefined ? {} : { fixture };
}

// A second handle on the backing, as the harness gives it; the harness
// failing to give one is the testee breaking.
async function anotherOn(state: State, handle: string): Promise<void> {
  if (state.harness?.another === undefined) {
    throw new TesteeBroke("a shared case needs the harness to give `another`");
  }
  const other = await state.harness.another().catch((error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
    throw new TesteeBroke(why, { cause: error });
  });
  state.handles.set(handle, other);
}

export function inProcessTestee(
  target: Target,
  implementation = "in-process",
): Testee {
  const state: State = {
    target,
    handles: new Map(),
    controllers: new Map(),
    feeds: new Map(),
    opened: "",
    ids: 0,
  };
  const offers = [
    ...OWN,
    ...(target.clocked ? ["clock"] : []),
    ...(target.offers ?? []),
  ];
  return {
    hello: () => Promise.resolve({ implementation, ports: [], offers }),
    open: (port, clock) => openOn(state, port, clock),
    another: (handle) => anotherOn(state, handle),
    call: (...args) => startCall(state, args),
    feed: (started, bytes, end) => {
      const send = state.feeds.get(started.id)?.send();
      for (const chunk of chunksOf(bytes).chunks) send?.enqueue(chunk);
      if (end) send?.close();
      return Promise.resolve();
    },
    cancel: (started) => state.controllers.get(started.id)?.abort(),
    advance: async (ms) => {
      if (state.injected === undefined) await sleep(ms);
      else state.injected += ms;
    },
    now: () => state.injected ?? Date.now(),
    close: async () => {
      await state.harness?.dispose?.();
      state.harness = undefined;
      state.handles.clear();
    },
  };
}

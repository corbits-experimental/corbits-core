// The hub test rig, shared with tests/e2e: a hub on memory adapters, its
// tokens, and helpers that call it as an operator or an executor would.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  createHub,
  type Authenticate,
  type ExecutorToken,
  type Hub,
  type HubPorts,
} from "@corbits-experimental/core-hub";
import {
  classifyKind,
  type Event,
  type IntegrityScheme,
  type NewEvent,
  type RunId,
  type ServerTransport,
  type SpillOptions,
} from "@corbits-experimental/core-protocol";
// The hub conversation testee, for the stdio testee tests/e2e serves.
export { hubTestee } from "./conversations/hub-testee.ts";
export { typescriptHub } from "./conversations/target.ts";

export const OPERATOR = "operator-token-0123456789";
export const EXECUTOR = "executor-token-0123456789";
// The id the executor token's credential names it by.
export const EXEC = "exec";
// An operator token with a principal id, which the hub records on answers;
// unlike OPERATOR's, its credential may not erase or delete runs.
export const ALICE = "alice-token-0123456789";
// https, as a client given it off loopback must be (rules `wire.tls.*`); the
// requests go to the hub's fetch, never a socket.
export const BASE = "https://hub.test";

export interface TestHub {
  readonly hub: Hub;
  readonly ports: HubPorts;
}

export interface MemoryHubOptions {
  readonly clock?: () => Date;
  // Mints run and event ids; defaults to `id-1`, `id-2`, ...
  readonly ids?: () => string;
  // The stores, to run a second hub process over the first one's.
  readonly ports?: HubPorts;
  // The integrity scheme the hub holds appends to.
  readonly integrity?: IntegrityScheme;
  // How the hub spills to its blob store, in memory as the hub keeps one.
  readonly spill?: SpillOptions;
  readonly maxBlobBytes?: number;
  // Executor credentials beside `exec`, and how the hub identifies a
  // request none of its tokens match.
  readonly executors?: readonly ExecutorToken[];
  readonly authenticate?: Authenticate;
  readonly transports?: readonly ServerTransport[];
}

// The stores a hub needs, in memory; `clock` says when a delayed input
// falls due and a lease runs out.
export function memoryPorts(clock?: () => Date): HubPorts {
  const timed = clock ? { clock } : {};
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(timed),
    inbox: createInboxMemory(timed),
  };
}

export function memoryHub(options: MemoryHubOptions = {}): TestHub {
  const ports: HubPorts = options.ports ?? memoryPorts(options.clock);
  let n = 0;
  const hub = createHub({
    ports,
    tokens: {
      operator: [
        { id: "operator", token: OPERATOR, erase: true },
        { id: "alice", token: ALICE },
      ],
      executor: [
        { id: EXEC, token: EXECUTOR, serves: ["*"] },
        ...(options.executors ?? []),
      ],
    },
    ...(options.authenticate ? { authenticate: options.authenticate } : {}),
    ...(options.transports ? { transports: options.transports } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.integrity ? { integrity: options.integrity } : {}),
    ...(options.spill ? { spill: options.spill } : {}),
    ...(options.maxBlobBytes ? { maxBlobBytes: options.maxBlobBytes } : {}),
    ids:
      options.ids ??
      ((): string => {
        n += 1;
        return `id-${String(n)}`;
      }),
  });
  return { hub, ports };
}

export function request(
  method: string,
  path: string,
  body?: unknown,
  token: string | undefined = OPERATOR,
  signal?: AbortSignal,
): Request {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });
}

// A hub's answer: its status, and its body parsed when it has one.
export async function answerOf<T>(
  response: Response,
): Promise<{ status: number; body: T }> {
  const text = await response.text();
  return {
    status: response.status,
    body: (text === "" ? undefined : JSON.parse(text)) as T,
  };
}

export async function call<T>(
  hub: Hub,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: T }> {
  return answerOf<T>(await hub.fetch(request(method, path, body, token)));
}

// Starts a run as the operator, with a manual trigger and `extra` (a pool).
export async function start(hub: Hub, ref = "p", extra = {}): Promise<RunId> {
  const { body } = await call<{ runId: RunId }>(hub, "POST", "/runs", {
    directorRef: ref,
    trigger: { type: "manual", payload: null },
    ...extra,
  });
  return body.runId;
}

// The runs a claim offers an executor, of `max` at most; `says` is the
// rest of the claim, such as the directors it serves.
export async function claim(
  hub: Hub,
  max = 10,
  says: object = {},
): Promise<RunId[]> {
  const { body } = await call<{ runIds: RunId[] }>(
    hub,
    "POST",
    "/work/claim",
    { format: 1, max, ...says },
    EXECUTOR,
  );
  return body.runIds;
}

export const live = (): AbortSignal => new AbortController().signal;

// A clock standing at the start of 2026 until the test moves it on.
export function clocked(): {
  now: () => Date;
  pass: (ms: number) => void;
  // The time `ms` after the clock's start, as an event writes it.
  at: (ms: number) => string;
} {
  const origin = Date.parse("2026-01-01T00:00:00.000Z");
  let now = origin;
  return {
    now: () => new Date(now),
    pass: (ms) => {
      now += ms;
    },
    at: (ms) => new Date(origin + ms).toISOString(),
  };
}

let counter = 0;

// One event as an executor holding `lease` would append it: a decision
// names a cause, as every decision must.
export function event(
  runId: RunId,
  lease: number,
  kind: string,
  data: unknown,
): NewEvent {
  counter += 1;
  const of = classifyKind(kind);
  const decision =
    of.type !== "unknown" && of.class === "decision" && kind !== "run.started";
  return {
    v: 1,
    runId,
    id: `ev-${String(counter)}`,
    at: new Date().toISOString(),
    ...(decision ? { causationId: "ev-cause" } : {}),
    actor: { executorId: EXEC, lease },
    kind,
    data,
  } as NewEvent;
}

// Acquires the run's lease as an executor would, through the hub.
export async function acquire(hub: Hub, runId: RunId): Promise<number> {
  const { body } = await call<{ ok: boolean; lease: number }>(
    hub,
    "POST",
    "/ports/lease/acquire",
    { runId, executorId: EXEC, ttlMs: 60_000 },
    EXECUTOR,
  );
  if (!body.ok) throw new Error(`lease on ${runId} is held`);
  return body.lease;
}

// The `director.resolved` an executor appends after the hub's `run.started`.
async function resolved(hub: Hub, runId: RunId): Promise<[string, unknown][]> {
  const { body } = await call<Event[]>(
    hub,
    "POST",
    "/ports/log-store/read",
    { runId },
    EXECUTOR,
  );
  const [started] = body;
  if (started === undefined) throw new Error(`${runId} has no log`);
  const { directorRef } = started.data as { directorRef: string };
  return [["director.resolved", { directorRef, directorHash: "sha256-test" }]];
}

// Appends as an executor: acquire, append at the current head, after the
// run's `director.resolved` when it has none yet, release.
export async function appendAs(
  hub: Hub,
  runId: RunId,
  kinds: readonly [string, unknown][],
): Promise<void> {
  const lease = await acquire(hub, runId);
  const head = await call<number>(
    hub,
    "POST",
    "/ports/log-store/head",
    { runId },
    EXECUTOR,
  );
  const first = head.body === 1 ? await resolved(hub, runId) : [];
  const events = [...first, ...kinds].map(([kind, data]) =>
    event(runId, lease, kind, data),
  );
  const appended = await call<{ ok: boolean }>(
    hub,
    "POST",
    "/ports/log-store/append",
    { runId, expectedSeq: head.body, lease, events },
    EXECUTOR,
  );
  if (appended.body.ok !== true) {
    throw new Error(
      `append to ${runId} rejected: ${JSON.stringify(appended.body)}`,
    );
  }
  await call(hub, "POST", "/ports/lease/release", { runId, lease }, EXECUTOR);
}

// Appends straight into the stores, as if the hub died between storing
// the events and doing what they ask, and leaves the lease unfinished.
export async function appendPastHub(
  ports: HubPorts,
  runId: RunId,
  kinds: readonly [string, unknown][],
): Promise<void> {
  const held = await ports.lease.acquire(
    { runId, executorId: EXEC, ttlMs: 60_000 },
    live(),
  );
  if (!held.ok) throw new Error(`lease on ${runId} is held`);
  const { lease } = held;
  const expectedSeq = await ports.logStore.head({ runId }, live());
  const events = kinds.map(([kind, data]) => event(runId, lease, kind, data));
  await ports.logStore.append({ runId, expectedSeq, lease, events }, live());
  await ports.lease.release({ runId, lease, unfinished: true }, live());
}

// A hub behind a real socket, for the tests that prove the HTTP layer.
export function served(hub: Hub): { url: string; stop(): Promise<void> } {
  const server = Bun.serve({ port: 0, fetch: (req) => hub.fetch(req) });
  return { url: server.url.origin, stop: () => server.stop(true) };
}

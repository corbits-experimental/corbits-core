import {
  startRun,
  type Cause,
  type Command,
  type DrivenPortName,
  type Event,
  type Executor,
  type ExecutorFactory,
  type ModulePorts,
  type NewInput,
  type PortContext,
  type PortResult,
  type Ports,
  type PushResult,
  type Director,
  type RunId,
} from "../../index.ts";
import { PORT_OP_SCHEMAS } from "../../internal/events/port-ops.ts";
import { fresh, live } from "./support.ts";

// Scripted driven ports and directors for the executor cases: tiny,
// deterministic stand-ins for the adapters and the SDK, over the log store,
// lease and inbox the fixture provides.

export type Stores = Pick<Ports, "logStore" | "lease" | "inbox">;

// What the executor cases take: fresh stores for each case (memory adapters
// will do; any conforming ones must).
export interface ExecutorFixture {
  stores(): Promise<Stores>;
}

export type Handler = (
  input: unknown,
  signal: AbortSignal,
  context: PortContext,
) => Promise<PortResult<unknown>>;

type Op = (
  input: unknown,
  context: PortContext,
  signal: AbortSignal,
) => Promise<PortResult<unknown>>;

// Calls are routed by "port.op"; an unscripted op is a bug in the case.
export function scriptedPorts(
  handlers: Readonly<Record<string, Handler>>,
): Pick<Ports, DrivenPortName> {
  const call =
    (name: string): Op =>
    (input, context, signal) => {
      const handler = handlers[name];
      if (!handler) throw new Error(`unscripted port call ${name}`);
      return handler(input, signal, context);
    };
  return Object.fromEntries(
    Object.entries(PORT_OP_SCHEMAS).map(([port, ops]) => [
      port,
      Object.fromEntries(
        Object.keys(ops).map((op) => [op, call(`${port}.${op}`)]),
      ),
    ]),
  ) as unknown as Pick<Ports, DrivenPortName>;
}

export const ok =
  (output: unknown = {}): Handler =>
  () =>
    Promise.resolve({ ok: true, output });

// Answers only when aborted, as a driven port must: an "aborted" Failure.
export function hang(seen: { aborted: boolean }): Handler {
  return (_input, signal) =>
    new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        seen.aborted = true;
        resolve({ ok: false, error: { message: "aborted", code: "aborted" } });
      });
    });
}

function key(cause: Cause): string {
  switch (cause.type) {
    case "started":
      return "started";
    case "input":
      return cause.event.data.inputId;
    case "outcome":
      return cause.intent.data.intentId;
  }
}

// Reacts to each cause by key: "started", an intentId or an inputId.
export function scriptedDirector(
  script: Readonly<Record<string, Command[]>>,
  ref = "test/director",
): Director {
  return {
    ref,
    hash: `hash-${ref}`,
    decide: (_state, cause) => script[key(cause)] ?? [],
  };
}

export function issue(
  port: string,
  op: string,
  input: unknown,
  id?: string,
): Command {
  // Built from names a case spells as strings, as a log records them.
  return {
    type: "issue",
    port,
    op,
    input,
    ...(id === undefined ? {} : { intentId: id }),
  } as Command;
}

export function append(kind: string, data: unknown): Command {
  return { type: "append", event: { kind, data } as never };
}

export const listTools = (id?: string): Command =>
  issue("tools", "list", {}, id);

export function signalInput(inputId: string): NewInput {
  return {
    kind: "input.signal",
    data: {
      inputId,
      signalName: "n",
      signalId: "sig",
      payload: {},
    },
  };
}

// A log with everything a rerun legitimately changes taken out: timestamps,
// event ids and actors. Causation is kept as the seq it points at.
export function normalize(events: readonly Event[]): unknown[] {
  const seqOf = new Map(events.map((e) => [e.id, e.seq]));
  return events.map(({ at: _at, id: _id, actor: _actor, ...rest }) => ({
    ...rest,
    ...(rest.causationId === undefined
      ? {}
      : { causationId: seqOf.get(rest.causationId) }),
  }));
}

let counter = 0;
export function counterIds(prefix: string): () => string {
  return () => {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  };
}

export function eventsOf(stores: Stores, runId: RunId): Promise<Event[]> {
  return stores.logStore.read({ runId }, live());
}

export async function kindsOf(stores: Stores, runId: RunId): Promise<string[]> {
  return (await eventsOf(stores, runId)).map((e) => e.kind);
}

// What a node does to start a run, by a principal and
// under labels, which each port call's context carries.
const STARTED_BY = {
  principal: "operator:conformance",
  labels: { suite: "executor" },
} as const;

export async function nodeStart(
  stores: Pick<Ports, "logStore" | "lease" | "inbox">,
  directorRef: string,
  runId: RunId,
): Promise<void> {
  const started = await startRun(
    {
      ports: stores,
      executorId: "hub",
      clock: () => new Date(0),
      ids: () => `${runId}-started`,
    },
    {
      runId,
      directorRef,
      trigger: { type: "manual", payload: {} },
      ...STARTED_BY,
    },
  );
  if (started !== "started") throw new Error(`run ${runId} ${started}`);
}

// A director lookup that knows `director` alone.
export function resolvesOnly(
  director: Director,
): (ref: string) => Promise<Director | undefined> {
  return (ref) => Promise.resolve(ref === director.ref ? director : undefined);
}

export function executorFor(
  make: ExecutorFactory,
  ports: Stores & Partial<Pick<Ports, DrivenPortName>> & ModulePorts,
  director: Director,
  name = "exec-a",
  leaseTtlMs = 1_000,
  failUnresolved = false,
): Executor {
  return make({
    executorId: name,
    ports,
    directors: resolvesOnly(director),
    ids: counterIds(name),
    leaseTtlMs,
    ...(failUnresolved ? { failUnresolved: () => true } : {}),
  });
}

// One run on fresh stores: started as a node would, driven by one executor.
export interface Setup {
  readonly runId: RunId;
  readonly stores: Stores;
  readonly ports: Stores & Pick<Ports, DrivenPortName>;
  readonly executor: Executor;
  events(): Promise<Event[]>;
  kinds(): Promise<string[]>;
  start(): ReturnType<Executor["run"]>;
  push(input: NewInput): Promise<PushResult>;
}

export async function setup(
  make: ExecutorFactory,
  fixture: ExecutorFixture,
  handlers: Readonly<Record<string, Handler>>,
  director: Director,
  leaseTtlMs = 1_000,
): Promise<Setup> {
  const stores = await fixture.stores();
  const runId = fresh("run");
  const ports = { ...scriptedPorts(handlers), ...stores };
  const executor = executorFor(make, ports, director, "exec-a", leaseTtlMs);
  return {
    runId,
    stores,
    ports,
    executor,
    events: () => eventsOf(stores, runId),
    kinds: () => kindsOf(stores, runId),
    start: async () => {
      await nodeStart(stores, director.ref, runId);
      return executor.run(runId);
    },
    push: (input) => stores.inbox.push({ runId, input }, live()),
  };
}

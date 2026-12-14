import {
  createBlobsMemory,
  filledLog,
  MAX_BLOB_BYTES,
  runStates,
  withIntegrity,
  withErasure,
  withSpill,
  type Clock,
  type ExecutorId,
  type Handle,
  type IntegrityScheme,
  type LogReader,
  type Blobs,
  type Ports,
  type RunId,
  type RunStates,
  type ServerTransport,
  type SpillOptions,
} from "@corbits-experimental/core-protocol";
import { randomId, systemClock } from "./ambient.ts";
import { Appends } from "./appends.ts";
import { Changes } from "./changes.ts";
import type { Authenticate } from "./auth.ts";
import type { HubTokens } from "./credentials.ts";
import { offers, Served, type Offers } from "./claims.ts";

// `blobs` keeps the runs' bytes and large payloads: in
// memory unless given, so media works with no configuration. A log that
// outlives the process wants a blob store that does too: what memory held
// reads as absent after a restart.
export type HubPorts = Pick<Ports, "logStore" | "lease" | "inbox"> &
  Partial<Pick<Ports, "blobs">>;

export interface HubOptions {
  readonly ports: HubPorts;
  // Static tokens, tried first; `authenticate` identifies the caller of any
  // other request. A hub takes one or both.
  readonly tokens?: HubTokens;
  readonly authenticate?: Authenticate;
  // Stamps `run.started`, and times the hold on a run a claim offered.
  readonly clock?: Clock;
  // Mints run, event and input ids; each must be a protocol id.
  readonly ids?: () => string;
  // The integrity scheme the node seals its logs with
  // at its door: every event the hub appends, a worker's and its own, is
  // linked and, when it signs, proven here. Workers hold no scheme and
  // send their events bare.
  readonly integrity?: IntegrityScheme;
  // Payloads whose JCS is over `over` bytes (16 KiB unless given) leave
  // the log, whoever wrote them: the hub spills every append before it
  // seals.
  readonly spill?: SpillOptions;
  // The most bytes one blob may hold (64 MiB unless given): a put stating
  // more is refused before any of its bytes is read.
  readonly maxBlobBytes?: number;
  // Transports the hub serves the binding through beside HTTP, which its
  // `fetch` serves; each hands every call to `handle`.
  readonly transports?: readonly ServerTransport[];
  // Told the cause of an answer that does not carry it: a 500, an append
  // answered `owed`, a run a claim could not offer. Default: a line on
  // stderr for each.
  readonly onError?: (error: unknown, runId?: RunId) => void;
}

// Disposing it ends the event streams and long polls it holds open and
// stops the transports it serves, so the server in front of it can stop.
// `fetch` is shaped as the global one.
export interface Hub extends AsyncDisposable {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
  // The node's one entry for a call of the binding, whatever carried it
  //: `fetch` hands it every HTTP call, and each of
  // `transports` every call it receives.
  readonly handle: Handle;
  // What a client, a worker or remote ports in the same process reach the
  // hub with as `token`'s holder: its `fetch` is `hub.fetch`, so `endpoint`
  // names no socket.
  connect(token: string): {
    readonly endpoint: string;
    readonly token: string;
    readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  };
}

// What every route shares, shaped as the protocol's `StartNode` so it starts
// runs as it stands. None of it is a fact about a run that the log does not
// also hold: `states` caches folded runs, `offers` is advice on
// which runs a claim just offered, and `served` which directors claims
// lately named.
export interface HubContext {
  readonly ports: HubPorts & { readonly blobs: Blobs };
  readonly maxBlobBytes: number;
  readonly executorId: ExecutorId;
  readonly clock: Clock;
  readonly ids: () => string;
  // The node's scheme signs: what the door proves is the node's word.
  readonly signing: boolean;
  readonly spill?: SpillOptions;
  readonly onError: (error: unknown, runId?: RunId) => void;
  // The log store read with its blobs' values put back.
  readonly reader: LogReader;
  readonly appends: Appends;
  // The process's one listen loop, which wakes held calls.
  readonly changes: Changes;
  readonly states: RunStates;
  readonly offers: Offers;
  readonly served: Served;
  // Aborted on dispose.
  readonly closing: AbortSignal;
}

// The default `onError`: the cause of an answer that does not carry it.
const report = (error: unknown, runId?: RunId): void => {
  const message = error instanceof Error ? error.message : String(error);
  const run = runId === undefined ? "" : `run ${runId}: `;
  console.error(`hub: ${run}${message}`);
};

// The stores behind the routes: the log store behind `withSpill`, which
// spills and measures every append, the blob store
// behind `withErasure`, which reads erased blobs absent, and with a scheme
// behind `withIntegrity` too, the node's door, which then seals every event
// the hub writes, a worker's and its own alike (§2.4).
export function hubContext(
  options: HubOptions,
  closing: AbortSignal,
): HubContext {
  const { integrity, spill } = options;
  const sealed =
    integrity === undefined
      ? options.ports.logStore
      : withIntegrity(options.ports.logStore, { scheme: integrity });
  const stored = options.ports.blobs ?? createBlobsMemory();
  const blobs = withErasure(stored, options.ports.logStore);
  const ports = {
    ...options.ports,
    blobs,
    logStore: withSpill(sealed, blobs, spill),
  };
  const clock = options.clock ?? systemClock;
  const reader = filledLog(ports.logStore, ports.blobs);
  const onError = options.onError ?? report;
  return {
    // The actor on the `run.started` the hub appends.
    executorId: "hub",
    ports,
    maxBlobBytes: options.maxBlobBytes ?? MAX_BLOB_BYTES,
    clock,
    ids: options.ids ?? randomId,
    signing: integrity?.key !== undefined,
    ...(spill === undefined ? {} : { spill }),
    onError,
    reader,
    appends: new Appends(),
    changes: new Changes(ports, closing, onError),
    states: runStates(reader),
    offers: offers(clock),
    served: new Served(clock),
    closing,
  };
}

// The target of a hub conversation (hub/http-*.jsonl, schema
// hub-conversation.schema.json): a hub at a base URL, and a control channel
// a runner drives beside its HTTP API. Any implementation of the hub's API
// is tested by the same rows once it offers these five operations:
//
//   open(config)    a fresh hub on fresh stores, configured as `config`
//                   says, answering at `base`
//   advance(ms)     moves the hub's clock, and its stores', on by `ms`
//   port(op, with)  calls an operation of the hub's own stores past its
//                   door (`inbox.pull`, `log-store.append`, ...), answering
//                   what the store answers
//   revoke(name)    the application's authenticate stops answering for the
//                   credential named `name`
//   close()         stops the hub and frees its stores
//
// Over another process the channel is one JSON object a line each way,
// `{"op":"open","config":...}` answered `{"base":"http://127.0.0.1:port"}`,
// and so on; the TypeScript hub is the first target, in process (its
// `fetch`) and behind a real localhost socket.

import { createHash } from "node:crypto";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  createHub,
  createServerTransportWebSocket,
  type Authenticate,
  type ExecutorToken,
  type Hub,
  type OperatorToken,
} from "@corbits-experimental/core-hub";
import {
  createBlobsMemory,
  type IntegrityScheme,
  type ServerTransport,
} from "@corbits-experimental/core-protocol";
import { schemeOf } from "./integrity.ts";
import {
  STORES,
  watched,
  type HubFaults,
  type StoreCall,
  type Stores,
} from "./faults.ts";

// A credential as a row states it, with the token the runner minted for it.
export interface Credential {
  readonly role: "operator" | "executor";
  readonly id: string;
  readonly token: string;
  readonly scope?: Record<string, string>;
  readonly erase?: true;
  readonly serves?: readonly string[];
  readonly spawns?: readonly string[];
  readonly pools?: readonly string[];
  readonly sha256?: string | readonly [string, string];
  readonly by?: "token" | "sha256" | "authenticate";
}

export interface HubConfig {
  readonly clock: string;
  readonly credentials: Readonly<Record<string, Credential>>;
  readonly spill?: { readonly over?: number };
  readonly maxBlobBytes?: number;
  readonly faults?: HubFaults;
  // Whether the hub seals its logs, linking each event to the one before,
  // and proves them with a key of its own.
  readonly integrity?: "links" | "signs";
  // The most bytes of puts one WebSocket may have unread.
  readonly maxUnreadBytes?: number;
  // Hub processes over the same stores, each at its own base (default 1).
  readonly processes?: number;
}

export interface OpenHub {
  // The first process's base, and every process's, in order.
  readonly base: string;
  readonly bases: readonly string[];
  // Where the first process serves its WebSocket, when it listens at all.
  readonly websocket?: string;
  fetch(url: string, init: RequestInit): Promise<Response>;
  advance(ms: number): void;
  port(op: string, input: unknown): Promise<unknown>;
  revoke(name: string): void;
  // What the hub asked of its stores since this was last read, in order.
  storeCalls(): StoreCall[];
  close(): Promise<void>;
}

export type HubTarget = (config: HubConfig) => Promise<OpenHub>;

export const sha256Of = (token: string): string =>
  `sha256-${createHash("sha256").update(token).digest("hex")}`;

type Store = Record<string, (input: unknown, signal: AbortSignal) => unknown>;

function secretOf(credential: Credential) {
  if (credential.sha256 !== undefined) return { sha256: credential.sha256 };
  return credential.by === "sha256"
    ? { sha256: sha256Of(credential.token) }
    : { token: credential.token };
}

function tokensOf(credentials: readonly Credential[]) {
  const operator: OperatorToken[] = [];
  const executor: ExecutorToken[] = [];
  for (const c of credentials.filter((one) => one.by !== "authenticate")) {
    const { role: _r, token: _t, by: _b, sha256: _s, ...caller } = c;
    if (c.role === "operator") operator.push({ ...caller, ...secretOf(c) });
    else executor.push({ serves: [], ...caller, ...secretOf(c) });
  }
  return { operator, executor };
}

// The application's authenticate, as a table of the credentials it knows
// and has not been told to stop answering for.
function authenticateOf(
  credentials: readonly Credential[],
  revoked: ReadonlySet<string>,
): Authenticate {
  return ({ token }) => {
    const found = credentials.find(
      (c) => c.by === "authenticate" && c.token === token && !revoked.has(c.id),
    );
    if (found === undefined) return found;
    const { token: _t, by: _b, sha256: _s, ...caller } = found;
    return caller.role === "executor"
      ? { ...caller, role: "executor", serves: caller.serves ?? [] }
      : { ...caller, role: "operator" };
  };
}

function storesOf(clock: () => Date): Stores {
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory({ clock }),
    inbox: createInboxMemory({ clock }),
    blobs: createBlobsMemory(),
  };
}

// An operation of the stores, called as the hub calls it.
function storeCall(ports: Stores, op: string, input: unknown): unknown {
  const [store = "", method = ""] = op.split(".");
  const key = STORES[store];
  const target = (key ? ports[key] : undefined) as Store | undefined;
  const call = target?.[method];
  if (call === undefined) throw new Error(`no store operation ${op}`);
  return call.call(target, input, new AbortController().signal);
}

// The TypeScript hub on memory stores, answering through its own `fetch`
// (`base` names no socket) or, `socket`, behind a localhost port.
export function typescriptHub(socket: boolean): HubTarget {
  return async (config) => {
    const { integrity } = config;
    return opened(config, socket, integrity && (await schemeOf(integrity)));
  };
}

interface Wiring {
  readonly config: HubConfig;
  readonly clock: () => Date;
  readonly stores: Stores;
  readonly revoked: ReadonlySet<string>;
  readonly integrity: IntegrityScheme | undefined;
  // The WebSocket the first process listens on, if any does.
  readonly listening: ServerTransport | undefined;
}

// The hub processes of `config`, all over the one set of stores.
function hubsOf(wiring: Wiring): Hub[] {
  const { config, clock, stores, revoked, integrity, listening } = wiring;
  const { spill, maxBlobBytes } = config;
  const all = Object.values(config.credentials);
  return Array.from({ length: config.processes ?? 1 }, (_, i) =>
    createHub({
      ports: stores,
      tokens: tokensOf(all),
      authenticate: authenticateOf(all, revoked),
      clock,
      // Told to nobody: a row reads what the hub answers.
      onError: () => {},
      ...(listening && i === 0 ? { transports: [listening] } : {}),
      ...(integrity ? { integrity } : {}),
      ...(spill ? { spill } : {}),
      ...(maxBlobBytes ? { maxBlobBytes } : {}),
    }),
  );
}

interface Served {
  readonly bases: readonly string[];
  fetch(url: string, init: RequestInit): Promise<Response>;
  stop(): Promise<unknown>;
}

// The hubs answering, each behind a localhost port or in process, where a
// URL goes to the hub whose base it starts with.
function served(hubs: readonly Hub[], socket: boolean): Served {
  if (socket) {
    const servers = hubs.map((hub) =>
      Bun.serve({ port: 0, fetch: (req) => hub.fetch(req) }),
    );
    return {
      bases: servers.map((server) => server.url.origin),
      fetch: (url, init) => fetch(url, init),
      stop: () => Promise.all(servers.map((server) => server.stop(true))),
    };
  }
  const bases = hubs.map((_, i) =>
    i === 0 ? "https://hub.test" : `https://hub-${String(i + 1)}.test`,
  );
  return {
    bases,
    fetch: (url, init) => {
      const at = bases.findIndex((base) => url.startsWith(base));
      return (hubs[at] ?? hubs[0]!).fetch(new Request(url, init));
    },
    stop: () => Promise.resolve(),
  };
}

function opened(
  config: HubConfig,
  socket: boolean,
  integrity: IntegrityScheme | undefined,
): OpenHub {
  let now = Date.parse(config.clock);
  const clock = (): Date => new Date(now);
  const ports = storesOf(clock);
  let calls: StoreCall[] = [];
  const stores = watched(ports, config.faults ?? {}, (call) => {
    calls.push(call);
  });
  const revoked = new Set<string>();
  const { maxUnreadBytes } = config;
  const listening = socket
    ? createServerTransportWebSocket(maxUnreadBytes ? { maxUnreadBytes } : {})
    : undefined;
  const wiring = { config, clock, stores, revoked, integrity, listening };
  const hubs = hubsOf(wiring);
  const { bases, fetch: ask, stop } = served(hubs, socket);
  return {
    base: bases[0] ?? "",
    bases,
    ...(listening ? { websocket: listening.endpoint } : {}),
    fetch: ask,
    advance: (ms) => {
      now += ms;
    },
    port: (op, input) =>
      Promise.resolve().then(() => storeCall(ports, op, input)),
    revoke: (name) => {
      const id = config.credentials[name]?.id;
      if (id !== undefined) revoked.add(id);
    },
    storeCalls: () => {
      const made = calls;
      calls = [];
      return made;
    },
    close: async () => {
      await stop();
      await Promise.all(hubs.map((hub) => hub[Symbol.asyncDispose]()));
    },
  };
}

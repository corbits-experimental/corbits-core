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
  type Authenticate,
  type ExecutorToken,
  type HubPorts,
  type OperatorToken,
} from "@corbits-experimental/core-hub";
import {
  createBlobsMemory,
  type Blobs,
  type Ports,
} from "@corbits-experimental/core-protocol";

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

// How the hub's blob store misbehaves, by the call: `ignored` keeps what
// it is told to delete or close, as a store keeps a dead writer's bytes,
// `fails-once` fails the first such call, as a node stops part way.
type BlobFault = "ignored" | "fails-once";
export interface HubFaults {
  readonly "blobs.delete"?: BlobFault;
  readonly "blobs.close"?: BlobFault;
}

export interface HubConfig {
  readonly clock: string;
  readonly credentials: Readonly<Record<string, Credential>>;
  readonly spill?: { readonly over?: number };
  readonly maxBlobBytes?: number;
  readonly faults?: HubFaults;
  // Hub processes over the same stores, each at its own base (default 1).
  readonly processes?: number;
}

export interface OpenHub {
  // The first process's base, and every process's, in order.
  readonly base: string;
  readonly bases: readonly string[];
  fetch(url: string, init: RequestInit): Promise<Response>;
  advance(ms: number): void;
  port(op: string, input: unknown): Promise<unknown>;
  revoke(name: string): void;
  close(): Promise<void>;
}

export type HubTarget = (config: HubConfig) => Promise<OpenHub>;

export const sha256Of = (token: string): string =>
  `sha256-${createHash("sha256").update(token).digest("hex")}`;

type Store = Record<string, (input: unknown, signal: AbortSignal) => unknown>;

type Stores = HubPorts & Pick<Ports, "blobs">;

const STORES: Readonly<Record<string, keyof Stores>> = {
  "log-store": "logStore",
  lease: "lease",
  inbox: "inbox",
  blobs: "blobs",
};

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

function faulty(
  raw: Blobs,
  method: "delete" | "close",
  fault: BlobFault | undefined,
): Blobs {
  if (fault === "ignored") return { ...raw, [method]: () => Promise.resolve() };
  if (fault !== "fails-once") return raw;
  let failed = false;
  const fails: Blobs["delete"] & Blobs["close"] = (req, signal) => {
    if (failed) return raw[method](req, signal);
    failed = true;
    return Promise.reject(new Error("the store stopped"));
  };
  return { ...raw, [method]: fails };
}

function storesOf(clock: () => Date, faults: HubFaults = {}): Stores {
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory({ clock }),
    inbox: createInboxMemory({ clock }),
    blobs: faulty(
      faulty(createBlobsMemory(), "delete", faults["blobs.delete"]),
      "close",
      faults["blobs.close"],
    ),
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
  return (config) => Promise.resolve(opened(config, socket));
}

function opened(config: HubConfig, socket: boolean): OpenHub {
  let now = Date.parse(config.clock);
  const clock = (): Date => new Date(now);
  const ports = storesOf(clock, config.faults);
  const named = config.credentials;
  const revoked = new Set<string>();
  const all = Object.values(named);
  const hubs = Array.from({ length: config.processes ?? 1 }, () =>
    createHub({
      ports,
      tokens: tokensOf(all),
      authenticate: authenticateOf(all, revoked),
      clock,
      ...(config.spill ? { spill: config.spill } : {}),
      ...(config.maxBlobBytes ? { maxBlobBytes: config.maxBlobBytes } : {}),
    }),
  );
  const servers = socket
    ? hubs.map((hub) => Bun.serve({ port: 0, fetch: (req) => hub.fetch(req) }))
    : undefined;
  const bases =
    servers?.map((server) => server.url.origin) ??
    hubs.map((_, i) =>
      i === 0 ? "https://hub.test" : `https://hub-${i + 1}.test`,
    );
  // In process, a URL goes to the hub whose base it starts with.
  const local = (url: string): (typeof hubs)[number] =>
    hubs[bases.findIndex((base) => url.startsWith(base))] ?? hubs[0]!;
  return {
    base: bases[0] ?? "",
    bases,
    fetch: (url, init) =>
      servers ? fetch(url, init) : local(url).fetch(new Request(url, init)),
    advance: (ms) => {
      now += ms;
    },
    port: (op, input) =>
      Promise.resolve().then(() => storeCall(ports, op, input)),
    revoke: (name) => {
      const id = named[name]?.id;
      if (id !== undefined) revoked.add(id);
    },
    close: async () => {
      await Promise.all((servers ?? []).map((server) => server.stop(true)));
      await Promise.all(hubs.map((hub) => hub[Symbol.asyncDispose]()));
    },
  };
}

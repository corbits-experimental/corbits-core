import { readFileSync } from "node:fs";
import {
  directorTools,
  required,
  type DirectorTools,
  type Env,
  type Tool,
} from "@corbits-experimental/core-adapter-kit";
import type { WorkOptions } from "@corbits-experimental/core-service";
import type { ModelReply } from "@corbits-experimental/core/testing";
import {
  cborCodec,
  jsonCodec,
  type Crypto,
  type ModuleAdapter,
  type RemotePortsOptions,
} from "@corbits-experimental/core-protocol";

// An agent or a workflow, which may hold its earlier versions.
type Definition = WorkOptions["uses"][number];

// What the module named by DIRECTORS exports: the agents and workflows by
// ref, and for the scripted inference the replies it gives. `tools` are
// for the names no director of the run carries code for. `adapters` holds the adapter of
// each module the directors use, by the module's name.
export interface DirectorModule {
  readonly directors: Readonly<Record<string, Definition>>;
  readonly script?: readonly ModelReply[];
  readonly tools?: readonly Tool[];
  readonly adapters?: Readonly<Record<string, ModuleAdapter>>;
}

// What every choice is built from. What owns processes or connections joins
// `stack`, which the app disposes after the worker.
export interface Wiring {
  readonly env: Env;
  readonly module: DirectorModule;
  readonly stack: AsyncDisposableStack;
  // Only the secrets and isolation adapters use it.
  readonly crypto: Crypto;
}

// The adapters one variable chooses among, by name; the first is the
// default.
export type Choices<T, W = Wiring> = Readonly<Record<string, (wiring: W) => T>>;

// `all`, then their earlier versions and all that any of them starts.
function reached(all: readonly Definition[]): Definition[] {
  const found = new Set(all);
  for (const { previous = [], directors = [] } of found) {
    for (const next of [...previous, ...directors]) found.add(next);
  }
  return [...found];
}

// The module's `tools`, then those the calling run's director carries: what
// a sidecar in this process runs.
export const moduleTools = ({ module }: Wiring): DirectorTools =>
  directorTools(reached(Object.values(module.directors)), module.tools);

export function choose<T, W extends Wiring>(
  wiring: W,
  name: string,
  choices: Choices<T, W>,
  value: string | undefined = wiring.env[name],
): T {
  const picked = choices[value || (Object.keys(choices)[0] ?? "")];
  if (!picked) {
    throw new Error(
      `${name} must be one of ${Object.keys(choices).join(", ")}`,
    );
  }
  return picked(wiring);
}

// `{ [key]: value }` when the variable is set, for an adapter option whose
// default holds otherwise.
export function optional(
  env: Env,
  name: string,
  key: string,
): Record<string, string> {
  const value = env[name];
  return value ? { [key]: value } : {};
}

export function jsonOf<T>(env: Env, name: string, fallback: T): T {
  const value = env[name];
  return value ? (JSON.parse(value) as T) : fallback;
}

export function numberOf(env: Env, name: string): number | undefined {
  const value = env[name];
  if (!value) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError(`${name} must be a number`);
  return number;
}

// `1` or `0`, or undefined when unset so the adapter's default holds.
export function flagOf(env: Env, name: string): boolean | undefined {
  const value = env[name];
  if (!value) return undefined;
  if (value !== "1" && value !== "0") throw new Error(`${name} must be 1 or 0`);
  return value === "1";
}

// The hub and how its token travels, which the worker's claims and every
// port to the hub share: HUB_URL an http(s): or
// ws(s): endpoint, whose scheme chooses the transport, HUB_CODEC `json` or
// `cbor`, HUB_INSECURE=1 to send the token unencrypted off loopback,
// HUB_CA a file holding the hub's CA as PEM, HUB_PIN the `sha256/<base64>`
// of the hub's key.
export function hubOf(env: Env): RemotePortsOptions {
  const insecure = flagOf(env, "HUB_INSECURE");
  const ca = env["HUB_CA"];
  const codec = env["HUB_CODEC"];
  if (codec && codec !== "json" && codec !== "cbor") {
    throw new Error("HUB_CODEC must be one of json, cbor");
  }
  return {
    endpoint: required(env, "HUB_URL"),
    token: required(env, "HUB_TOKEN"),
    ...(codec === "cbor" ? { codec: cborCodec } : {}),
    ...(codec === "json" ? { codec: jsonCodec } : {}),
    ...(insecure === undefined ? {} : { insecure }),
    ...(ca ? { ca: readFileSync(ca, "utf8") } : {}),
    ...optional(env, "HUB_PIN", "pin"),
  };
}

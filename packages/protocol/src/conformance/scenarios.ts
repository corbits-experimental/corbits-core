import { readdirSync, readFileSync } from "node:fs";
import type { Command } from "../internal/modules/director.ts";
import type { PortResult } from "../internal/events/intents.ts";
import type { DrivenPortName } from "../internal/events/port-ops.ts";
import type { NewInput } from "../internal/events/schema.ts";
import type { BlobDescriptor } from "../index.ts";

// The executor scenarios: one JSON
// file per rule of the executor, a scripted world around it and the log it
// must leave. The format is plain JSON so an executor in any language can
// run the same files; these types say what each field holds.

// One event as a scenario writes it, in the log it starts from and the log it
// expects. `v`, `runId`, `id` and `at` are filled in by rule: the format, the
// scenario's run, `e<seq>` (any unique id in an executor's events) and the
// scenario's clock, or, for a starting event only, its own `at`. `cause` is
// the seq of the event `causationId` names. `blobs` is the envelope's, and
// `v`, in a starting event only, the format it is read back in.
export interface ScenarioEvent {
  readonly seq: number;
  readonly at?: string;
  readonly kind: string;
  readonly actor: { readonly executorId: string; readonly lease: number };
  readonly cause?: number;
  readonly data: unknown;
  readonly blobs?: unknown;
  readonly v?: number;
}

// What the director answers on one `decide` call, in order: the cause it
// must be called with and the state it must see (patterns), then the
// commands it returns, or the message of the Error it throws.
export interface ScenarioDecision {
  readonly cause: unknown;
  readonly state?: unknown;
  readonly commands?: readonly Command[];
  readonly throws?: string;
}

// How one call of an intent's port is answered: `answer` at the next point
// the executor rests (`held`: only at the step answering it), `throws` (the
// op rejects with an Error of that message) at the next rest, or `hang`
// (never; aborted, it answers `aborted`). An `answer`'s `{ "$bytes": <hex>,
// "mediaType" }` is bytes the op hands over. With `reads`, the op first reads
// that blob through its context's bytes and rejects with what the read
// rejects with; `deaf`, it ignores its signal, as a call already on the wire.
export type ScenarioCall =
  | {
      readonly answer: PortResult<unknown>;
      readonly held?: boolean;
      readonly deaf?: boolean;
      readonly reads?: BlobDescriptor;
    }
  | { readonly throws: string }
  | { readonly hang: true };

export interface ScenarioExecutor {
  // false: the run's director does not resolve here.
  readonly resolves?: boolean;
  // The hash this executor's copy of the director carries.
  readonly hash?: string;
  readonly failUnresolved?: boolean;
  // The driven ports it is given; every one when absent.
  readonly ports?: readonly DrivenPortName[];
  // The modules an adapter is given for, each with every op of its module or
  // those it lists; none when absent.
  readonly adapters?: Readonly<Record<string, readonly string[] | true>>;
  // Other hashes its node keeps the director under, for the runs under them.
  readonly previous?: readonly string[];
}

// How a `port.op` of the stores or the lease answers from a `fault` step
// on: as always, by rejecting, by hanging until its signal aborts, or with
// `result`, the store never asked; or, for an append, as always but `owed`.
export type FaultMode =
  "answers" | "rejects" | "hangs" | "owed" | { readonly result: unknown };

export type ScenarioStep =
  | { readonly run: string; readonly result: unknown }
  | { readonly push: NewInput }
  | { readonly answer: string }
  | { readonly expire: true }
  | { readonly fault: Readonly<Record<string, FaultMode>> }
  | { readonly await: string }
  | { readonly wait: number }
  | { readonly stop: string };

// One port call made, field by field as given.
export interface ScenarioCallRecord {
  readonly executor?: string;
  readonly port?: string;
  readonly op?: string;
  readonly intentId?: string;
  readonly input?: unknown;
  readonly context?: unknown;
  readonly aborted?: boolean;
}

export interface Scenario {
  readonly id: string;
  // What it shows, in one line (its name, never a citation), and the rules
  // it pins.
  readonly rule: string;
  readonly rules?: readonly string[];
  // No longer written: `rules` names where the spec states it. Kept,
  // optional, so the exported type loses no member.
  readonly section?: string;
  readonly clock: string;
  readonly leaseTtlMs?: number;
  readonly log: readonly ScenarioEvent[];
  readonly director: {
    readonly ref: string;
    readonly hash: string;
    readonly decisions: readonly ScenarioDecision[];
    // The modules it carries, by their names in `modules/schemas.jsonl`.
    readonly modules?: readonly string[];
  };
  // The run's blobs, each stored form as hex by its name; no executor has a
  // blob store when absent.
  readonly blobs?: Readonly<Record<string, string>>;
  readonly executors: Readonly<Record<string, ScenarioExecutor>>;
  readonly calls?: Readonly<Record<string, ScenarioCall | ScenarioCall[]>>;
  readonly steps: readonly ScenarioStep[];
  readonly expect: {
    readonly log: readonly ScenarioEvent[];
    readonly calls?: readonly ScenarioCallRecord[];
    // The ids of the inputs still queued once the scenario is over.
    readonly inbox?: readonly string[];
    readonly releases?: readonly {
      readonly executor: string;
      readonly unfinished: boolean;
    }[];
    // A pattern over what the executors did at their ports, in order.
    readonly order?: unknown;
  };
}

const DIR = new URL("scenarios/", import.meta.url);

// Every scenario, in file name order; a file is named for its scenario's id.
export const executorScenarios: readonly Scenario[] = readdirSync(DIR)
  .filter((file) => file.endsWith(".json"))
  .toSorted()
  .map((file) => {
    const scenario = JSON.parse(
      readFileSync(new URL(file, DIR), "utf8"),
    ) as Scenario;
    if (`${scenario.id}.json` !== file) {
      throw new Error(`${file} holds scenario ${scenario.id}`);
    }
    return scenario;
  });

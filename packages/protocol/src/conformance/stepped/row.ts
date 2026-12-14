// A stepped row: one conversation with a
// port, as data any language reads. The runner (`run.ts`) plays its steps
// against a testee, which only makes one call at a time on a named handle
// and answers in canonical JSON; everything with a rule behind it (binding
// names, matching, paging, races) is the runner's.

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };

export type JsonObject = { [key: string]: Json };

export interface Given {
  // Names the runner mints a unique value for, per run of the row.
  readonly fresh?: readonly string[];
  // Named templates (events, inputs) the steps refer to.
  readonly values?: Readonly<Record<string, Json>>;
  // The injected clock's start; present iff the row requires `clock`.
  readonly clock?: string;
  // Names of X25519 key pairs the runner makes, to seal for or open with.
  readonly keys?: readonly string[];
}

export interface CallStep {
  readonly call: string;
  readonly on?: string;
  readonly with?: Json;
  readonly bytes?: Json;
  readonly answer?: Json;
  readonly refused?: { readonly code?: string };
  readonly saveAs?: string;
  readonly pending?: string;
  readonly signal?: "aborted";
  readonly pages?: "all" | "follow";
  readonly elapsed?: { readonly min?: number; readonly max?: number };
}

export interface AwaitStep {
  readonly await: string;
  readonly answer?: Json;
  readonly refused?: { readonly code?: string };
  readonly within?: number;
  readonly saveAs?: string;
  readonly elapsed?: { readonly min?: number; readonly max?: number };
}

export type Step =
  | CallStep
  | AwaitStep
  | { readonly cancel: string }
  | { readonly feed: string; readonly bytes: Json; readonly end?: "close" }
  | { readonly advance: number }
  | { readonly open: string }
  | {
      readonly race: readonly CallStep[];
      readonly answers: Json;
      readonly saveAs?: string;
    }
  | { readonly check: Json; readonly answer: Json };

export interface SteppedRow {
  readonly id: string;
  readonly name: string;
  readonly rules: readonly string[];
  readonly requires?: readonly string[];
  readonly port: string;
  readonly given?: Given;
  readonly steps: readonly Step[];
}

// What one call came to, in canonical JSON: an answer (absent values are
// null, bytes `{ "base64": ... }`), a refusal by the codes it may be (the
// HTTP binding answers `blob-size` and `invalid-request` alike with 400),
// or `unsupported`, which skips the row.
export type Outcome =
  | { readonly answer: Json }
  | { readonly refused: readonly string[] }
  | { readonly unsupported: string };

export interface Hello {
  readonly implementation: string;
  readonly ports: readonly string[];
  readonly offers: readonly string[];
}

export interface CallOptions {
  // Cancelled before the call is made.
  readonly aborted?: boolean;
  // The call's byte stream stays open for `feed`; `reading` settles once
  // the port has asked for its first bytes.
  readonly fed?: boolean;
}

export interface Started {
  readonly id: number;
  readonly outcome: Promise<Outcome>;
  readonly reading?: Promise<void>;
}

// The thing under test, one call at a time. `open` makes a fresh backing
// for `port` under handle `main`, on an injected clock if `clock` is given
// and the testee offers one, and answers the fixture of a driven port.
export interface Testee {
  hello(): Promise<Hello>;
  open(port: string, clock?: string): Promise<{ fixture?: Json }>;
  another(handle: string): Promise<void>;
  call(
    handle: string,
    op: string,
    request: Json | undefined,
    bytes: Json | undefined,
    options: CallOptions,
  ): Started;
  feed(started: Started, bytes: Json, end: boolean): Promise<void>;
  cancel(started: Started): void;
  advance(ms: number): Promise<void>;
  // The testee's reading of its clock, in ms since the epoch.
  now(): number;
  close(): Promise<void>;
}

// The testee itself cannot do what a row asks (a harness without
// `another`, say): the row neither passes nor fails, the run stops.
export class TesteeBroke extends Error {}

// How one row went, a line of the report.
export interface RowReport {
  readonly row: string;
  readonly rules: readonly string[];
  readonly result: "pass" | "fail" | "skipped";
  readonly step?: number;
  readonly missing?: readonly string[];
  readonly message?: string;
}

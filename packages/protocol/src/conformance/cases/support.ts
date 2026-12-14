import { bytesReader } from "../../internal/blobs/bytes.ts";
import type { PortContext } from "../../internal/ports/driven.ts";

// One conformance case: what it checks, and the check, given a fresh port,
// the suite's fixture and the harness's `another`. Plain async functions, so
// any test runner can bind them; `@corbits-experimental/core-protocol/conformance/bun`
// binds them to bun:test. `rules` names the rules of the spec the case
// checks, by id: `bun run spec` reads them from the source, nothing runs on
// them.
export interface Case<P, F = void> {
  readonly name: string;
  readonly rules?: readonly string[];
  run(port: P, fixture: F, another: () => Promise<P>): Promise<void>;
}

// The port under test and how to release it, if it holds anything. A case
// gets a fresh one and disposes it after, pass or fail. `another` opens a
// second handle on the same backing, as a second process would: only the
// shared cases ask for one, so a store that cannot give one leaves them out.
export interface Harness<P> {
  port: P;
  another?(): Promise<P>;
  dispose?(): Promise<void>;
}

function noSecondHandle(): Promise<never> {
  return Promise.reject(
    new Error("a shared case needs the harness to give `another`"),
  );
}

export type Factory<P> = () => Promise<Harness<P>>;

// How one case went: `error` is what it threw.
export interface CaseReport {
  readonly name: string;
  readonly ok: boolean;
  readonly error?: unknown;
}

async function runOne<P, F>(
  { name, run }: Case<P, F>,
  factory: Factory<P>,
  fixture: F,
): Promise<CaseReport> {
  try {
    const harness = await factory();
    try {
      await run(harness.port, fixture, harness.another ?? noSecondHandle);
    } finally {
      await harness.dispose?.();
    }
    return { name, ok: true };
  } catch (error) {
    return { name, ok: false, error };
  }
}

// Runs each case on a fresh port from `factory`, one at a time (the lease
// and inbox cases depend on timing), disposing it after, and reports each.
// It never rejects for a failing case; any runner can bind it.
export async function runCases<P, F>(
  cases: readonly Case<P, F>[],
  factory: Factory<P>,
  fixture?: F,
): Promise<CaseReport[]> {
  const [first, ...rest] = cases;
  if (first === undefined) return [];
  const report = await runOne(first, factory, fixture as F);
  return [report, ...(await runCases(rest, factory, fixture))];
}

export function live(): AbortSignal {
  return new AbortController().signal;
}

let counter = 0;

// Unique per call so suites hold even against a store shared across tests.
// The prefixes the cases pass keep it within the id character set.
export function fresh(prefix: string): string {
  counter += 1;
  const suffix = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${String(counter)}-${suffix}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// A run that holds no bytes.
export function context(): PortContext {
  const runId = fresh("run");
  const bytes = bytesReader(undefined, runId);
  return { runId, intentId: fresh("intent"), directorRef: "d", bytes };
}

import { readJsonl } from "../golden.ts";
import type { Case } from "../cases/support.ts";
import { inProcessTestee, type Target } from "./in-process.ts";
import type { Json, SteppedRow } from "./row.ts";
import { runRow } from "./run.ts";

// The port suites' cases, each a conversation row played in process on the
// port a case is given, so a suite is its rows and any runner binds them as
// it binds any case.

const HERE = new URL("../conversations/", import.meta.url);

// Capabilities a fixture may lack, leaving the rows that need them out, as
// a case that needs what a fixture does not give passes without it. A
// driven fixture offers each of these it holds a key of, the key written
// kebab-case: an isolation fixture's `reader` tool or `dying` sidecar, a
// tools fixture's `failing`, `notAgain`, `sayingWhen`, `pending`,
// `badArgument` or `hanging` call.
const OPTIONAL: ReadonlySet<string> = new Set([
  "reader",
  "dying",
  "failing",
  "not-again",
  "saying-when",
  "pending",
  "bad-argument",
  "hanging",
]);

const kebab = (key: string): string =>
  key.replaceAll(/[A-Z]/gu, (upper) => `-${upper.toLowerCase()}`);

// What a fixture offers of OPTIONAL.
export function fixtureOffers(fixture: unknown): string[] {
  if (typeof fixture !== "object" || fixture === null) return [];
  return Object.entries(fixture).flatMap(([key, value]) =>
    value !== undefined && OPTIONAL.has(kebab(key)) ? [kebab(key)] : [],
  );
}

// Every row of `files`, paths under conformance/conversations.
export function readRows(...files: string[]): SteppedRow[] {
  return files.flatMap(
    (file) => readJsonl(new URL(file, HERE)) as SteppedRow[],
  );
}

export type Adapt<P, F> = (
  port: P,
  fixture: F,
  another: () => Promise<P>,
) => Target;

// The port as it is, and its fixture if it has one.
export function asIs<P, F>(
  port: P,
  fixture: F,
  another: () => Promise<P>,
): Target {
  return {
    make: () => Promise.resolve({ port, another }),
    ...(fixture === undefined ? {} : { fixture: fixture as Json }),
    offers: fixtureOffers(fixture),
  };
}

export function rowCase<P, F>(row: SteppedRow, adapt: Adapt<P, F>): Case<P, F> {
  return {
    name: row.name,
    run: async (port, fixture, another) => {
      const testee = inProcessTestee(adapt(port, fixture, another));
      const { offers } = await testee.hello();
      const report = await runRow(row, testee, offers);
      const optional = (report.missing ?? []).every((one) => OPTIONAL.has(one));
      if (report.result === "pass") return;
      if (report.result === "skipped" && report.missing && optional) return;
      const where =
        report.step === undefined ? "" : ` at step ${String(report.step)}`;
      throw new Error(
        `${row.id} ${report.result}${where}: ${report.message ?? report.missing?.join(", ") ?? ""}`,
      );
    },
  };
}

// The rows of `files` as cases on the port each is given.
export function rowCases<P, F = void>(
  files: readonly string[],
  adapt: Adapt<P, F> = asIs,
): Case<P, F>[] {
  return readRows(...files).map((row) => rowCase(row, adapt));
}

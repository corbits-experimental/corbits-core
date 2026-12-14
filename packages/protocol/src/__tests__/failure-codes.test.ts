import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { failureOf, problemOf, type FailureCode } from "../index.ts";

const registry = readFileSync(
  join(import.meta.dir, "../conformance/rules/ports/failure.jsonl"),
  "utf8",
);

// The first cell of each row of the table the rule `id` holds: the generated
// spec renders the table from this record.
function codesOf(id: string): string[] {
  const records = registry
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { id?: string; table?: Table });
  const rows = records.find((record) => record.id === id)?.table?.rows ?? [];
  return rows.map(([code = ""]) => code.replaceAll("`", ""));
}

interface Table {
  rows: string[][];
}

// Every code the package produces as a normative one: a code missing from
// the union fails to compile here.
const CODES: Record<FailureCode, true> = {
  interrupted: true,
  aborted: true,
  absent: true,
  "blob-not-held": true,
  "run-closed": true,
  "port-error": true,
  "invalid-output": true,
  "invalid-commands": true,
  "invalid-transition": true,
  "director-error": true,
  "envelope-lost": true,
  "director-not-found": true,
  "invalid-input": true,
  "unserved-module": true,
  "module-version": true,
  "blobs-absent": true,
  "unsupported-format": true,
  "unknown-kind": true,
  "too-large": true,
  "run-ended": true,
  "no-such-run": true,
  "run-exists": true,
  "run-deleted": true,
  "run-busy": true,
  "unknown-module": true,
  "run-live": true,
  "value-in-use": true,
  "schedule-to-start-exceeded": true,
  "unserved-after-start": true,
  "context-overflow": true,
  "rate-limited": true,
  "provider-error": true,
  "invalid-request": true,
  unauthorized: true,
  "not-found": true,
  denied: true,
  "stale-version": true,
  "start-failed": true,
  "sidecar-lost": true,
};

test("`Failure.code` is an open string whose normative codes, the type `FailureCode`, are exactly those the rule lists [failure.codes]", () => {
  expect(codesOf("failure.codes").toSorted()).toEqual(
    Object.keys(CODES).toSorted(),
  );
});

test("problemOf answers a not-found that is no gate's in words that fit any [op.problem-of]", () => {
  const missing = { code: "not-found", message: "run a has no event at seq 9" };
  expect(problemOf(missing)).toEqual({
    status: 404,
    body: { error: "not found", detail: "run a has no event at seq 9" },
  });
});

test("failureOf reads a refusal back through problemOf's table: the code problemOf answered, none for a pair no row names (a 401, a 500), and the detail as its message, or `<error> (<status>)` without one [op.failure-of]", () => {
  for (const code of Object.keys(CODES)) {
    const { status, body } = problemOf({ code, message: "m" });
    if (status === 500) continue;
    expect(failureOf(status, body)).toEqual({ code, message: "m" });
  }
  expect(failureOf(500, { error: "internal error" })).toEqual({
    message: "internal error (500)",
  });
  expect(failureOf(401, { error: "unauthorized", detail: "no token" })).toEqual(
    { message: "no token" },
  );
});

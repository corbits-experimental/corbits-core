import { parse } from "../../internal/events/schema.ts";
import { Failure } from "../../internal/shapes/misc.ts";
import { check } from "./assert.ts";

function describe(result: unknown): string {
  return JSON.stringify(result) ?? String(result);
}

// A driven op's Failure, which must carry `code`.
export function expectFailure(
  result: unknown,
  code: string,
  what: string,
): void {
  const answer = result as { ok?: unknown; error?: unknown } | null;
  check(answer?.ok === false, `${what} did not fail: ${describe(result)}`);
  const error = parse(Failure, answer.error);
  check(error.ok, `${what} failed without a Failure: ${describe(result)}`);
  check(
    error.value.code === code,
    `${what}: expected code ${code}, got ${String(error.value.code)}`,
  );
}

export function expectAborted(result: unknown, what: string): void {
  expectFailure(result, "aborted", `${what} with an aborted signal`);
}

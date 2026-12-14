// The rows of hub/claim-advice.jsonl and hub/keepalive.jsonl: what the
// hub decides from the time it is asked at, its pure functions answering
// each row's `given` (a Map as an object of run id to milliseconds; no
// answer as null).

import { expect, test } from "bun:test";
import type { ExecutorCredential } from "@corbits-experimental/core-protocol";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import {
  holdEndsInMs,
  isHeld,
  offered,
  servesRun,
  type Address,
  type ClaimHeard,
} from "../internal/holds.ts";
import { keepalive } from "../internal/stream.ts";

interface Given {
  readonly fn: "isHeld" | "offered" | "holdEndsInMs" | "servesRun";
  readonly now: number;
  readonly offeredAt?: number;
  readonly at?: Record<string, number> | number[];
  readonly runIds?: string[];
  readonly heard?: (Omit<ClaimHeard, "credential"> & {
    readonly credential: ExecutorCredential;
  })[];
  readonly since?: number;
  readonly run?: Address;
}

function advice(given: Given): unknown {
  const { now } = given;
  switch (given.fn) {
    case "isHeld":
      return isHeld(given.offeredAt, now);
    case "offered": {
      const at = new Map(Object.entries(given.at ?? {}));
      return Object.fromEntries(offered(at, given.runIds ?? [], now));
    }
    case "holdEndsInMs":
      return holdEndsInMs((given.at ?? []) as number[], now) ?? null;
    case "servesRun":
      return servesRun(given.heard ?? [], given.since ?? 0, now, given.run!);
  }
}

const rows = [
  ...readVectors<Given, unknown>("hub/claim-advice.jsonl").map(
    (row) => [row, () => advice(row.given)] as const,
  ),
  ...readVectors<{ since: number; now: number }, unknown>(
    "hub/keepalive.jsonl",
  ).map(
    (row) => [row, () => keepalive(row.given.since, row.given.now)] as const,
  ),
];

for (const [row, answer] of rows) {
  test(row.name, () => {
    expect(match(row.answer, answer(), { matching: "exact" })).toBeUndefined();
  });
}

import { describe, expect, test } from "bun:test";
import { protocolJsonSchema } from "../../scripts/json-schema.ts";
import { goldenLogs, readJsonl } from "../conformance/golden.ts";
import { readVectors } from "../conformance/vectors.ts";
import type { ExecutorOperation } from "../index.ts";
import { filledSlots, slotsOf } from "./schema-coverage.ts";

// Every property of the published event and wire schemas is pinned by a
// fixture another implementation reads: an event's in a
// golden log or a parse/valid row, a body's in a wire or executor-access
// row a hub reads; and every property whose schema narrows its value, by a
// row whose value there it refuses.

const { $defs: defs } = protocolJsonSchema().document;

// The body each executor operation sends, as the wire rows name it.
const BODIES: Readonly<Record<ExecutorOperation, string | undefined>> = {
  "log-store.append": "AppendRequest",
  "log-store.read": "ReadRequest",
  "log-store.head": "HeadRequest",
  "lease.acquire": "AcquireRequest",
  "lease.renew": "RenewRequest",
  "lease.release": "ReleaseRequest",
  "inbox.pull": "PullRequest",
  "inbox.ack": "AckRequest",
  "blobs.put": "PutBlobHead",
  "blobs.get": "GetBlobRequest",
  "blobs.stat": "StatBlobsRequest",
  "work.claim": "ClaimRequest",
  "work.identity": undefined,
};

interface Pinned {
  readonly filled: Set<string>;
  readonly refused: Set<string>;
}

function unpinned(slots: ReturnType<typeof slotsOf>, pinned: Pinned) {
  return {
    absent: [...slots.keys()].filter((slot) => !pinned.filled.has(slot)),
    unrefused: [...slots]
      .filter(([, { constrained }]) => constrained)
      .map(([slot]) => slot)
      .filter((slot) => !pinned.refused.has(slot)),
  };
}

function pinnedBy(
  root: string,
  valid: readonly unknown[],
  refused: readonly unknown[],
): Pinned {
  return {
    filled: new Set(valid.flatMap((v) => [...filledSlots(defs, root, v)])),
    refused: new Set(
      refused.flatMap((v) => [...filledSlots(defs, root, v, true)]),
    ),
  };
}

const eventSlots = slotsOf(defs, "Event");

test("every property of an event is filled by a golden log or a parse/valid row, and each one that narrows its value (a pattern, a bound, an enum, an integer) is refused by a parse/refused row [fixture.parse.coverage.filled][fixture.parse.coverage.refused]", () => {
  const valid = [
    ...Object.values(goldenLogs).flat(),
    ...readVectors("parse/valid.jsonl").map((row) => row.given),
  ];
  const refused = readVectors("parse/refused.jsonl").map((row) => row.given);
  const pinned = pinnedBy("Event", valid, refused);
  expect(unpinned(eventSlots, pinned)).toEqual({ absent: [], unrefused: [] });
});

interface Call {
  readonly operation: ExecutorOperation;
  readonly body: unknown;
}

// One raw request a hub conversation sends: its path names the operation
// (`/ports/log-store/append` is `log-store.append`), its bytes the body.
interface WireStep {
  readonly with: { readonly path: string };
  readonly bytes: { readonly utf8: string };
  readonly refused?: { readonly code: string };
}

function wireCalls(): { ok: boolean; call: Call }[] {
  const files = ["hub/http-wire-integers.jsonl", "hub/http-wire-bodies.jsonl"];
  return files.flatMap((file) =>
    readJsonl(new URL(`../conformance/${file}`, import.meta.url)).flatMap(
      (line) => {
        const steps = (line as { steps: readonly WireStep[] }).steps;
        return steps.flatMap((step) => {
          const code = step.refused?.code;
          if (code !== undefined && code !== "invalid-request") return [];
          const operation = step.with.path
            .replace(/^\/(?:ports\/)?/u, "")
            .replace("/", ".") as ExecutorOperation;
          const body: unknown = JSON.parse(step.bytes.utf8);
          return [{ ok: code === undefined, call: { operation, body } }];
        });
      },
    ),
  );
}

function calls(): { valid: Call[]; refused: Call[] } {
  const wire = wireCalls();
  const access = readVectors<{ call: Call }, unknown>(
    "hub/executor-access.jsonl",
  ).flatMap((row) => {
    const { answer } = row;
    if (answer === "accepted") return [{ ok: true, call: row.given.call }];
    const refusal = answer as { refused?: { code: string } };
    return refusal.refused?.code === "bad request"
      ? [{ ok: false, call: row.given.call }]
      : [];
  });
  const all = [...wire, ...access];
  return {
    valid: all.filter((row) => row.ok).map((row) => row.call),
    refused: all.filter((row) => !row.ok).map((row) => row.call),
  };
}

const bodiesOf = (rows: readonly Call[], operation: string): unknown[] =>
  rows.filter((c) => c.operation === operation).map((c) => c.body);

// What the event schema's own slots pin is counted there.
const eventOwners = new Set([
  "Event",
  ...[...eventSlots.keys()].map((slot) => slot.split("#")[0] ?? ""),
]);

describe("every property of an executor operation's body is filled by a row a hub reads, and each one that narrows its value is refused by one [fixture.parse.coverage.filled][fixture.parse.coverage.refused][op.request.pinned]", () => {
  const { valid, refused } = calls();
  for (const [operation, body] of Object.entries(BODIES)) {
    if (body === undefined) continue;
    test(operation, () => {
      const pinned = pinnedBy(
        body,
        bodiesOf(valid, operation),
        bodiesOf(refused, operation),
      );
      const slots = slotsOf(defs, body, eventOwners);
      expect(unpinned(slots, pinned)).toEqual({ absent: [], unrefused: [] });
    });
  }
});

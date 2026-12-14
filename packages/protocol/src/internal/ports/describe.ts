import { CLOCKED } from "./describe-clocked.ts";
import type { Described, Refusal } from "./describe-types.ts";
import { OPERATIONS, type OperationName } from "./operations.ts";

export type { Answer, Described, Refusal } from "./describe-types.ts";

// Every operation of the storage ports and of crypto as data: its request and answer as defs of
// protocol.schema.json, the codes it may refuse with, and the rules that
// state what it does. `bun run schema` writes schema/ports/<port>.port.json
// from it; port-descriptions.test.ts holds each port's interface to it, so
// a member without a row, or a row without a member, fails to compile.
// Who calls an operation and how it is carried stay `OPERATIONS`'.

const BASIC: readonly Refusal[] = ["invalid-request", "aborted"];
const SAFE_INT = {
  type: "integer",
  minimum: 0,
  maximum: 9_007_199_254_740_991,
};
const NONE = { json: { type: "null" } } as const;

export const DESCRIBED = {
  "log-store.append": {
    method: "append",
    request: "AppendRequest",
    answer: { def: "AppendResult" },
    store: "AppendResult.store",
    idempotent: true,
    refusals: BASIC,
    rules: [
      "log.append.answers",
      "log.append.fencing",
      "log.append.well-formed",
      "log.append.atomic",
      "log.append.idempotent",
      "log.append.lease.current",
      "port.log.append.no-interleave",
      "port.log.owed.never-store",
    ],
  },
  "log-store.read": {
    method: "read",
    request: "ReadRequest",
    answer: { def: "Event", list: true },
    idempotent: true,
    refusals: BASIC,
    rules: [
      "log.read.ordered",
      "port.log.read.max-bytes",
      "port.log.read.max-bytes.one",
    ],
  },
  "log-store.head": {
    method: "head",
    request: "HeadRequest",
    answer: { json: SAFE_INT },
    idempotent: true,
    refusals: BASIC,
    rules: ["log.read.head"],
  },
  "log-store.list-runs": {
    method: "listRuns",
    request: "ListRunsRequest",
    answer: { def: "ListRunsResult" },
    idempotent: true,
    pages: { cursor: "/cursor", items: "/runIds", limit: "/limit" },
    refusals: BASIC,
    rules: [
      "port.log.list.with-events",
      "port.log.list.order",
      "port.log.list.newest",
      "port.log.list.page",
      "port.log.list.cursor",
      "port.log.list.follows",
      "port.log.list.live",
      "port.log.list.labels",
    ],
  },
  "log-store.delete": {
    method: "delete",
    request: "DeleteRunRequest",
    answer: NONE,
    idempotent: true,
    refusals: BASIC,
    rules: [
      "port.log.delete.all",
      "port.log.delete.no-other",
      "port.log.delete.absent",
    ],
  },
  ...CLOCKED,
  "blobs.put": {
    method: "put",
    request: "PutBlobRequestHead",
    answer: { def: "PutBlobResult" },
    idempotent: false,
    bytes: { direction: "in", sizeAt: "/size" },
    refusals: [
      "invalid-request",
      "blob-size",
      "too-large",
      "run-closed",
      "aborted",
    ],
    rules: [
      "blob.salt",
      "blob.size",
      "port.blobs.put.size",
      "port.blobs.put.streams",
      "port.blobs.put.ended",
      "port.blobs.put.errored",
      "port.blobs.put.twice",
      "blob.restore",
      "port.blobs.close.put",
    ],
  },
  "blobs.get": {
    method: "get",
    request: "GetBlobRequest",
    answer: { def: "BlobHead", orNull: true },
    idempotent: true,
    bytes: { direction: "out", sizeAt: "/size" },
    refusals: BASIC,
    rules: [
      "port.blobs.get.absent",
      "port.blobs.get.size-first",
      "port.blobs.get.stored",
      "port.blobs.bytes-exact",
      "blob.one-run",
    ],
  },
  "blobs.stat": {
    method: "stat",
    request: "StatBlobsRequest",
    answer: {
      json: { type: "array", items: { oneOf: [SAFE_INT, { type: "null" }] } },
    },
    idempotent: true,
    refusals: BASIC,
    rules: ["port.blobs.stat", "port.blobs.get.absent"],
  },
  "blobs.delete": {
    method: "delete",
    request: "DeleteBlobsRequest",
    answer: NONE,
    idempotent: true,
    refusals: BASIC,
    rules: [
      "port.blobs.delete.ids",
      "port.blobs.delete.except",
      "port.blobs.delete.all",
      "port.blobs.delete.closed",
      "port.blobs.delete.streaming-put",
    ],
  },
  "blobs.close": {
    method: "close",
    request: "DeleteRunRequest",
    answer: NONE,
    idempotent: true,
    refusals: BASIC,
    rules: [
      "port.blobs.close",
      "port.blobs.close.put",
      "port.blobs.close.sticky",
    ],
  },
} as const satisfies Partial<Record<OperationName, Described>>;

export type DescribedOperation = keyof typeof DESCRIBED;

// The storage port an operation belongs to, and its name within it.
export function portOf(operation: string): { port: string; op: string } {
  const [port = "", op = ""] = operation.split(".");
  return { port, op };
}

// `lease.retire` is in `OPERATIONS` but no member of `Lease`: retiring is
// `release` with `retire`. `work`'s are the binding's, not
// a store's. Neither is described as a port operation.
export const UNDESCRIBED: readonly OperationName[] = OPERATIONS.flatMap(
  (row) => (row.operation in DESCRIBED ? [] : [row.operation]),
);

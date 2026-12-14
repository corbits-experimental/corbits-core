// Every operation of the storage ports and of `work`, who calls it and how
// it is carried. The executor's rows are the remote
// binding, and nothing else is: a node's own row is no remote operation for
// anyone. `bun run conformance` writes conformance/ports/operations.jsonl
// from it, and the door's keys and the binding's routes are read from it.
// `held`: the caller may wait for an answer. `bytes-in` and `bytes-out`:
// the request, or the answer, carries a blob's bytes.
export const OPERATIONS = [
  { operation: "log-store.append", caller: "executor", kind: "unary" },
  { operation: "log-store.read", caller: "executor", kind: "unary" },
  { operation: "log-store.head", caller: "executor", kind: "unary" },
  { operation: "log-store.list-runs", caller: "node", kind: "unary" },
  { operation: "log-store.delete", caller: "node", kind: "unary" },
  { operation: "lease.acquire", caller: "executor", kind: "unary" },
  { operation: "lease.renew", caller: "executor", kind: "unary" },
  { operation: "lease.release", caller: "executor", kind: "unary" },
  { operation: "lease.retire", caller: "node", kind: "unary" },
  { operation: "lease.holder", caller: "node", kind: "unary" },
  { operation: "lease.abandoned", caller: "node", kind: "unary" },
  { operation: "lease.listen", caller: "node", kind: "held" },
  { operation: "inbox.push", caller: "node", kind: "unary" },
  { operation: "inbox.pull", caller: "executor", kind: "held" },
  { operation: "inbox.ack", caller: "executor", kind: "unary" },
  { operation: "inbox.waiting", caller: "node", kind: "unary" },
  { operation: "inbox.listen", caller: "node", kind: "held" },
  { operation: "inbox.delete", caller: "node", kind: "unary" },
  { operation: "inbox.close", caller: "node", kind: "unary" },
  { operation: "blobs.put", caller: "executor", kind: "bytes-in" },
  { operation: "blobs.get", caller: "executor", kind: "bytes-out" },
  { operation: "blobs.stat", caller: "executor", kind: "unary" },
  { operation: "blobs.delete", caller: "node", kind: "unary" },
  { operation: "blobs.close", caller: "node", kind: "unary" },
  { operation: "work.identity", caller: "executor", kind: "unary" },
  { operation: "work.claim", caller: "executor", kind: "held" },
] as const;

export type Operation = (typeof OPERATIONS)[number];
export type OperationName = Operation["operation"];
export type ExecutorOperation = Extract<
  Operation,
  { caller: "executor" }
>["operation"];

// The executor's operations, the remote binding's.
export const EXECUTOR_OPERATIONS = OPERATIONS.flatMap((row) =>
  row.caller === "executor" ? [row.operation] : [],
) as readonly ExecutorOperation[];

// How `operation` is carried: `bytes-in` and `bytes-out` carry raw bytes
// beside their head.
export function kindOf(operation: string): Operation["kind"] | undefined {
  return OPERATIONS.find((row) => row.operation === operation)?.kind;
}

// An operation's route on the binding: `/work/<op>` for `work`'s, else
// `/ports/<port>/<op>`.
export function routeOf(operation: ExecutorOperation): string {
  const [port = "", op = ""] = operation.split(".");
  return port === "work" ? `/work/${op}` : `/ports/${port}/${op}`;
}

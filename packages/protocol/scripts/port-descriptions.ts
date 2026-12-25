import { PORT_OP_SCHEMAS } from "../src/internal/events/port-ops.ts";
import { CRYPTO_DESCRIBED } from "../src/internal/ports/describe-crypto.ts";
import {
  BASIC,
  DESCRIBED,
  portOf,
  type Answer,
  type Described,
} from "../src/internal/ports/describe.ts";
import { OPERATIONS } from "../src/internal/ports/operations.ts";

// The language-neutral description of every port: one
// document per port listing its operations, each one's request and answer
// as defs of protocol.schema.json, the codes it may refuse with and the
// rules that state it. Generated from the operation tables, so it cannot
// drift from the TypeScript; `bun run schema` writes
// schema/ports/<port>.port.json and the protocol's tests fail while one is
// stale.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const SHAPES = "../protocol.schema.json";
const ref = (def: string): Json => ({ $ref: `${SHAPES}#/$defs/${def}` });

function answerOf(answer: Answer): Json {
  if ("json" in answer) return answer.json as Json;
  const one = ref(answer.def);
  if (answer.list) return { type: "array", items: one };
  return answer.orNull ? { oneOf: [one, { type: "null" }] } : one;
}

const CLOCKED = new Set(["lease", "inbox"]);

function document(
  port: string,
  role: "store" | "adapter",
  operations: Json[],
): Json {
  return {
    $schema: "../port.schema.json",
    format: 1,
    port,
    role,
    shapes: "protocol.schema.json",
    clock: CLOCKED.has(port) ? "injected" : "none",
    absent: "null",
    operations,
  };
}

function storageOperation(operation: string, row: Described): Json {
  const { caller, kind } = OPERATIONS.find((o) => o.operation === operation)!;
  return {
    op: portOf(operation).op,
    method: row.method,
    caller,
    carriage: kind,
    idempotent: row.idempotent ?? true,
    ...(row.readsClock ? { readsClock: true } : {}),
    request: row.request === undefined ? null : ref(row.request),
    ...(row.bytes ? { bytes: { ...row.bytes } } : {}),
    answer: answerOf(row.answer),
    ...(row.store ? { narrow: { store: ref(row.store) } } : {}),
    ...(row.pages ? { pages: { ...row.pages } } : {}),
    refusals: [...(row.refusals ?? BASIC)],
    rules: [...row.rules],
  };
}

function storagePorts(): Record<string, Json> {
  const byPort = new Map<string, Json[]>();
  for (const [operation, row] of Object.entries(DESCRIBED)) {
    const { port } = portOf(operation);
    const operations = byPort.get(port) ?? [];
    operations.push(storageOperation(operation, row));
    byPort.set(port, operations);
  }
  return Object.fromEntries(
    [...byPort].map(([port, ops]) => [port, document(port, "store", ops)]),
  );
}

function cryptoPort(): Json {
  const operations = Object.entries(CRYPTO_DESCRIBED).map(
    ([op, row]): Json => ({
      op,
      method: row.method,
      caller: "any",
      carriage: "unary",
      idempotent: row.idempotent,
      request: "request" in row ? (row.request as Json) : null,
      answer: answerOf(row.answer),
      refusals: [...row.refusals],
      rules: [...row.rules],
    }),
  );
  return document("crypto", "adapter", operations);
}

// A driven op never refuses: each failure, `aborted` among them, is a
// `Failure` in its answer, which the log records.
function drivenPort(port: string, table: object): Json {
  const operations = Object.entries(table).map(
    ([op, schema]: [string, { idempotent: boolean }]): Json => ({
      op,
      method: op,
      caller: "executor",
      carriage: "unary",
      idempotent: schema.idempotent,
      request: ref(`PortOps.${port}.${op}.input`),
      answer: {
        oneOf: [
          {
            type: "object",
            required: ["ok", "output"],
            properties: {
              ok: { const: true },
              output: ref(`PortOps.${port}.${op}.output`),
            },
          },
          {
            type: "object",
            required: ["ok", "error"],
            properties: { ok: { const: false }, error: ref("Failure") },
          },
        ],
      },
      refusals: [],
      rules: [`port.suites.driven.${port}`, "port.abort.driven"],
    }),
  );
  return document(port, "adapter", operations);
}

// Every port's description, keyed by port.
export function portDescriptions(): Record<string, Json> {
  const driven = Object.fromEntries(
    Object.entries(PORT_OP_SCHEMAS).map(([port, table]) => [
      port,
      drivenPort(port, table),
    ]),
  );
  return { ...storagePorts(), crypto: cryptoPort(), ...driven };
}

import { expect, test } from "bun:test";
import { readVectors } from "../conformance/vectors.ts";
import { PORT_OPS } from "../index.ts";

// Recovery re-makes an idempotent op from the state it holds, not the state
// as of the intent. conformance/ports/hydrate.jsonl shows
// each idempotent op hydrated from a run's state just after run.started and
// from its state at the end; an op added to PORT_OPS must be added there.
test("every idempotent op of PORT_OPS has a hydrate row from a run's early state and one from its late state, and both answer alike [port.ops.hydrate.idempotent][port.ops.hydrate.added]", () => {
  const rows = readVectors<{ port: string; op: string }, unknown>(
    "ports/hydrate.jsonl",
  ).filter((row) => row.rules?.includes("port.ops.hydrate.idempotent"));
  const ops = PORT_OPS as Record<
    string,
    Record<string, { idempotent: boolean }>
  >;
  const idempotent = Object.entries(ops).flatMap(([port, byOp]) =>
    Object.entries(byOp).flatMap(([op, { idempotent: is }]) =>
      is ? [`${port}.${op}`] : [],
    ),
  );
  const answers = Map.groupBy(
    rows,
    (row) => `${row.given.port}.${row.given.op}`,
  );
  expect([...answers.keys()].toSorted()).toEqual(idempotent.toSorted());
  for (const [op, both] of answers) {
    expect(both.length, op).toBe(2);
    expect(both[0]?.answer, op).toEqual(both[1]?.answer);
  }
});

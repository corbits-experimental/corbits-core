import { describe, expect, test } from "bun:test";
import { goldenLogs } from "../conformance/golden.ts";
import { readVectors } from "../conformance/vectors.ts";
import { DECISIONS } from "../internal/events/decisions.ts";
import { INPUTS } from "../internal/events/inputs.ts";
import { PORT_OP_SCHEMAS } from "../internal/events/port-ops.ts";

// What erasure reads of a log: where each kind holds
// its values, the golden logs an erasure and a hand-off leave, and the
// chain of a fork, sealed for its own run.

type Given = { kind: string; data: unknown };
const FILE = "erasure/positions.jsonl";

describe(FILE, () => {
  test("every kernel kind has a row", () => {
    const kernel = [
      ...Object.keys(DECISIONS),
      ...Object.keys(INPUTS),
      ...Object.entries(PORT_OP_SCHEMAS).flatMap(([port, ops]) =>
        Object.keys(ops).flatMap((op) => [
          `intent.${port}.${op}`,
          `outcome.${port}.${op}`,
        ]),
      ),
    ];
    const rows = new Set(
      readVectors<Given, unknown>(FILE).map((r) => r.given.kind),
    );
    expect(kernel.filter((kind) => !rows.has(kind))).toEqual([]);
  });
});

test("`erased-run`, `handoff-resalted`, `handoff-resalted-child` and `fork-resealed` are the sealed golden logs; that each verifies under the conformance scheme is a row of integrity/verify-log.jsonl [fixture.golden.sealed]", () => {
  const sealed = Object.entries(goldenLogs).filter(([, log]) =>
    log.some((event) => event.prev !== undefined),
  );
  expect(sealed.map(([name]) => name).toSorted()).toEqual([
    "erased-run",
    "fork-resealed",
    "handoff-resalted",
    "handoff-resalted-child",
  ]);
});

// An event's run id is covered by the link the next one carries, so the
// origin's events, its chain as sealed, fail under the fork's run id.

test("blob-name-one-run: across the golden logs no blob name appears in two runs' logs [blob.one-run][fixture.golden.blob-one-run]", () => {
  const runsOf = new Map<string, Set<string>>();
  for (const event of Object.values(goldenLogs).flat()) {
    for (const { blob } of event.blobs ?? []) {
      runsOf.set(blob, (runsOf.get(blob) ?? new Set()).add(event.runId));
    }
  }
  const shared = [...runsOf].filter(([, runs]) => runs.size > 1);
  expect(shared).toEqual([]);
});

const golden = (name: string): (typeof goldenLogs)[string] & object =>
  goldenLogs[name] ?? [];
const blobOf = (name: string, seq: number): string | undefined =>
  golden(name).find((event) => event.seq === seq)?.blobs?.[0]?.blob;

test("`erased-run` ends in a `values.erased` by the node that started the run [fixture.golden.erased-run]", () => {
  const log = golden("erased-run");
  const [first, last] = [log[0], log.at(-1)];
  expect(last?.kind).toBe("values.erased");
  expect(first?.kind).toBe("run.started");
  expect(last?.actor.executorId).toBe(first?.actor.executorId);
});

test("`handoff-resalted` and `handoff-resalted-child` are a parent and its child: the parent's `child.spawned` names the child's run, the child's `run.started` names the parent's, and the input and the output that pass between them are a blob of its own name in each log [fixture.golden.handoff]", () => {
  const [parent, child] = ["handoff-resalted", "handoff-resalted-child"];
  const spawned = golden(parent).find((e) => e.kind === "child.spawned");
  const started = golden(child)[0];
  expect(spawned?.data).toMatchObject({ childRunId: started?.runId });
  expect(started?.data).toMatchObject({
    trigger: { type: "parent", payload: { parentRunId: spawned?.runId } },
  });
  const ended = golden(parent).find((e) => e.kind === "input.childEnded");
  const output = golden(child).at(-1);
  expect(output?.kind).toBe("run.completed");
  const names = [spawned, started, ended, output].map((e) =>
    blobOf(e?.runId === started?.runId ? child : parent, e?.seq ?? 0),
  );
  expect(names.every((name) => typeof name === "string")).toBe(true);
  expect(new Set(names).size).toBe(4);
});

test("`fork-resealed` is a fork of `handoff-resalted`: its copied `run.started` keeps the origin's id and time, under the fork's run id, and names its own copy of the blob [fixture.golden.fork]", () => {
  const [copy, origin] = [
    golden("fork-resealed")[0],
    golden("handoff-resalted")[0],
  ];
  expect(copy?.kind).toBe("run.started");
  expect({ id: copy?.id, at: copy?.at }).toEqual({
    id: origin?.id,
    at: origin?.at,
  });
  expect(copy?.runId).not.toBe(origin?.runId);
  expect(copy?.blobs?.[0]?.path).toBe(origin?.blobs?.[0]?.path);
  const names = [blobOf("fork-resealed", 1), blobOf("handoff-resalted", 1)];
  expect(names.every((name) => typeof name === "string")).toBe(true);
  expect(names[0]).not.toBe(names[1]);
});

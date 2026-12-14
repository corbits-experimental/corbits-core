// Who started a run and what it is for, as startRequested writes it to a
// node's log store. What a child is started with and what its end carries
// are in duties/node.jsonl.

import { expect, test } from "bun:test";
import {
  createBlobsMemory,
  runState,
  startRequested,
  type LogStore,
  type StartNode,
} from "../index.ts";
import { ev, restart } from "./transitions.ts";

const labels = { team: "billing", "ticket.id": "T-7" };

// A node whose log store keeps the one event a start appends.
function starting(): { node: StartNode; appended: () => unknown } {
  let event: unknown;
  const logStore = {
    append: (req: { events: readonly unknown[] }) => {
      [event] = req.events;
      return Promise.resolve({ ok: true, head: 1 });
    },
    read: () => Promise.resolve([]),
    head: () => Promise.resolve(0),
  } as unknown as LogStore;
  const lease = {
    acquire: () => Promise.resolve({ ok: true, lease: 1, expiresAt: "" }),
    release: () => Promise.resolve(),
  } as unknown as StartNode["ports"]["lease"];
  const inbox = undefined as never;
  const node = { ports: { logStore, lease, inbox }, executorId: "hub" };
  return { node, appended: () => event };
}

const manual = { type: "manual", payload: null } as const;

test("startRequested writes the principal and labels its request names on run.started, and the run's status carries them [run.principal.started]", async () => {
  const { node, appended } = starting();
  const req = {
    directorRef: "p",
    trigger: manual,
    principal: "user:ana",
    labels,
  };
  expect(await startRequested(node, { ...req, runId: "r1" })).toEqual({
    ok: true,
    runId: "r1",
  });
  expect(appended()).toMatchObject({
    kind: "run.started",
    data: { directorRef: "p", principal: "user:ana", labels },
  });
  restart();
  const state = runState.fold([ev("run.started", req)]);
  expect(state.status).toMatchObject({ principal: "user:ana", labels });
});

test("labels a run cannot have are refused in words that say the rule [run.start.requested.checks#labels-many][run.start.requested.checks#label-name][run.start.requested.checks#label-value]", async () => {
  const { node } = starting();
  const start = (given: Record<string, string>) =>
    startRequested(node, { directorRef: "p", trigger: manual, labels: given });
  const many = Object.fromEntries(
    Array.from({ length: 17 }, (_, i) => [`l${String(i)}`, "x"]),
  );
  expect(await start(many)).toMatchObject({
    ok: false,
    error: {
      code: "invalid-request",
      message: "a run takes at most 16 labels, not 17",
    },
  });
  expect(await start({ "a b": "x" })).toMatchObject({
    error: {
      message: `label name "a b" must be 1 to 64 letters, digits, ".", "_" or "-"`,
    },
  });
  expect(await start({ team: "" })).toMatchObject({
    error: { message: "label team must have a value of 1 to 256 characters" },
  });
});

test("a ref that is no name is refused, saying why [run.start.requested.checks#director-ref]", async () => {
  const { node, appended } = starting();
  expect(
    await startRequested(node, { directorRef: "Billing", trigger: manual }),
  ).toEqual({
    ok: false,
    error: {
      code: "invalid-request",
      message:
        'directorRef: "Billing" is not a name: it holds an uppercase letter, and names are lowercase',
    },
  });
  expect(appended()).toBeUndefined();
});

const heldBy = (): Promise<{ ok: false; heldBy: string }> =>
  Promise.resolve({ ok: false, heldBy: "x" });

test("startRequested mints the run id it is given none of with node.ids, refuses one that is no run id invalid-request `run id: ...`, and answers run-busy for a run whose lease another executor holds [run.start.requested.mints][run.start.requested.checks#run-id][run.start.requested.answers#busy]", async () => {
  const { node, appended } = starting();
  const req = { directorRef: "p", trigger: manual };
  const minting = { ...node, ids: () => "minted-1" };
  expect(await startRequested(minting, req)).toEqual({
    ok: true,
    runId: "minted-1",
  });
  expect(appended()).toMatchObject({ runId: "minted-1" });
  const refused = await startRequested(node, { ...req, runId: "no/run id" });
  expect(refused).toMatchObject({ error: { code: "invalid-request" } });
  expect(refused.ok ? "" : refused.error.message).toStartWith("run id: ");
  const lease = { ...node.ports.lease, acquire: heldBy };
  const held = { ...node, ports: { ...node.ports, lease } };
  expect(await startRequested(held, { ...req, runId: "r1" })).toEqual({
    ok: false,
    error: { code: "run-busy", message: "run r1 is held by another executor" },
  });
});

test("startRequested adds run.root, the run's own id, to a root start beside its 16 labels, not counted among them [run.labels.root]", async () => {
  const { node, appended } = starting();
  const given = Object.fromEntries(
    Array.from({ length: 16 }, (_, i) => [`l${String(i)}`, "x"]),
  );
  const req = { directorRef: "p", trigger: manual, labels: given };
  expect((await startRequested(node, { ...req, runId: "r1" })).ok).toBe(true);
  expect(appended()).toMatchObject({
    data: { labels: { ...given, "run.root": "r1" } },
  });
});

// A start of run r1 on `given`, with a trigger's payload and maybe sigs.
const startOn = (given: StartNode, payload: unknown, sigs?: object[]) =>
  startRequested(given, {
    directorRef: "p",
    trigger: { type: "manual", payload },
    runId: "r1",
    ...(sigs && { sigs: sigs as never }),
  });

test("startRequested refuses `too-large`, before anything is written, a start whose event would be over 262144 bytes, and its message says why: a node with no blob store is told to give one, a node with one that the event is over even with its payloads there, and either that sigs never leave the log when they alone are over [log.append.bounded.too-large][run.start.requested.too-large][run.start.requested.answers#too-large]", async () => {
  const { node } = starting();
  const over = "run r1's run.started is over the 262144 bytes an event may be";
  const large = "x".repeat(262_144);
  expect(await startOn(node, large)).toEqual({
    ok: false,
    error: {
      code: "too-large",
      message: `${over}: give the node a blob store (ports.blobs) and its trigger's payload leaves the log`,
    },
  });
  expect(await node.ports.logStore.head({ runId: "r1" })).toBe(0);
  const blobs = createBlobsMemory();
  const keeping = { ...node, ports: { ...node.ports, blobs } };
  const kept = await startOn({ ...keeping, spill: { over: 1_000_000 } }, large);
  expect(kept).toMatchObject({
    error: {
      message: `${over}, even with its payloads in the node's blob store`,
    },
  });
  const sigs = Array.from({ length: 8 }, () => ({
    key: `slhdsa-${"A".repeat(88)}`,
    sig: "S".repeat(40_000),
  }));
  expect(await startOn(keeping, null, sigs)).toMatchObject({
    error: {
      code: "too-large",
      message: `${over}: its sigs never leave the log, so no blob store makes room; send fewer or smaller signatures`,
    },
  });
});

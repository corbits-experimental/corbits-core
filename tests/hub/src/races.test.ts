// The node's writes racing another's (rules `log.append.*`, `erase.*`): an
// input pushed while its run is erased, an erasure of the unnamed while a
// stale holder appends, and what a refused input leaves in the blob store.
// Each interleaving is forced by holding one port call until the other
// side has run.

import { expect, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient, HubError } from "@corbits-experimental/core-client";
import {
  createBlobsMemory,
  eraseUnnamed,
  withSpill,
  type Blobs,
  type Inbox,
  type NewInput,
  type RunId,
} from "@corbits-experimental/core-protocol";
import {
  appendAs,
  claim,
  clocked,
  event,
  live,
  memoryHub,
  memoryPorts,
  OPERATOR,
} from "./index.ts";

// A call held where it reached the port: `reached` resolves once it is
// there, and it goes on when the test calls `open`.
function held(): {
  reached: Promise<void>;
  wait: () => Promise<void>;
  open: () => void;
} {
  const arrived = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  return {
    reached: arrived.promise,
    wait: () => {
      arrived.resolve();
      return opened.promise;
    },
    open: () => {
      opened.resolve();
    },
  };
}

// A blob store that remembers every name it put.
function remembering(): { blobs: Blobs; put: string[] } {
  const raw = createBlobsMemory();
  const put: string[] = [];
  const blobs: Blobs = {
    ...raw,
    put: async (req, signal) => {
      const answer = await raw.put(req, signal);
      put.push(answer.blob);
      return answer;
    },
  };
  return { blobs, put };
}

// The names of `names` the run's blobs still hold.
async function stillHeld(
  blobs: Blobs,
  runId: RunId,
  names: readonly string[],
): Promise<string[]> {
  const sizes = await blobs.stat({ runId, ids: [...names] });
  return names.filter((_, i) => sizes[i] !== undefined);
}

const signal = (inputId: string, text: string): NewInput => ({
  kind: "input.signal",
  data: { inputId, signalName: "note", signalId: inputId, payload: { text } },
});

const codeOf = (error: unknown): string => {
  if (!(error instanceof HubError)) throw error;
  return error.failure.code ?? "";
};

test("an input pushed while its run is erased whole leaves nothing queued or put, and is answered no-such-run, as is every later one [erase.run.inputs][erase.run.nothing-left][input.push.closed][input.push.closed.http]", async () => {
  const { blobs, put } = remembering();
  const memory = createInboxMemory();
  const gate = held();
  const inbox: Inbox = {
    ...memory,
    push: async (req, s) => {
      if (req.input.data.inputId === "late") await gate.wait();
      return memory.push(req, s);
    },
  };
  const ports = { ...memoryPorts(), inbox, blobs };
  const { hub } = memoryHub({ ports, spill: { over: 0 } });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("p", { input: "a note" });
  // Accepted on the live run, spilled, and held before the inbox takes it.
  const pushed = client
    .push(runId, signal("late", "My PIN is 4921."))
    .then(() => "queued", codeOf);
  await gate.reached;
  await appendAs(hub, runId, [["run.completed", {}]]);
  await client.erase(runId);
  gate.open();
  expect(await pushed).toBe("no-such-run");
  expect(await memory.pull({ runId, max: 10 })).toEqual([]);
  expect(await stillHeld(blobs, runId, put)).toEqual([]);
  const later = client.push(runId, signal("later", "again"));
  expect(await later.then(() => "queued", codeOf)).toBe("no-such-run");
  expect(await memory.pull({ runId, max: 10 })).toEqual([]);
});

test("an erasure of the unnamed fences the log first: a holder whose lease ran out cannot name a blob between its read and its delete [erase.unnamed.fence]", async () => {
  const clock = clocked();
  const raw = createLogStoreMemory();
  const blobs = createBlobsMemory();
  const logStore = withSpill(raw, blobs, { over: 0 });
  const lease = createLeaseMemory({ clock: clock.now });
  const memory = createInboxMemory({ clock: clock.now });
  const gate = held();
  const inbox: Inbox = {
    ...memory,
    pull: async (req, s) => {
      await gate.wait();
      return memory.pull(req, s);
    },
  };
  const ports = { logStore, lease, inbox, blobs };
  const runId = "unnamed-race" as RunId;
  const taken = await lease.acquire({ runId, executorId: "e", ttlMs: 1_000 });
  if (!taken.ok) throw new Error("lease held");
  const trigger = { type: "manual", payload: { note: "kept" } };
  const started = event(runId, taken.lease, "run.started", {
    directorRef: "p",
    trigger,
  });
  const at = { runId, lease: taken.lease };
  await logStore.append({ ...at, expectedSeq: 0, events: [started] });
  // The holder stalls past its lease; the node takes the run for the sweep.
  clock.pass(2_000);
  const node = {
    ports,
    executorId: "hub",
    states: { forget: (): void => undefined },
  };
  const sweep = eraseUnnamed(node, runId);
  await gate.reached;
  const output = { ref: "text:the holder's late output" };
  const late = event(runId, taken.lease, "run.completed", { output });
  const appended = await logStore.append({
    ...at,
    expectedSeq: 1,
    events: [late],
  });
  gate.open();
  expect(await sweep).toEqual({ ok: true });
  const stored = await raw.read({ runId });
  const named = stored.flatMap((e) => (e.blobs ?? []).map(({ blob }) => blob));
  expect(await stillHeld(blobs, runId, named)).toEqual(named);
  expect(appended).toEqual({ ok: false, error: "LeaseLost" });
});

test("`pushInput` deletes the blobs it spilled for an input the inbox refuses: none is kept [erase.own.push-input]", async () => {
  const { blobs, put } = remembering();
  const memory = createInboxMemory();
  const message = "this inbox takes no notes";
  const inbox: Inbox = {
    ...memory,
    push: (req, s) =>
      req.input.data.inputId === "refused"
        ? Promise.resolve({
            ok: false,
            error: { code: "denied", message },
          })
        : memory.push(req, s),
  };
  const ports = { ...memoryPorts(), inbox, blobs };
  const { hub } = memoryHub({ ports, spill: { over: 0 } });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("p", { input: "a note" });
  const before = put.length;
  const pushed = client.push(runId, signal("refused", "My PIN is 4921."));
  expect(await pushed.then(() => "queued", codeOf)).toBe("denied");
  expect(put.length).toBeGreaterThan(before);
  expect(await stillHeld(blobs, runId, put.slice(before))).toEqual([]);
});

test("an input the node refuses as it ends an unserved run keeps none of the blobs its push spilled [erase.own.settling]", async () => {
  const clock = clocked();
  const { blobs, put } = remembering();
  const ports = { ...memoryPorts(clock.now), blobs };
  const executors = [
    { id: "gpu", token: "gpu-token-0123456789", serves: ["*"], pools: ["gpu"] },
  ];
  const { hub } = memoryHub({
    ports,
    executors,
    clock: clock.now,
    spill: { over: 0 },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("train", {
    input: "a note",
    pool: "gpu",
    scheduleToStartMs: 100,
  });
  const before = put.length;
  await client.push(runId, signal("unserved", "My PIN is 4921."));
  const spilled = put.slice(before);
  expect(spilled).not.toEqual([]);
  clock.pass(100);
  await claim(hub);
  const kinds = (await client.events(runId)).map((e) => e.kind);
  expect(kinds).toEqual(["run.started", "run.failed", "input.refused"]);
  expect(await ports.inbox.pull({ runId, max: 10 }, live())).toEqual([]);
  expect(await stillHeld(blobs, runId, spilled)).toEqual([]);
});

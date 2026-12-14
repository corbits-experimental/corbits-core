// erasure/unnamed.jsonl on the hub (rules `erase.unnamed.*`): an erasure of what
// nothing names, judged on the raw blob store, and a delete of an id with
// no log.

import { expect, test } from "bun:test";
import { createHubClient, HubError } from "@corbits-experimental/core-client";
import {
  bytes,
  createBlobsMemory,
  DeleteShapeError,
  type Blobs,
} from "@corbits-experimental/core-protocol";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import {
  acquire,
  call,
  memoryHub,
  memoryPorts,
  OPERATOR,
  start,
} from "./index.ts";

type Label =
  | "named by the start"
  | "named by a queued input"
  | "a spilled value"
  | "unnamed";

interface Given {
  readonly call: "erase unnamed" | "delete";
  readonly blobs: readonly Label[];
  readonly spill?: "every value";
  readonly store?: "without except";
  readonly log?: "none";
  readonly queued?: number;
}

// The fields of the request a store knew before `except`, which it
// checks closed, so it refuses one with `except`.
const BEFORE: ReadonlySet<string> = new Set(["runId", "ids"]);

// `raw` as a store that does not know `except`, refusing it as the port
// says a store refuses a delete it does not know.
function withoutExcept(raw: Blobs): Blobs {
  return {
    ...raw,
    delete: (req, signal) => {
      const unknown = Object.keys(req).find((key) => !BEFORE.has(key));
      if (unknown !== undefined) {
        const refused = new DeleteShapeError(`${unknown} must be removed`);
        return Promise.reject(refused);
      }
      return raw.delete(req, signal);
    },
  };
}

const content = (label: Label): Uint8Array => new TextEncoder().encode(label);

type Client = ReturnType<typeof createHubClient>;

// Starts run `runId`, its trigger naming bytes when `given` holds those the
// start names, and a value the node may spill; answers what the stored
// `run.started` lists, by label.
async function started(
  client: Client,
  runId: string,
  given: Given,
): Promise<[Label, string][]> {
  const image = given.blobs.includes("named by the start")
    ? { image: bytes(content("named by the start"), "image/png") }
    : {};
  const input = { ...image, note: "a spilled value" };
  await client.start("p", { runId, input });
  const [first] = await client.events(runId, { stored: true });
  return (first?.blobs ?? []).map((entry) => [
    entry.mediaType === undefined ? "a spilled value" : "named by the start",
    entry.blob,
  ]);
}

// An input naming `blob`, queued for run `runId`.
async function naming(client: Client, runId: string, blob: string) {
  const payload = { kind: "blob", blob, mediaType: "image/png", size: 23 };
  const data = {
    inputId: "look",
    signalName: "look",
    signalId: "look-1",
    payload,
  };
  await client.push(runId, { kind: "input.signal", data });
}

// A run holding each of `given.blobs`, by what names it; answers the name
// of each.
async function arranged(given: Given) {
  const raw = createBlobsMemory();
  const blobs = given.store === "without except" ? withoutExcept(raw) : raw;
  const ports = { ...memoryPorts(), blobs };
  const spill = given.spill === "every value" ? { over: 0 } : {};
  const { hub } = memoryHub({ ports, spill });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = "unnamed-run";
  const names = new Map<Label, string>();
  const put = async (label: Label): Promise<string> => {
    const stream = new Blob([content(label)]).stream();
    return (await raw.put({ runId, size: label.length, bytes: stream })).blob;
  };
  if (given.blobs.includes("unnamed"))
    names.set("unnamed", await put("unnamed"));
  if (given.log !== "none") {
    for (const [label, blob] of await started(client, runId, given)) {
      names.set(label, blob);
    }
  }
  if (given.blobs.includes("named by a queued input")) {
    const blob = await put("named by a queued input");
    names.set("named by a queued input", blob);
    await naming(client, runId, blob);
  }
  const early = Array.from({ length: given.queued ?? 0 }, (_, n) => {
    const id = `early-${String(n)}`;
    const data = {
      inputId: id,
      signalName: "early",
      signalId: id,
      payload: {},
    };
    return ports.inbox.push({ runId, input: { kind: "input.signal", data } });
  });
  await Promise.all(early);
  return { client, raw, ports, runId, names };
}

async function judged(given: Given): Promise<unknown> {
  const { client, raw, ports, runId, names } = await arranged(given);
  const done =
    given.call === "delete"
      ? client.delete(runId)
      : client.erase(runId, { unnamed: true });
  // The refusal's code, when the call was refused.
  const answered = await done.then(
    () => ({}),
    (error: unknown) => {
      if (!(error instanceof HubError)) throw error;
      return { refused: { code: error.failure.code } };
    },
  );
  const labels = given.blobs.filter((label) => names.has(label));
  const ids = labels.map((label) => names.get(label) ?? "");
  const sizes = await raw.stat({ runId, ids });
  const kept = labels.filter((_, i) => sizes[i] !== undefined);
  const removed = labels.filter((_, i) => sizes[i] === undefined);
  if (given.call === "erase unnamed") return { ...answered, kept, removed };
  const queued = (await ports.inbox.pull({ runId, max: 10 })).length;
  const starts = await client.start("p", { runId }).then(
    () => true,
    () => false,
  );
  return { ...answered, kept, removed, queued, starts };
}

for (const row of readVectors<Given, unknown>("erasure/unnamed.jsonl")) {
  test(row.name, async () => {
    expect(
      match(row.answer, await judged(row.given), { matching: "exact" }),
    ).toBeUndefined();
  });
}

test("`eraseUnnamed` records nothing: the run's log is after it as it was before [erase.unnamed.records-nothing]", async () => {
  const blobs = ["named by the start", "unnamed"] as const;
  const { client, raw, runId, names } = await arranged({
    call: "erase unnamed",
    blobs,
  });
  const before = await client.events(runId, { stored: true });
  await client.erase(runId, { unnamed: true });
  const unnamed = [names.get("unnamed") ?? ""];
  expect(await raw.stat({ runId, ids: unnamed })).toEqual([undefined]);
  expect(await client.events(runId, { stored: true })).toEqual(before);
});

test("`POST /runs/:id/erase` `{ unnamed: true }` answers 204 with no body, and 409 `run busy` while an executor holds the run's lease [erase.unnamed.http][erase.unnamed.fence.http]", async () => {
  const { hub } = memoryHub({ spill: { over: 0 } });
  const free = await start(hub);
  expect(
    await call(hub, "POST", `/runs/${free}/erase`, { unnamed: true }),
  ).toEqual({
    status: 204,
    body: undefined,
  });
  const held = await start(hub);
  await acquire(hub, held);
  expect(
    await call(hub, "POST", `/runs/${held}/erase`, { unnamed: true }),
  ).toEqual({
    status: 409,
    body: {
      error: "run busy",
      detail: `run ${held} is held by another executor`,
    },
  });
});

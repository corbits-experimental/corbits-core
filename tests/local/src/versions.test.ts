// A deploy of a new version of a director over runs in flight under the old
// one (rules `director-version.*`): kept in `previous`, the old version finishes its
// runs; without it, the new one takes them over and the log says so.

import { expect, test } from "bun:test";
import {
  createLocalRuntime,
  LocalError,
} from "@corbits-experimental/core-local";
import {
  ofKind,
  textRef,
  type Director,
} from "@corbits-experimental/core-protocol";
import { memoryStores } from "./support.ts";

// Waits for a message, then completes saying which version decided.
const version = (hash: string): Director => ({
  ref: "order",
  hash,
  decide: (_state, cause) =>
    cause.type === "input" ? [{ type: "complete", output: textRef(hash) }] : [],
});
const [v0, v1, v2] = [version("v0"), version("v1"), version("v2")];

// A run of v1, parked on its message, on stores a second runtime shares.
async function parked() {
  const ports = memoryStores();
  await using first = createLocalRuntime({ ports });
  const { runId } = await first.run(v1);
  return { ports, runId };
}

async function deployed(
  directors: Director[],
  previous: Director[],
): Promise<{ hashes: string[]; output: unknown }> {
  const { ports, runId } = await parked();
  await using second = createLocalRuntime({ ports, directors, previous });
  await second.send(runId, "go");
  const report = await second.run(runId);
  const events = await second.events(runId);
  const hashes = ofKind(events, "director.resolved").map(
    (e) => e.data.directorHash,
  );
  return { hashes, output: report.state.status.output };
}

test("a run in flight whose node keeps its version in `previous` stays on it [director-version.in-flight.moves]", async () => {
  expect(await deployed([v2], [v1])).toEqual({
    hashes: ["v1"],
    output: textRef("v1"),
  });
});

test("a run in flight whose node does not keep its version in `previous` moves to the current version at its next cause, recorded [director-version.in-flight.moves]", async () => {
  expect(await deployed([v2], [])).toEqual({
    hashes: ["v1", "v2"],
    output: textRef("v2"),
  });
});

test("a sole executor refuses, writing nothing, a run whose ref it holds only at other hashes, and `@corbits-experimental/core-local` throws that refusal from `run` [director-version.sole.other-hashes]", async () => {
  const { ports, runId } = await parked();
  await using second = createLocalRuntime({ ports, previous: [v0] });
  const before = (await second.events(runId)).length;
  await second.send(runId, "go");
  const refused = await second.run(runId).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(LocalError);
  expect((refused as LocalError).failure).toEqual({
    code: "unresolved",
    message: `run ${runId} is under order at v1, which this runtime does not hold: give that version in previous`,
  });
  expect(await second.events(runId)).toHaveLength(before);
});

test("a start's directorHash is a request: the run is decided by the version it names, not the current one, and director.resolved records the hash that decides [run.director-hash.resolved][director-version.start-hash]", async () => {
  await using runtime = createLocalRuntime({ previous: [v1] });
  const runId = await runtime.start(v2, { hash: v1.hash });
  await runtime.send(runId, "go");
  const report = await runtime.run(runId);
  expect(report.state.status.output).toEqual(textRef("v1"));
  const [started, resolved] = await runtime.events(runId);
  expect(started?.data).toMatchObject({ directorHash: "v1" });
  expect([resolved?.kind, resolved?.data]).toEqual([
    "director.resolved",
    { directorRef: "order", directorHash: "v1" },
  ]);
});

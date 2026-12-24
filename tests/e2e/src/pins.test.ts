// Holds what this repository writes for a user's definition: its hash, the
// whole log of a run of it and of the runs that one starts, and every
// request to a model. A run that began under one release goes on under the
// next only where these stay as they are, so a change here is a change for
// every user: make it on purpose, with
//
//   PINS=write bun test tests/e2e/src/pins.test.ts && bunx prettier --write tests/e2e/src/pins.json
//
// A function is hashed by its text as Bun prints it, so another version of
// Bun may change a hash too.

import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { agent, runtime, type Runtime } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import type { Event } from "@corbits-experimental/core-protocol";
import { agents } from "./pins-agents.ts";
import { adapters, type Pinned } from "./pins-parts.ts";
import { workflows } from "./pins-workflows.ts";

interface Pin {
  readonly hash: string | undefined;
  readonly requests: readonly unknown[];
  /** The log of the run and of each it started, by the run's id. */
  readonly logs: Readonly<Record<string, readonly Event[]>>;
}

const FILE = join(import.meta.dir, "pins.json");
const isWriting = process.env["PINS"] === "write";
const START = new Date("2026-01-01T00:00:00Z");
const clock = (): Date => START;
const pinned: Readonly<Record<string, Pinned>> = { ...agents, ...workflows };

async function logsOf(app: Runtime, runId: string): Promise<Pin["logs"]> {
  await app.operator.run(runId);
  const log = await app.operator.events(runId);
  const started = log.flatMap((e) =>
    e.kind === "child.spawned" ? [e.data.childRunId] : [],
  );
  const below = await Promise.all(started.map((id) => logsOf(app, id)));
  return Object.assign({ [runId]: log }, ...below) as Pin["logs"];
}

async function pinOf(one: Pinned): Promise<Pin> {
  const { definition, input, replies = [], act } = one;
  let port: ReturnType<ReturnType<typeof scripted>> | undefined;
  let last = 0;
  await using app = runtime({
    clock,
    // Time stands still, so what waits for it never falls due.
    setTimer: () => () => {},
    ids: () => `id-${String((last += 1))}`,
    executorId: "pins",
    adapters,
    inference: (onDelta) => (port = scripted(replies, { clock })(onDelta)),
  });
  const run = await app.start(definition, input, { runId: "pinned" });
  await act?.(run);
  await run.settled();
  const logs = await logsOf(app, run.id);
  const pin = { hash: definition.hash, requests: port?.requests ?? [], logs };
  return JSON.parse(JSON.stringify(pin)) as Pin;
}

const held = (await Bun.file(FILE).json()) as Readonly<Record<string, Pin>>;
const written: Record<string, Pin> = {};

test.each(Object.entries(pinned))("%s", async (name, one) => {
  const pin = await pinOf(one);
  written[name] = pin;
  if (isWriting) return;
  expect(pin).toEqual(held[name]!);
  // The order of the keys too: a log is read back as the bytes it was.
  expect(JSON.stringify(pin)).toBe(JSON.stringify(held[name]));
});

test("every pin is of a definition that is there", () => {
  expect(Object.keys(isWriting ? written : held)).toEqual(Object.keys(pinned));
});

test("no hash moves when the source of the packages is laid out and named anew", async () => {
  const child = Bun.spawn(["bun", join(import.meta.dir, "pins-rewritten.ts")], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const said = JSON.parse(await new Response(child.stdout).text()) as {
    readonly agent: string;
    readonly hashes: unknown;
  };
  expect(said.agent).not.toBe(agent.toString());
  const all = Object.entries(isWriting ? written : held);
  expect(said.hashes).toEqual(
    Object.fromEntries(all.map(([name, { hash }]) => [name, hash])),
  );
});

afterAll(async () => {
  if (isWriting) await Bun.write(FILE, JSON.stringify(written, null, 2));
});

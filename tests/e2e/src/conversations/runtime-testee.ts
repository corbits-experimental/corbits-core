// Port `runtime`: a node of one process that runs every run itself, on a
// clock of its own where a wait passes at once. Its calls:
//
//   open    {directors?, previous?}  a runtime on the row's stores, the one
//           before it closed: its directors, and older versions it keeps, each
//           a list of {ref, hash, does}, `does` one of `ends` (completes at once), `waits` (sets a timer five
//           seconds out, then completes on it) and `listens` (completes on
//           an input)
//   run     {ref?, runId?, pool?}  starts a run of a director, or goes on
//           with a run, until it settles: {runId, status}
//   send    {runId, input}  a message for a run
//   events  {runId}  its log

import {
  createLocalRuntime,
  virtualTime,
} from "@corbits-experimental/core-local";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { textRef, type Director } from "@corbits-experimental/core-protocol";
import { callsTestee, type Asked, type CallWorld } from "./calls.ts";

const AT = "2026-01-01T00:00:00.000Z";
const DUE = "2026-01-01T00:00:05.000Z";

type Does = "ends" | "waits" | "listens";

const END = { type: "complete", output: textRef("done") } as const;

function director(ref: string, hash: string, does: Does): Director {
  return {
    ref,
    hash,
    decide: (state, cause) => {
      if (does === "ends") return [END];
      if (cause.type === "input") return [END];
      if (does === "listens" || state.timers.length > 0) return [];
      const data = { timerId: "t", at: DUE };
      return [{ type: "append", event: { kind: "timer.set", data } }];
    },
  };
}

const made = (given: unknown): Director[] =>
  ((given ?? []) as { ref: string; hash: string; does: Does }[]).map((d) =>
    director(d.ref, d.hash, d.does),
  );

function world(): CallWorld {
  const ports = {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  };
  const held = new Map<string, Director>();
  let runtime = createLocalRuntime({ ports });
  const opened = async ({ directors, previous }: Asked): Promise<void> => {
    await runtime[Symbol.asyncDispose]();
    held.clear();
    for (const given of made(directors)) held.set(given.ref, given);
    runtime = createLocalRuntime({
      ports,
      directors: [...held.values()],
      previous: made(previous),
      ...virtualTime(AT),
    });
  };
  const run = async ({ ref, runId, ...start }: Asked) => {
    const named = held.get(String(ref));
    const report =
      named === undefined
        ? await runtime.run(String(runId))
        : await runtime.run(named, {
            ...start,
            ...(runId === undefined ? {} : { runId: String(runId) }),
          });
    return { runId: report.runId, status: report.status };
  };
  return {
    calls: {
      open: opened,
      run,
      send: ({ runId, input }) => runtime.send(String(runId), String(input)),
      events: ({ runId }) => runtime.events(String(runId)),
    },
    close: async () => {
      await runtime[Symbol.asyncDispose]();
    },
  };
}

export const runtimeTestee = (): ReturnType<typeof callsTestee> =>
  callsTestee("the local runtime", world);

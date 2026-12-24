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

import { memory } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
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

// Older versions belong to a definition, and a row may hold one with no
// newer of its ref: this one holds them, and no run is of it.
const holding = (previous: readonly Director[]) => ({
  ...director("holder", "h", "ends"),
  previous,
});

function world(): CallWorld {
  const stores = memory();
  const held = new Map<string, Director>();
  let app = testRuntime({ stores, now: AT });
  const opened = async ({ directors, previous }: Asked): Promise<void> => {
    await app[Symbol.asyncDispose]();
    held.clear();
    for (const given of made(directors)) held.set(given.ref, given);
    const uses = [...held.values(), holding(made(previous))];
    app = testRuntime({ stores, uses, now: AT });
  };
  const run = async ({ ref, runId, ...start }: Asked) => {
    const named = held.get(String(ref));
    const report =
      named === undefined
        ? await app.operator.run(String(runId))
        : await app.operator.run(named, {
            ...start,
            ...(runId === undefined ? {} : { runId: String(runId) }),
          });
    return { runId: report.runId, status: report.status };
  };
  return {
    calls: {
      open: opened,
      run,
      send: ({ runId, input }) =>
        app.operator.send(String(runId), String(input)),
      events: ({ runId }) => app.operator.events(String(runId)),
    },
    close: async () => {
      await app[Symbol.asyncDispose]();
    },
  };
}

export const runtimeTestee = (): ReturnType<typeof callsTestee> =>
  callsTestee("the local runtime", world);

import type { RunId } from "../../internal/shapes/ids.ts";
import type { LogStore } from "../../internal/ports/log-store.ts";
import { check, equal } from "./assert.ts";
import { append, batch, follow } from "./log-store-events.ts";
import { fresh, type Case } from "./support.ts";

// A new run with one event.
async function touch(store: LogStore, runId: RunId): Promise<void> {
  const appended = await append(store, runId, 0, 1, batch(runId, 1, 1));
  check(appended.ok, `append to ${runId} was refused`);
}

// Not a conversation: it claims a reader looping until thirty concurrent
// appends finish misses none, which is real concurrency and a loop
// conditioned on progress; the row log-store/listing/follows-interleaved
// checks the same rule on a sequential interleaving.
export const followsWhileAppending: Case<LogStore> = {
  name: "a reader that keeps asking listRuns with the cursor it was given, while others append, misses no run that changes",
  rules: ["port.log.list.follows"],
  run: async (store) => {
    let cursor = (await follow(store, {})).cursor;
    const created = Array.from({ length: 30 }, () => fresh("run"));
    const seen = new Set<string>();
    const appending = { done: false };
    const read = async (): Promise<void> => {
      const page = await follow(store, {}, cursor);
      for (const runId of page.runIds) seen.add(runId);
      cursor = page.cursor;
    };
    const reading = async (): Promise<void> => {
      await read();
      if (!appending.done) await reading();
    };
    const reader = reading();
    await Promise.all(created.map((runId) => touch(store, runId)));
    appending.done = true;
    await reader;
    await read();
    const missed = created.filter((runId) => !seen.has(runId));
    equal(missed, [], "runs the reader never listed");
  },
};

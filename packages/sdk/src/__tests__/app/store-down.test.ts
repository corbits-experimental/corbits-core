// A store that goes down while nobody waits for the run.
import { expect, test } from "bun:test";
import { memory, runtime, workflow } from "../../index.ts";
import type { Stores } from "../../internal/app/runtime/stores.ts";

const waits = workflow({
  name: "waits",
  version: "1",
  *run(flow) {
    yield* flow.approve("go", null, { timeout: "1m" });
  },
});

const down = new Error("the store is down");

// Stores in memory, and what takes them down as a run is next acquired: that
// cycle fails, and so does what is read after it.
function failing(): { stores: Stores; arm: () => void } {
  const { lease, logStore, ...stores } = memory();
  let isArmed = false;
  let isDown = false;
  const up = <T>(call: () => Promise<T>): Promise<T> =>
    isDown ? Promise.reject(down) : call();
  return {
    arm: () => {
      isArmed = true;
    },
    stores: {
      ...stores,
      lease: {
        ...lease,
        acquire: (...given) => {
          isDown ||= isArmed;
          return up(() => lease.acquire(...given));
        },
      },
      logStore: {
        ...logStore,
        head: (...given) => up(() => logStore.head(...given)),
        read: (...given) => up(() => logStore.read(...given)),
      },
    },
  };
}

test("a store that goes down as a timer drives a run stops the runtime, which says so, and not the process", async () => {
  const unhandled: unknown[] = [];
  const hear = (error: unknown): void => void unhandled.push(error);
  process.on("unhandledRejection", hear);
  try {
    const { stores, arm } = failing();
    const due: (() => void)[] = [];
    let now = Date.now();
    await using app = runtime({
      stores,
      clock: () => new Date(now),
      setTimer: (wake) => {
        due.push(wake);
        return () => {};
      },
    });
    const run = await app.start(waits);
    await app.operator.run(run.id);
    arm();
    now += 60_000;
    for (const wake of due) wake();
    await Bun.sleep(50);
    expect(unhandled).toEqual([]);
    await expect(app.operator.run(run.id)).rejects.toThrow(down.message);
  } finally {
    process.off("unhandledRejection", hear);
  }
});

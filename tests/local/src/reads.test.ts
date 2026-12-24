import { expect, test } from "bun:test";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { agent, memory, runtime, tool } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import type { LogStore } from "@corbits-experimental/core-protocol";

// The node reads each event of the log a bounded number of times, however
// long the run: the work grows with the log, not with its square.
test("the events a run's node reads grow linearly with its tool calls", async () => {
  const t = tool({ name: "t", run: () => "r" });
  const eventsRead = async (calls: number): Promise<number> => {
    const store = createLogStoreMemory();
    let read = 0;
    const logStore: LogStore = {
      ...store,
      read: async (req, signal) => {
        const events = await store.read(req, signal);
        read += events.length;
        return events;
      },
    };
    const looping = agent({
      name: "looping",
      instructions: "",
      tools: [t],
      limits: { turnsPerReply: calls + 5 },
    });
    await using app = runtime({
      stores: { ...memory(), logStore },
      inference: scripted([
        ...Array.from({ length: calls }, () => t.calls()),
        "done",
      ]),
    });
    const { runId, status } = await app.operator.run(looping, { input: "x" });
    const events = await app.operator.events(runId);
    expect(status).toBe("completed");
    return read / events.length;
  };
  const small = await eventsRead(20);
  const large = await eventsRead(200);
  expect(large).toBeLessThan(small * 1.5);
  expect(large).toBeLessThan(4);
});

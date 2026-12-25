import { expect, test } from "bun:test";
import type { Event } from "../index.ts";
import { createBlobsMemory, withErasure } from "../index.ts";

test("overlapping reads of a run's blobs fold each event its log gained once", async () => {
  // How often each event was looked at for the values it holds in blobs.
  const looked: number[] = [];
  const log: Event[] = [];
  const grow = (): void => {
    const seq = log.length + 1;
    looked[seq - 1] = 0;
    log.push({
      seq,
      kind: "checkpoint",
      data: { message: "a" },
      get blobs() {
        looked[seq - 1]! += 1;
        return [];
      },
    } as unknown as Event);
  };
  const blobs = withErasure(createBlobsMemory(), {
    read: async ({ fromSeq = 1 }) => {
      const events = log.slice(fromSeq - 1);
      await Bun.sleep(1);
      return events;
    },
  });
  const read = () => blobs.stat({ runId: "r", ids: [] });
  grow();
  await read();
  grow();
  const overlapping = [read(), read()];
  grow();
  // Asked last and answered with one event more than the two before it.
  overlapping.push(read());
  await Promise.all(overlapping);
  await read();
  expect(looked).toEqual([1, 1, 1]);
});

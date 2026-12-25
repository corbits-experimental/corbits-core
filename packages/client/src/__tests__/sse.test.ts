import { expect, test } from "bun:test";
import { reconnecting } from "../internal/sse.ts";

const open = () => Promise.resolve(new Response(""));

test("a stream aborted while the client asks whether it is over ends without the wait before a retry", async () => {
  const stop = new AbortController();
  let abortedAt = 0;
  const done = (): boolean => {
    abortedAt = performance.now();
    stop.abort();
    return false;
  };
  const frames = await Array.fromAsync(reconnecting(open, done, stop.signal));
  expect(frames).toEqual([]);
  expect(performance.now() - abortedAt).toBeLessThan(200);
});

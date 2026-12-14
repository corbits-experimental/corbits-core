// What the hub answers without its cause it tells `onError`, by default a
// line on stderr (rules `hub.claim.*`). How a claim's format is judged is data
// (conformance hub/http-work.jsonl).

import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { Hub } from "@corbits-experimental/core-hub";
import { call, EXECUTOR, memoryHub, memoryPorts } from "./index.ts";

const claim = (
  hub: Hub,
  says: object,
): Promise<{ status: number; body: { error?: string; detail?: string } }> =>
  call(hub, "POST", "/work/claim", { max: 1, ...says }, EXECUTOR);

const stderr = spyOn(console, "error").mockImplementation(() => {});
afterEach(() => stderr.mockClear());
afterAll(() => stderr.mockRestore());

test("a hub tells stderr the cause of a 500, which its answer does not carry [op.problem-of.internal][hub.shape.on-error][hub.shape.on-error.default]", async () => {
  const ports = memoryPorts();
  const { hub } = memoryHub({
    ports: {
      ...ports,
      inbox: {
        ...ports.inbox,
        waiting: () => Promise.reject(new Error("inbox down")),
      },
    },
  });
  expect(await claim(hub, { format: 1 })).toEqual({
    status: 500,
    body: { error: "internal error" },
  });
  expect(stderr).toHaveBeenCalledWith("hub: inbox down");
});

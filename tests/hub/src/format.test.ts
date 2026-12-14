import { expect, test } from "bun:test";
import type { Event } from "@corbits-experimental/core-protocol";
import { call, memoryHub, start } from "./index.ts";

// Rules `format.unknown.*` at the hub: a log it does not read is answered with the
// one typed refusal.

test("a hub answers a log in a format it does not read 409 `unsupported format`, not as a fault [format.unknown.hub][format.unknown.no-state]", async () => {
  const { ports } = memoryHub();
  // A store shared with a newer writer, whose events say format 2.
  const read: typeof ports.logStore.read = async (req, signal) =>
    (await ports.logStore.read(req, signal)).map(
      (e) => Object.assign({}, e, { v: 2 }) as unknown as Event,
    );
  const { hub } = memoryHub({
    ports: { ...ports, logStore: { ...ports.logStore, read } },
  });
  const got = await call(hub, "GET", `/runs/${await start(hub)}`);
  expect([got.status, got.body]).toEqual([
    409,
    {
      error: "unsupported format",
      detail: "seq 1: format 2, and this reader reads up to 1",
    },
  ]);
});

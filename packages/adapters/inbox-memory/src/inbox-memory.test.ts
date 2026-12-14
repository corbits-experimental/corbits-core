import { expect, test } from "bun:test";
import { type Clock, type NewInput } from "@corbits-experimental/core-protocol";
import {
  inboxCases,
  inboxClockCases,
  inboxNodeCases,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createInboxMemory } from "./index.ts";

conformance(
  "inbox-memory",
  () =>
    Promise.resolve({
      port: createInboxMemory(),
    }),
  [...inboxCases, ...inboxNodeCases],
);

const delayed: NewInput = {
  kind: "input.cancel",
  data: { inputId: "later", reason: "test", origin: "operator" },
};

// When a delayed input falls due, by the clock the inbox is given.
conformance(
  "inbox-memory at a clock",
  () =>
    Promise.resolve({ port: (clock: Clock) => createInboxMemory({ clock }) }),
  inboxClockCases,
);

test("inbox-memory's `listen` wakes on the change itself, a push or a delayed input falling due, and not before [adapter.listen.memory]", async () => {
  const inbox = createInboxMemory();
  let woke = false;
  const pushed = inbox.listen(live()).then(() => (woke = true));
  await Bun.sleep(300);
  expect(woke).toBe(false);
  const notBefore = new Date(Date.now() + 50).toISOString();
  await inbox.push({ runId: "run", input: delayed, notBefore }, live());
  await pushed;
  const from = performance.now();
  await inbox.listen(live());
  const waited = performance.now() - from;
  expect(waited).toBeGreaterThanOrEqual(30);
  expect(waited).toBeLessThan(240);
});

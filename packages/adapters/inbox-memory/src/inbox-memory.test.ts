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

// Past the 2^31-1 ms setTimeout takes, a delay fires at once.
const DAYS_30 = 30 * 86_400_000;

test("inbox-memory's `listen` and a held pull do not wake for an input due in 30 days, and wake on a push", async () => {
  const inbox = createInboxMemory();
  const notBefore = new Date(Date.now() + DAYS_30).toISOString();
  await inbox.push({ runId: "run", input: delayed, notBefore }, live());
  let woke = 0;
  const waiting = [
    inbox.listen(live()),
    inbox.pull({ runId: "run", max: 1, waitMs: 2 * DAYS_30 }, live()),
    inbox.pull({ runId: "other", max: 1, waitMs: DAYS_30 }, live()),
  ].map((wait) => wait.then(() => (woke += 1)));
  await Bun.sleep(100);
  expect(woke).toBe(0);
  const input = { ...delayed, data: { ...delayed.data, inputId: "now" } };
  await inbox.push({ runId: "run", input }, live());
  await inbox.push({ runId: "other", input }, live());
  await Promise.all(waiting);
});

import { expect, test } from "bun:test";
import {
  context,
  live,
  messagingCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createMessagingMemory } from "./index.ts";

conformance(
  "messaging-memory",
  () =>
    Promise.resolve({
      port: createMessagingMemory(),
    }),
  messagingCases,
  { message: { to: "a@example.invalid", content: "conformance" } },
);

test("messaging-memory keeps each message it sent in `sent` and returns a distinct receipt for each [adapter.messaging.memory]", async () => {
  const messaging = createMessagingMemory();
  const first = await messaging.send(
    { message: { to: "a@example.invalid", content: "one" } },
    context(),
    live(),
  );
  const second = await messaging.send(
    { message: { to: ["b@example.invalid"], subject: "two" } },
    context(),
    live(),
  );
  expect(messaging.sent).toEqual([
    { to: "a@example.invalid", content: "one" },
    { to: ["b@example.invalid"], subject: "two" },
  ]);
  expect(
    first.ok &&
      second.ok &&
      first.output.receipt.messageId !== second.output.receipt.messageId,
  ).toBe(true);
  await messaging.send(
    { message: { to: "c@example.invalid" } },
    context(),
    AbortSignal.abort(),
  );
  expect(messaging.sent).toHaveLength(2);
});

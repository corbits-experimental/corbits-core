import { expect, test } from "bun:test";
import {
  createBlobsMemory,
  type Inbox,
} from "@corbits-experimental/core-protocol";
import {
  context,
  messagingCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createMessagingHttp } from "./index.ts";

// What `send` posts and how it reads each answer, and what `receive`
// answers and pushes, are data (the conformance corpus's
// providers/http-messaging/send.jsonl and adapters/messaging-http-receive.jsonl,
// run by tests/adapters); here the suite, and an abort, which needs a request
// in flight.

// Pull and ack are not what a messaging touches.
const inbox: Inbox = {
  push: () => Promise.resolve({ ok: true }),
  pull: () => Promise.resolve([]),
  ack: () => Promise.resolve(),
  waiting: () => Promise.resolve([]),
  listen: () => Promise.reject(new Error("unused")),
  delete: () => Promise.reject(new Error("unused")),
  close: () => Promise.reject(new Error("unused")),
};

const WEBHOOK = "https://hub.example.invalid/hook";
const blobs = createBlobsMemory();

conformance(
  "messaging-http",
  () =>
    Promise.resolve({
      port: createMessagingHttp({
        inbox,
        blobs,
        webhookUrl: WEBHOOK,
        fetch: () => Promise.resolve(new Response(null, { status: 200 })),
      }),
    }),
  messagingCases,
  { message: { to: "a@example.invalid", content: "conformance" } },
);

test("an abort during the POST is an aborted Failure", async () => {
  const controller = new AbortController();
  const messaging = createMessagingHttp({
    inbox,
    blobs,
    webhookUrl: WEBHOOK,
    fetch: ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
        controller.abort();
      })) as typeof fetch,
  });
  const result = await messaging.send(
    { message: { to: "a@example.invalid" } },
    context(),
    controller.signal,
  );
  expect(result).toEqual({
    ok: false,
    error: { message: "aborted", code: "aborted" },
  });
});

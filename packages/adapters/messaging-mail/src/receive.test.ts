import { expect, test } from "bun:test";
import { createBlobsMemory } from "@corbits-experimental/core-protocol";
import { createTransport } from "nodemailer";
import { createMessagingMail } from "./index.ts";

// A refusal reaches the caller as the inbox's words, which no row compares;
// how mail is keyed and routed is adapters/messaging-mail-receive.jsonl.
test("messaging-mail's `receive(rawMime)` rejects with the Failure's message when the inbox refuses the mail [adapter.messaging.mail.receive]", async () => {
  const { receive } = createMessagingMail({
    inbox: {
      push: () =>
        Promise.resolve({
          ok: false,
          error: { code: "denied", message: "not signed by its sender" },
        }),
    },
    blobs: createBlobsMemory(),
    smtp: { transport: createTransport({ jsonTransport: true }) },
    from: "agent@example.invalid",
    resolveRun: () => "run-1",
  });
  const mail =
    "From: a@example.invalid\r\nTo: agent@example.invalid\r\n\r\nx\r\n";
  await expect(receive(mail)).rejects.toThrow("not signed by its sender");
});

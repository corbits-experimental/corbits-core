import { expect, test } from "bun:test";
import type { RunId } from "@corbits-experimental/core-protocol";
import {
  bytesReader,
  createBlobsMemory,
  putInto,
  readAll,
  type Attachment,
  type Inbox,
  type NewInput,
  type Messaging,
} from "@corbits-experimental/core-protocol";
import {
  live,
  messagingCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createTransport, type Transporter } from "nodemailer";
import { createMessagingMail } from "./index.ts";

interface Pushed {
  runId: RunId;
  input: NewInput;
}

// Records pushes; pull and ack are not what a transport touches.
function recordingInbox(): Inbox & { pushed: Pushed[] } {
  const pushed: Pushed[] = [];
  return {
    pushed,
    push: (req) => {
      pushed.push(structuredClone(req));
      return Promise.resolve({ ok: true });
    },
    pull: () => Promise.resolve([]),
    ack: () => Promise.resolve(),
    waiting: () => Promise.resolve([]),
    listen: () => Promise.reject(new Error("unused")),
    delete: () => Promise.reject(new Error("unused")),
    close: () => Promise.reject(new Error("unused")),
  };
}

// A nodemailer transport plugin that answers every message with `outcome`,
// or never answers when it is undefined.
function scriptedTransport(outcome?: Error): Transporter {
  return createTransport({
    name: "scripted",
    version: "0",
    send: (_mail, callback) => {
      if (outcome !== undefined) callback(outcome, undefined as never);
    },
  });
}

const RUN = "run-1";
// The run's blobs, which hold what it sends and what it receives.
const blobs = createBlobsMemory();
const bytes = bytesReader(blobs, RUN);
const context = { runId: RUN, intentId: "i", directorRef: "d", bytes };
const FROM = "agent@example.invalid";

conformance(
  "messaging-mail",
  () =>
    Promise.resolve({
      port: createMessagingMail({
        inbox: recordingInbox(),
        blobs,
        smtp: { transport: createTransport({ jsonTransport: true }) },
        from: FROM,
        resolveRun: () => RUN,
      }),
    }),
  messagingCases,
  { message: { to: "a@example.invalid", content: "conformance" } },
);

// How `receive` parses mail is data (the conformance corpus's
// adapters/messaging-mail-receive.jsonl, run by tests/adapters). Sending
// stays here: its MIME carries a fresh boundary, date and Message-ID, and
// how it reads an SMTP failure is nodemailer's error objects.

// A streamTransport that also keeps the raw MIME of each message it builds.
function capturingMail(): {
  mail: ReturnType<typeof createMessagingMail>;
  inbox: ReturnType<typeof recordingInbox>;
  sent: Buffer[];
} {
  const smtp = createTransport({ streamTransport: true, buffer: true });
  const sent: Buffer[] = [];
  const build = smtp.sendMail.bind(smtp);
  smtp.sendMail = (async (options: Parameters<typeof build>[0]) => {
    const info = await build(options);
    if (Buffer.isBuffer(info.message)) sent.push(info.message);
    return info;
  }) as typeof smtp.sendMail;
  const inbox = recordingInbox();
  const mail = createMessagingMail({
    inbox,
    blobs,
    smtp: { transport: smtp },
    from: FROM,
    resolveRun: () => RUN,
  });
  return { mail, inbox, sent };
}

const put = putInto(blobs, RUN);
const ATTACHMENTS = [
  {
    name: "notes.txt",
    ...(await put(Uint8Array.fromBase64("aMOpbGxv"), "text/plain")),
  },
  {
    name: "pixel.png",
    ...(await put(Uint8Array.fromBase64("iVBORw0KGgo="), "image/png")),
  },
];
// What survives the trip unchanged, recipients and attachments aside.
const KEPT = {
  subject: "Héllo",
  content: "line one\nline two",
  replyTo: "desk@example.invalid",
  payload: { kind: "offer", amount: 3 },
  inReplyTo: "parent@example.invalid",
  references: ["root@example.invalid", "parent@example.invalid"],
  correlationId: "corr-1",
};

// Each attachment as its name, media type and bytes, read from the run.
async function contents(attachments: readonly Attachment[] = []) {
  const read = attachments.map(async (a) => ({
    name: a.name,
    mediaType: a.mediaType,
    base64: (await readAll(await bytes.open(a))).toBase64(),
  }));
  return await Promise.all(read);
}

test("messaging-mail sends a message as MIME and reads it back the same: ids bare in the message and `<id>` on the wire, `replyTo` as Reply-To, `payload` as a `payload.json` part, attachments as MIME parts, put into the run anew as they arrive [port.messaging.framing][port.messaging.reply-to][adapter.messaging.mail][adapter.messaging.mail.mime][adapter.messaging.received-attachment]", async () => {
  const { mail, inbox, sent } = capturingMail();
  const to = ["a@example.invalid", "b@example.invalid"];
  const message = {
    to,
    cc: "c@example.invalid",
    ...KEPT,
    attachments: ATTACHMENTS,
  };
  const result = await mail.send({ message }, context, live());
  expect(result.ok && result.output.receipt.status).toBe("queued");
  const raw = sent[0] ?? Buffer.alloc(0);
  expect(raw.toString()).toContain("Interchange-Correlation-ID: corr-1");
  expect(raw.toString()).toContain("In-Reply-To: <parent@example.invalid>");
  expect(raw.toString()).toContain("Reply-To: desk@example.invalid");
  expect(raw.toString()).toContain("filename=payload.json");
  expect(raw.toString()).toContain("filename=notes.txt");

  await mail.receive(new Uint8Array(raw));
  const received = inbox.pushed[0]?.input;
  expect(received?.kind).toBe("input.message");
  const back =
    received?.kind === "input.message" ? received.data.message : undefined;
  expect(back).toMatchObject({ from: FROM, to, cc: ["c@example.invalid"] });
  expect(back).toMatchObject(KEPT);
  // Put into the run anew as they arrive.
  expect(await contents(back?.attachments)).toEqual(
    await contents(ATTACHMENTS),
  );
  expect(result.ok && result.output.receipt.messageId).not.toMatch(/[<>]/u);
  expect(result.ok && back?.messageId).toBe(
    result.ok ? result.output.receipt.messageId : "",
  );
});

test("attachment bytes the run does not hold fail messaging-mail's `send` `absent`, and nothing is sent [port.messaging.attachment.bytes][adapter.messaging.mail.absent]", async () => {
  const { mail, sent } = capturingMail();
  const gone = { ...ATTACHMENTS[0]!, blob: `sha256-${"0".repeat(64)}` };
  const message = { to: "a@example.invalid", attachments: [gone] };
  const result = await mail.send({ message }, context, live());
  expect(result.ok || result.error).toMatchObject({
    code: "absent",
    retryable: false,
  });
  expect(sent).toEqual([]);
});

function sendWith(error: Error): ReturnType<Messaging["send"]> {
  return createMessagingMail({
    inbox: recordingInbox(),
    blobs,
    smtp: { transport: scriptedTransport(error) },
    from: FROM,
    resolveRun: () => RUN,
  }).send({ message: { to: "a@example.invalid" } }, context, live());
}

test("send failures are Failures: transient ones retry, rejections do not", async () => {
  const down = await sendWith(
    Object.assign(new Error("connection refused"), { code: "ECONNECTION" }),
  );
  expect(down.ok || down.error).toMatchObject({
    code: "provider-error",
    retryable: true,
  });
  const rejected = await sendWith(
    Object.assign(new Error("550 no such user"), {
      responseCode: 550,
      permanent: true,
    }),
  );
  expect(rejected.ok || rejected.error).toMatchObject({
    code: "provider-error",
    retryable: false,
  });
});

test("an abort while the server has not answered is an aborted Failure", async () => {
  const controller = new AbortController();
  const messaging = createMessagingMail({
    inbox: recordingInbox(),
    blobs,
    smtp: { transport: scriptedTransport() },
    from: FROM,
    resolveRun: () => RUN,
  });
  const pending = messaging.send(
    { message: { to: "a@example.invalid" } },
    context,
    controller.signal,
  );
  controller.abort();
  expect(await pending).toEqual({
    ok: false,
    error: { message: "aborted", code: "aborted" },
  });
});

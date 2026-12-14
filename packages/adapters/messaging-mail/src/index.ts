import {
  inboundInputId,
  timeoutSchedule,
  type Schedule,
} from "@corbits-experimental/core-adapter-kit";
import {
  putInto,
  withBytes,
  type Blobs,
  type Inbox,
  type InboundMessage,
  type RunId,
  type Messaging,
} from "@corbits-experimental/core-protocol";
import { ImapFlow, type ImapFlowOptions } from "imapflow";
import { createTransport, type Transporter } from "nodemailer";
import { pollOnce, type ImapSession } from "./internal/imap.ts";
import { parseMail } from "./internal/parse.ts";
import { poller } from "./internal/poller.ts";
import { sendMail } from "./internal/send.ts";

export type SmtpOptions =
  | {
      host: string;
      port: number;
      secure?: boolean;
      auth?: { user: string; pass: string };
    }
  // An already-built transporter: a pool, a non-SMTP transport, or a test's
  // jsonTransport/streamTransport.
  | { transport: Transporter };

export interface ImapOptions {
  host: string;
  port: number;
  secure?: boolean;
  auth: NonNullable<ImapFlowOptions["auth"]>;
  mailbox?: string;
  pollMs?: number;
  // A poll or a message that failed; the poller carries on either way.
  onError?: (error: unknown) => void;
  // When the next poll runs; a test passes one it fires by hand.
  schedule?: Schedule;
}

export interface MessagingMailOptions {
  inbox: Pick<Inbox, "push">;
  // Where a received mail's attachments go, into the run it is for, before
  // the message names them: the node's blob store.
  blobs: Pick<Blobs, "put">;
  smtp: SmtpOptions;
  from: string;
  imap?: ImapOptions;
  // Which run a received mail belongs to, typically by its recipient or the
  // thread it replies to; undefined means no run takes it.
  resolveRun: (message: InboundMessage) => RunId | undefined;
}

export type MessagingMail = Messaging & {
  // Parses one raw RFC 5322 message and pushes it to its run's inbox as an
  // `input.message`; rejects when no run takes it.
  receive(rawMime: string | Uint8Array): Promise<void>;
};

function transporterOf(smtp: SmtpOptions): Transporter {
  if ("transport" in smtp) return smtp.transport;
  return createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure ?? smtp.port === 465,
    ...(smtp.auth === undefined ? {} : { auth: smtp.auth }),
  });
}

// With `imap`, the mailbox is polled for unseen mail from creation until
// the adapter is disposed. A fresh connection per poll: nothing to keep
// alive or reconnect between polls, at the cost of a login each interval.
function imapPoller(
  imap: ImapOptions,
  receive: (raw: Uint8Array) => Promise<void>,
): AsyncDisposable {
  const open = (): ImapSession =>
    new ImapFlow({
      host: imap.host,
      port: imap.port,
      secure: imap.secure ?? imap.port === 993,
      auth: imap.auth,
      logger: false,
    });
  const onError = imap.onError ?? (() => {});
  const mailbox = imap.mailbox ?? "INBOX";
  return poller(
    imap.schedule ?? timeoutSchedule,
    () => pollOnce(open(), mailbox, receive, onError).catch(onError),
    imap.pollMs ?? 30_000,
  );
}

export function createMessagingMail(
  options: MessagingMailOptions,
): MessagingMail & AsyncDisposable {
  const transporter = transporterOf(options.smtp);
  const receive = async (raw: string | Uint8Array): Promise<void> => {
    const message = await parseMail(raw);
    const runId = options.resolveRun(message);
    if (runId === undefined) {
      throw new Error(
        `no run for mail ${message.messageId ?? "without a Message-ID"}`,
      );
    }
    // Without a Message-ID the raw bytes are the identity.
    const inputId = await inboundInputId(message.messageId, raw);
    const held = await withBytes(message, putInto(options.blobs, runId));
    const data = { inputId, message: held };
    const pushed = await options.inbox.push(
      { runId, input: { kind: "input.message", data } },
      new AbortController().signal,
    );
    if (!pushed.ok) throw new Error(pushed.error.message);
  };
  const polling =
    options.imap === undefined ? undefined : imapPoller(options.imap, receive);
  return {
    send: ({ message }, context, signal) =>
      sendMail(transporter, options.from, message, context.bytes, signal),
    receive,
    [Symbol.asyncDispose]: async () => {
      await polling?.[Symbol.asyncDispose]();
    },
  };
}

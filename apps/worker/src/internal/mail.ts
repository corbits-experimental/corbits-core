import {
  createMessagingMail,
  type ImapOptions,
  type MessagingMail,
} from "@corbits-experimental/core-adapter-messaging-mail";
import type {
  Blobs,
  Inbox,
  InboundMessage,
  RunId,
} from "@corbits-experimental/core-protocol";
import { required, type Env } from "@corbits-experimental/core-adapter-kit";
import { flagOf, numberOf, optional } from "./env.ts";

// A received mail belongs to the run its address names after a `+`
// (`agent+<runId>@example.com`): the first recipient that has one decides.
export function runOfMail(message: InboundMessage): RunId | undefined {
  for (const address of [...(message.to ?? []), ...(message.cc ?? [])]) {
    const local = address.replace(/^.*</u, "").split("@")[0] ?? "";
    const plus = local.indexOf("+");
    if (plus >= 0 && plus < local.length - 1) {
      return local.slice(plus + 1);
    }
  }
  return undefined;
}

// Polling starts only when IMAP_HOST is set; a mail it cannot take is
// reported and the poller carries on.
function imapFrom(env: Env): ImapOptions | undefined {
  const host = env["IMAP_HOST"];
  if (!host) return undefined;
  const secure = flagOf(env, "IMAP_SECURE");
  const pollMs = numberOf(env, "IMAP_POLL_MS");
  return {
    host,
    port: numberOf(env, "IMAP_PORT") ?? 993,
    auth: {
      user: required(env, "IMAP_USER"),
      pass: required(env, "IMAP_PASS"),
    },
    ...(secure === undefined ? {} : { secure }),
    ...(pollMs === undefined ? {} : { pollMs }),
    ...optional(env, "IMAP_MAILBOX", "mailbox"),
    onError: (error) => {
      const message = error instanceof Error ? error.message : "unknown error";
      console.error(`mail: ${message}`);
    },
  };
}

// SMTP to send as MAIL_FROM; with IMAP_HOST, the mailbox is polled and each
// mail goes to `inbox` for the run its address names, its attachments to
// `blobs`.
export function messagingMail(
  env: Env,
  inbox: Pick<Inbox, "push">,
  blobs: Pick<Blobs, "put">,
): MessagingMail & AsyncDisposable {
  const user = env["SMTP_USER"];
  const secure = flagOf(env, "SMTP_SECURE");
  const imap = imapFrom(env);
  return createMessagingMail({
    inbox,
    blobs,
    smtp: {
      host: required(env, "SMTP_HOST"),
      port: numberOf(env, "SMTP_PORT") ?? 587,
      ...(secure === undefined ? {} : { secure }),
      ...(user ? { auth: { user, pass: required(env, "SMTP_PASS") } } : {}),
    },
    from: required(env, "MAIL_FROM"),
    ...(imap ? { imap } : {}),
    resolveRun: runOfMail,
  });
}

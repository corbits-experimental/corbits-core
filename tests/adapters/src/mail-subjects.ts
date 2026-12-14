import {
  createBlobsMemory,
  type Inbox,
  type NewInput,
} from "@corbits-experimental/core-protocol";
import type { SubjectJudge } from "@corbits-experimental/core-protocol/conformance";
import { createMessagingMail } from "@corbits-experimental/core-adapter-messaging-mail";

// messaging-mail's `receive` given raw MIME: what it pushes, or that it
// rejects. A rejection is words alone (this package has no codes for it),
// so a row asks only whether it rejected. Sending is not here: a message's
// MIME carries a fresh boundary, date and Message-ID, so no recorded bytes
// would be the bytes sent.

interface ReceiveGiven {
  // The mail as received, CRLF line ends and all.
  readonly mime: string;
  // resolveRun as a table: the run of the first recipient it lists.
  readonly routes: Readonly<Record<string, string>>;
}

interface Pushed {
  readonly runId: string;
  readonly input: NewInput;
}

const inboxInto = (pushed: Pushed[]): Inbox =>
  ({
    push: (req: Pushed) => {
      pushed.push(structuredClone(req));
      return Promise.resolve({ ok: true });
    },
  }) as unknown as Inbox;

async function mailReceived(given: ReceiveGiven): Promise<unknown> {
  const pushed: Pushed[] = [];
  const { receive } = createMessagingMail({
    inbox: inboxInto(pushed),
    blobs: createBlobsMemory(),
    // Receiving sends nothing, so no server is ever dialled.
    smtp: { host: "smtp.example.invalid", port: 587 },
    from: "agent@example.invalid",
    resolveRun: (message) =>
      message.to
        ?.map((to) => given.routes[to])
        .find((run) => run !== undefined),
  });
  try {
    await receive(given.mime);
    return { pushed };
  } catch {
    return { rejected: true, pushed };
  }
}

export const MAIL_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "messaging.mail.receive": (given: unknown) =>
    mailReceived(given as ReceiveGiven),
};

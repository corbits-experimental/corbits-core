import { expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createBlobsMemory,
  type Inbox,
} from "@corbits-experimental/core-protocol";
import { createTransport } from "nodemailer";
import { createMessagingMail } from "./index.ts";
import { pollOnce, type ImapSession } from "./internal/imap.ts";

function fakeMailbox(messages: Map<number, string>): ImapSession & {
  seen: number[];
  log: string[];
} {
  const seen: number[] = [];
  const log: string[] = [];
  return {
    seen,
    log,
    connect: () => {
      log.push("connect");
      return Promise.resolve();
    },
    getMailboxLock: (path) => {
      log.push(`lock ${path}`);
      return Promise.resolve({ release: () => log.push("release") });
    },
    search: () =>
      Promise.resolve(
        [...messages.keys()].filter((uid) => !seen.includes(uid)),
      ),
    fetchOne: (uid) => {
      const raw = messages.get(Number(uid));
      return Promise.resolve(
        raw === undefined ? false : { source: new TextEncoder().encode(raw) },
      );
    },
    messageFlagsAdd: (uid) => {
      seen.push(Number(uid));
      return Promise.resolve(true);
    },
    logout: () => {
      log.push("logout");
      return Promise.resolve();
    },
  };
}

test("a messaging-mail poll feeds unseen mail in UID order and marks only what it received [adapter.messaging.mail.imap]", async () => {
  const mailbox = fakeMailbox(
    new Map([
      [3, "three"],
      [1, "one"],
      [2, "bad"],
    ]),
  );
  const received: string[] = [];
  const errors: unknown[] = [];
  await pollOnce(
    mailbox,
    "INBOX",
    (raw) => {
      const text = new TextDecoder().decode(raw);
      if (text === "bad") return Promise.reject(new Error("no run"));
      received.push(text);
      return Promise.resolve();
    },
    (error) => errors.push(error),
  );
  expect(received).toEqual(["one", "three"]);
  expect(mailbox.seen).toEqual([1, 3]);
  expect(errors).toHaveLength(1);
  expect(mailbox.log).toEqual(["connect", "lock INBOX", "release", "logout"]);
});

// Polls cooperate with the event loop, so a test waits for one by yielding.
async function until(done: () => boolean): Promise<void> {
  if (done()) return;
  await sleep(5);
  return until(done);
}

const inbox: Inbox = {
  push: () => Promise.resolve({ ok: true }),
  pull: () => Promise.resolve([]),
  ack: () => Promise.resolve(),
  waiting: () => Promise.resolve([]),
  listen: () => Promise.reject(new Error("unused")),
  delete: () => Promise.reject(new Error("unused")),
  close: () => Promise.reject(new Error("unused")),
};

test("with `imap`, messaging-mail polls the mailbox from creation until it is disposed [adapter.messaging.mail.imap]", async () => {
  const errors: unknown[] = [];
  const scheduled: (() => void)[] = [];
  const cancelled: number[] = [];
  const mail = createMessagingMail({
    inbox,
    blobs: createBlobsMemory(),
    smtp: { transport: createTransport({ jsonTransport: true }) },
    from: "agent@example.invalid",
    resolveRun: () => {
      throw new Error("no mail is expected");
    },
    // Nothing listens on port 1: each poll fails fast and reports why.
    imap: {
      host: "127.0.0.1",
      port: 1,
      secure: false,
      auth: { user: "u", pass: "p" },
      onError: (error) => errors.push(error),
      schedule: (fn) => {
        scheduled.push(fn);
        const index = scheduled.length;
        return () => cancelled.push(index);
      },
    },
  });
  await until(() => scheduled.length === 1);
  expect(errors).toHaveLength(1);
  scheduled[0]?.();
  await until(() => scheduled.length === 2);
  expect(errors).toHaveLength(2);
  await mail[Symbol.asyncDispose]();
  expect(cancelled).toEqual([2]);
});

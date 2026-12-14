// The slice of an imapflow client the poller uses, so tests can stand in a
// fake mailbox without a server.
export interface ImapSession {
  connect(): Promise<void>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  search(
    query: { seen: boolean },
    options: { uid: true },
  ): Promise<number[] | false | undefined>;
  fetchOne(
    uid: string,
    query: { source: true },
    options: { uid: true },
  ): Promise<{ source?: Uint8Array | undefined } | false>;
  messageFlagsAdd(
    uid: string,
    flags: string[],
    options: { uid: true },
  ): Promise<boolean>;
  logout(): Promise<void>;
}

export type Receive = (raw: Uint8Array) => Promise<void>;

// One message at a time, in UID order. A message is marked \Seen only after
// it is in the inbox, so one that fails to parse or route stays unseen and
// is tried again on the next poll; a crash in between redelivers it, which
// the inputId dedup absorbs.
async function drain(
  session: ImapSession,
  uids: number[],
  receive: Receive,
  onError: (error: unknown) => void,
): Promise<void> {
  const [uid, ...rest] = uids;
  if (uid === undefined) return;
  const range = String(uid);
  try {
    const fetched = await session.fetchOne(
      range,
      { source: true },
      { uid: true },
    );
    if (fetched !== false && fetched.source !== undefined) {
      await receive(fetched.source);
      await session.messageFlagsAdd(range, ["\\Seen"], { uid: true });
    }
  } catch (error) {
    onError(error);
  }
  await drain(session, rest, receive, onError);
}

export async function pollOnce(
  session: ImapSession,
  mailbox: string,
  receive: Receive,
  onError: (error: unknown) => void,
): Promise<void> {
  await session.connect();
  try {
    const lock = await session.getMailboxLock(mailbox);
    try {
      const uids = (await session.search({ seen: false }, { uid: true })) || [];
      await drain(
        session,
        uids.toSorted((a, b) => a - b),
        receive,
        onError,
      );
    } finally {
      lock.release();
    }
  } finally {
    await session.logout();
  }
}

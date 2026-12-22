import { createMessagingHttp } from "@corbits-experimental/core-adapter-messaging-http";
import {
  bytesReader,
  createBlobsMemory,
  readAll,
  type Inbox,
  type InboundMessage,
  type NewInput,
  type RunId,
} from "@corbits-experimental/core-protocol";
import {
  replayTranscript,
  type SubjectJudge,
  type TranscriptWiring,
} from "@corbits-experimental/core-protocol/conformance";

// messaging-http's subjects: `send` as a transcript of the POST it makes
// (providers/http-messaging/send.jsonl), and `receive` as a row
// (adapters/messaging-http-receive.jsonl): the request it is given, how the
// inbox answers a push, and what it answers, pushed and put.

const unused = (): never => {
  throw new Error("messaging-http's send touches no inbox or blobs");
};

const sender = (wiring: TranscriptWiring): object =>
  createMessagingHttp({
    ...(wiring.options as object),
    inbox: { push: unused },
    blobs: { put: unused },
    fetch: wiring.fetch,
  });

interface ReceiveGiven {
  // The body as posted: an inputId may be the hash of its bytes.
  readonly text: string;
  // How the inbox answers every push: taken (absent), refused by a code, or
  // unavailable (its call rejects).
  readonly inbox?: { readonly refused: string } | "unavailable";
  // `resolveRun` as a table: the run of the first recipient it lists.
  readonly routes?: Readonly<Record<string, RunId>>;
  // Whom the application in front authenticates every sender as.
  readonly sender?: string;
  // Posted again first, so a row sees what a re-post pushes.
  readonly reposted?: true;
}

interface Pushed {
  readonly runId: RunId;
  readonly input: NewInput;
}

function inboxOf(given: ReceiveGiven, pushed: Pushed[]): Pick<Inbox, "push"> {
  return {
    push: (req) => {
      pushed.push(structuredClone(req));
      if (given.inbox === "unavailable")
        return Promise.reject(new Error("down"));
      if (given.inbox === undefined) return Promise.resolve({ ok: true });
      const error = { code: given.inbox.refused, message: "refused" };
      return Promise.resolve({ ok: false, error });
    },
  };
}

const routed =
  (routes: Readonly<Record<string, RunId>>) =>
  (message: InboundMessage): RunId | undefined =>
    (message.to ?? []).map((to) => routes[to]).find((run) => run !== undefined);

// Each blob a pushed attachment names and its bytes, read back out of the
// run's blobs. A store salts its names, so a row binds them symbolically.
async function heldBytes(
  blobs: ReturnType<typeof createBlobsMemory>,
  pushed: readonly Pushed[],
): Promise<{ blob: string; base64: string }[]> {
  const named = pushed.flatMap(({ runId, input }) =>
    input.kind === "input.message"
      ? (input.data.message.attachments ?? []).map((one) => ({ runId, one }))
      : [],
  );
  return await Promise.all(
    named.map(async ({ runId, one }) => ({
      blob: one.blob,
      base64: (
        await readAll(await bytesReader(blobs, runId).open(one))
      ).toBase64(),
    })),
  );
}

async function received(given: ReceiveGiven): Promise<unknown> {
  const pushed: Pushed[] = [];
  const blobs = createBlobsMemory();
  const { receive } = createMessagingHttp({
    inbox: inboxOf(given, pushed),
    blobs,
    authenticate: () => given.sender,
    ...(given.routes === undefined ? {} : { resolveRun: routed(given.routes) }),
  });
  const post = () =>
    receive(
      new Request("http://localhost/in", { method: "POST", body: given.text }),
    );
  if (given.reposted === true) await post();
  const response = await post();
  // A Problem's `error` is a code only where it passes on the inbox's
  // refusal; elsewhere it is words, never compared.
  const refused = typeof given.inbox === "object";
  const problem = refused
    ? { error: ((await response.json()) as { error: unknown }).error }
    : {};
  return {
    status: response.status,
    ...problem,
    pushed,
    held: await heldBytes(blobs, pushed),
  };
}

export const MESSAGING_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "messaging.http.send": (given: unknown) => replayTranscript(given, sender),
  "messaging.http.receive": received,
};

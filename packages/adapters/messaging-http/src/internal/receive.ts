import { inboundInputId } from "@corbits-experimental/core-adapter-kit";
import { typedInput, typedOf, type Authenticate } from "./typed.ts";
import {
  bytes,
  InboundMessage,
  MediaType,
  problemOf,
  putInto,
  RunClosedError,
  RunId,
  withBytes,
  type Attachment,
  type Blobs,
  type Inbox,
  type NewInput,
  type PushResult,
} from "@corbits-experimental/core-protocol";

export type ResolveRun = (message: InboundMessage) => RunId | undefined;

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status });
}

// Attachments as `sendHttp` posts them, their bytes inline as base64, as
// bytes for the run; undefined when one is not.
function attachmentsOf(posted: unknown): Attachment[] | undefined {
  if (!Array.isArray(posted)) return undefined;
  const out: Attachment[] = [];
  for (const item of posted as unknown[]) {
    const { name, mediaType, data } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || typeof data !== "string") return undefined;
    if (!MediaType.allows(mediaType)) return undefined;
    try {
      out.push({ name, ...bytes(Uint8Array.fromBase64(data), mediaType) });
    } catch {
      return undefined;
    }
  }
  return out;
}

export interface Receiving {
  readonly inbox: Pick<Inbox, "push">;
  // Where a message's attachments go, into its run, before it names them.
  readonly blobs: Pick<Blobs, "put">;
  readonly resolveRun?: ResolveRun | undefined;
  readonly authenticate?: Authenticate | undefined;
}

// Pushes what `input` makes, its bytes put first, and answers with its id,
// or the reply for a store that failed.
async function delivered(
  req: Request,
  inbox: Receiving["inbox"],
  runId: RunId,
  make: () => NewInput | Promise<NewInput>,
): Promise<Response> {
  let pushed: PushResult;
  let input: NewInput;
  try {
    input = await make();
    pushed = await inbox.push({ runId, input }, req.signal);
  } catch (error) {
    // A run closed for good takes no bytes either: answered as its push is.
    if (error instanceof RunClosedError) {
      const problem = problemOf(error.failure);
      return reply(problem.status, problem.body);
    }
    // The sender keeps the message and posts it again; the inputId makes
    // that safe.
    return reply(503, { error: "inbox unavailable" });
  }
  if (!pushed.ok) {
    const problem = problemOf(pushed.error);
    return reply(problem.status, problem.body);
  }
  return reply(202, { inputId: input.data.inputId });
}

// A message that names its input's kind. Its sender answers for a person or
// a system the run trusts, so it is taken only from one the application
// authenticated, and recorded as theirs.
async function receiveTyped(
  req: Request,
  { inbox, authenticate }: Receiving,
  named: unknown,
  posted: Record<string, unknown>,
): Promise<Response> {
  const principal = await authenticate?.(req);
  if (principal === undefined) return reply(401, { error: "unauthorized" });
  const typed = typedOf(posted);
  const { messageId } = posted;
  if (typed === undefined || !isMessageId(messageId)) {
    return reply(400, { error: "body is not a message of a kind it may name" });
  }
  if (named === undefined) {
    return reply(404, { error: "no run for this message" });
  }
  const id = await inboundInputId(messageId, JSON.stringify(posted));
  const input = typedInput(typed, id, principal);
  if (!RunId.allows(named) || input === undefined) {
    return reply(400, { error: `body is not an ${typed.kind}` });
  }
  return delivered(req, inbox, named, () => input);
}

const isMessageId = (value: unknown): value is string | undefined =>
  value === undefined || InboundMessage.allows({ messageId: value });

export async function receiveHttp(
  req: Request,
  receiving: Receiving,
): Promise<Response> {
  const { inbox, blobs, resolveRun } = receiving;
  const body: unknown = await req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return reply(400, { error: "body is not a JSON object" });
  }
  const { runId: named, ...posted } = body as Record<string, unknown>;
  if ("kind" in posted) return receiveTyped(req, receiving, named, posted);
  const { attachments: wire, ...rest } = posted;
  const attachments = wire === undefined ? [] : attachmentsOf(wire);
  // Only a node says which run a message is from.
  if (
    !InboundMessage.allows(rest) ||
    rest.fromRunId !== undefined ||
    attachments === undefined
  ) {
    return reply(400, { error: "body is not an InboundMessage" });
  }
  const message: InboundMessage =
    attachments.length === 0 ? rest : { ...rest, attachments };
  if (named !== undefined && !RunId.allows(named)) {
    return reply(400, { error: "runId is not a valid run id" });
  }
  const runId = named ?? resolveRun?.(message);
  if (runId === undefined) {
    return reply(404, { error: "no run for this message" });
  }
  // Without a message id the body itself is the identity.
  const inputId = await inboundInputId(
    message.messageId,
    JSON.stringify(posted),
  );
  return delivered(req, inbox, runId, async () => {
    const held = await withBytes(message, putInto(blobs, runId), req.signal);
    return { kind: "input.message", data: { inputId, message: held } };
  });
}

import { inboundInputId } from "@corbits-experimental/core-adapter-kit";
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
}

// Puts the message's bytes into its run and pushes it, or the reply for a
// store that failed.
async function pushMessage(
  req: Request,
  { inbox, blobs }: Pick<Receiving, "inbox" | "blobs">,
  runId: RunId,
  inputId: string,
  message: InboundMessage,
): Promise<PushResult | Response> {
  try {
    const held = await withBytes(message, putInto(blobs, runId), req.signal);
    const data = { inputId, message: held };
    return await inbox.push(
      { runId, input: { kind: "input.message", data } },
      req.signal,
    );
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
}

export async function receiveHttp(
  req: Request,
  { inbox, blobs, resolveRun }: Receiving,
): Promise<Response> {
  const body: unknown = await req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return reply(400, { error: "body is not a JSON object" });
  }
  const { runId: named, ...posted } = body as Record<string, unknown>;
  const { attachments: wire, ...rest } = posted;
  const attachments = wire === undefined ? [] : attachmentsOf(wire);
  if (!InboundMessage.allows(rest) || attachments === undefined) {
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
  const pushed = await pushMessage(
    req,
    { inbox, blobs },
    runId,
    inputId,
    message,
  );
  if (pushed instanceof Response) return pushed;
  if (!pushed.ok) {
    const problem = problemOf(pushed.error);
    return reply(problem.status, problem.body);
  }
  return reply(202, { inputId });
}

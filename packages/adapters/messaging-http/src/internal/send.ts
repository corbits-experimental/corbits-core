import {
  bareMessageId,
  statusFailure,
  type Fetch,
} from "@corbits-experimental/core-adapter-kit";
import {
  aborted,
  BytesAbsent,
  failed,
  readAll,
  type BytesReader,
  type OutboundMessage,
  type PortResult,
  type SendReceipt,
} from "@corbits-experimental/core-protocol";

export interface SendOptions {
  webhookUrl?: string;
  fetch: Fetch;
  headers: Record<string, string>;
}

type SendResult = PortResult<{ receipt: SendReceipt }>;

// A single-recipient `to` that is itself an endpoint is delivered there;
// anything else (an address, several recipients) goes to the webhook, which
// owns routing it onward.
function targetOf(
  message: OutboundMessage,
  webhookUrl?: string,
): string | undefined {
  if (typeof message.to === "string" && URL.canParse(message.to)) {
    const { protocol } = new URL(message.to);
    if (protocol === "http:" || protocol === "https:") return message.to;
  }
  return webhookUrl;
}

// An attachment as this transport posts it: its bytes inline, as base64,
// since the receiver holds none of the run's blobs.
interface WireAttachment {
  readonly name: string;
  readonly mediaType: string;
  readonly data: string;
}

// The message as posted, each attachment's bytes read out of the run.
async function inlined(
  message: OutboundMessage,
  bytes: BytesReader,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  if (message.attachments === undefined) return message;
  const read = message.attachments.map(
    async ({ name, mediaType, ...descriptor }): Promise<WireAttachment> => {
      const blob = { ...descriptor, mediaType };
      const stream = await bytes.open(blob, undefined, signal);
      return { name, mediaType, data: (await readAll(stream)).toBase64() };
    },
  );
  return { ...message, attachments: await Promise.all(read) };
}

// A receiver may frame its id as mail does (`<id>`); receipts carry ids
// bare, and one that is not an id even bare is dropped.
function bare(id: unknown): string | undefined {
  if (typeof id !== "string") return undefined;
  const stripped = bareMessageId(id);
  return /^[^<>\s]+$/u.test(stripped) ? stripped : undefined;
}

// The receiver may name the id it stored the message under; otherwise the
// receipt carries one minted here so receipts stay distinct.
async function receiptOf(response: Response): Promise<SendReceipt> {
  const status = response.status === 202 ? "queued" : "delivered";
  const type = response.headers.get("content-type") ?? "";
  const body: unknown = type.includes("json")
    ? await response.json().catch(() => null)
    : null;
  const named =
    typeof body === "object" && body !== null && "messageId" in body
      ? bare(body.messageId)
      : undefined;
  return { messageId: named ?? crypto.randomUUID(), status };
}

export async function sendHttp(
  message: OutboundMessage,
  options: SendOptions,
  bytes: BytesReader,
  signal: AbortSignal,
): Promise<SendResult> {
  if (signal.aborted) return aborted();
  const target = targetOf(message, options.webhookUrl);
  if (target === undefined) {
    const error = `no URL to send to: "to" is not an http(s) URL and no webhookUrl is configured`;
    return failed({
      message: error,
      code: "invalid-request",
      retryable: false,
    });
  }
  let body: Record<string, unknown>;
  try {
    body = await inlined(message, bytes, signal);
  } catch (error) {
    if (!(error instanceof BytesAbsent)) throw error;
    const { code, message: why } = error;
    return failed({ code, message: why, retryable: false });
  }
  try {
    const response = await options.fetch(target, {
      method: "POST",
      headers: { ...options.headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const error = `POST ${target} answered ${String(response.status)}`;
      return statusFailure(error, response);
    }
    return { ok: true, output: { receipt: await receiptOf(response) } };
  } catch (error) {
    if (signal.aborted) return aborted();
    const reason = error instanceof Error ? error.message : String(error);
    return failed({
      message: `POST ${target} failed: ${reason}`,
      code: "provider-error",
      retryable: true,
    });
  }
}

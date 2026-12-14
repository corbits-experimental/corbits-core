import { bareMessageId } from "@corbits-experimental/core-adapter-kit";
import {
  bytes,
  MediaType,
  type Attachment,
  type InboundMessage,
} from "@corbits-experimental/core-protocol";
import PostalMime, {
  type Address,
  type Attachment as MailPart,
  type Email,
} from "postal-mime";
import { CORRELATION_HEADER, PAYLOAD_FILENAME } from "./compose.ts";

function addresses(list: Address[] | undefined): string[] {
  return (list ?? []).flatMap((entry) =>
    entry.group === undefined
      ? [entry.address]
      : entry.group.map((member) => member.address),
  );
}

function header(email: Email, name: string): string | undefined {
  const key = name.toLowerCase();
  return email.headers.find((h) => h.key === key)?.value.trim();
}

// Only the part composeMail writes is read back as the payload; any other
// JSON attachment is something a person attached, not the message's object.
const isPayload = (part: MailPart): boolean =>
  part.filename === PAYLOAD_FILENAME && part.mimeType === "application/json";

// Parts are read as base64, which is what postal-mime decodes them to.
const base64 = (part: MailPart): string =>
  typeof part.content === "string"
    ? part.content
    : new Uint8Array(part.content).toBase64();

function payloadOf(email: Email): Record<string, unknown> | undefined {
  const part = email.attachments.find(isPayload);
  if (part === undefined) return undefined;
  try {
    const text = new TextDecoder().decode(Uint8Array.fromBase64(base64(part)));
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

// Each part as bytes for the run, which `receive` puts into the run's blobs
// before the message names them. A part whose type is no media type is
// bytes of no known type.
function attachmentsOf(email: Email): Attachment[] {
  return email.attachments
    .filter((part) => !isPayload(part))
    .map((part, i) => {
      const mediaType = MediaType.allows(part.mimeType)
        ? part.mimeType
        : "application/octet-stream";
      const content = bytes(Uint8Array.fromBase64(base64(part)), mediaType);
      const name = part.filename ?? `attachment-${String(i + 1)}`;
      return Object.assign(content, { name });
    });
}

export async function parseMail(
  raw: string | Uint8Array,
): Promise<InboundMessage> {
  const email = await PostalMime.parse(raw, { attachmentEncoding: "base64" });
  const message: InboundMessage = { to: addresses(email.to) };
  const from = addresses(email.from === undefined ? [] : [email.from])[0];
  const cc = addresses(email.cc);
  const replyTo = addresses(email.replyTo)[0];
  const references =
    email.references
      ?.split(/\s+/u)
      .filter(Boolean)
      .map((id) => bareMessageId(id)) ?? [];
  const attachments = attachmentsOf(email);
  const correlationId = header(email, CORRELATION_HEADER);
  const payload = payloadOf(email);
  if (email.messageId !== undefined) {
    message.messageId = bareMessageId(email.messageId);
  }
  if (from !== undefined) message.from = from;
  if (cc.length > 0) message.cc = cc;
  if (replyTo !== undefined) message.replyTo = replyTo;
  if (email.subject !== undefined) message.subject = email.subject;
  if (email.date !== undefined) message.date = email.date;
  if (email.text !== undefined) message.content = email.text;
  if (payload !== undefined) message.payload = payload;
  if (attachments.length > 0) message.attachments = attachments;
  if (email.inReplyTo !== undefined) {
    message.inReplyTo = bareMessageId(email.inReplyTo);
  }
  if (references.length > 0) message.references = references;
  if (correlationId) message.correlationId = correlationId;
  return message;
}

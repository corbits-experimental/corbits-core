import {
  readAll,
  type BytesReader,
  type OutboundMessage,
} from "@corbits-experimental/core-protocol";
import type { SendMailOptions } from "nodemailer";

// Upstream's header name, so mail between this and an upstream deployment
// keeps its correlation.
export const CORRELATION_HEADER = "Interchange-Correlation-ID";
// A payload travels as a JSON part rather than in the text body, so a person
// reading the mail sees `content` and a director reading it gets the object
// back intact.
export const PAYLOAD_FILENAME = "payload.json";

// Message ids are bare in messages; mail frames them.
const framed = (id: string): string => `<${id}>`;

type MimeAttachments = NonNullable<SendMailOptions["attachments"]>;

// Each attachment as a MIME part, its bytes read out of the run's blobs:
// mail carries them whole. A blob the run no longer holds rejects with
// `BytesAbsent`, failing the send with code "absent".
async function mimeAttachments(
  message: OutboundMessage,
  bytes: BytesReader,
  signal?: AbortSignal,
): Promise<MimeAttachments> {
  const parts = (message.attachments ?? []).map(async (attachment) => {
    const { name: filename, mediaType: contentType } = attachment;
    const read = await bytes.open(attachment, undefined, signal);
    const content = Buffer.from(await readAll(read));
    return { filename, contentType, content };
  });
  return await Promise.all(parts);
}

// nodemailer does the MIME work (encoding, folding, multipart boundaries);
// this only says which message fields become which mail fields.
export async function composeMail(
  message: OutboundMessage,
  from: string,
  bytes: BytesReader,
  signal?: AbortSignal,
): Promise<SendMailOptions> {
  const attachments = await mimeAttachments(message, bytes, signal);
  const mail: SendMailOptions = { from, to: message.to };
  if (message.cc !== undefined) mail.cc = message.cc;
  if (message.subject !== undefined) mail.subject = message.subject;
  if (message.content !== undefined) mail.text = message.content;
  if (message.replyTo !== undefined) mail.replyTo = message.replyTo;
  if (message.inReplyTo !== undefined) {
    mail.inReplyTo = framed(message.inReplyTo);
  }
  if (message.references !== undefined) {
    mail.references = message.references.map(framed);
  }
  if (message.correlationId !== undefined) {
    mail.headers = { [CORRELATION_HEADER]: message.correlationId };
  }
  if (message.payload !== undefined) {
    attachments.push({
      filename: PAYLOAD_FILENAME,
      contentType: "application/json",
      content: JSON.stringify(message.payload),
      encoding: "utf8",
    });
  }
  if (attachments.length > 0) mail.attachments = attachments;
  return mail;
}

import { type } from "arktype";
import { RunId } from "../ids.ts";
import { BlobDescriptor } from "../ports/blobs.ts";
import { Fields, matching, objectOnly } from "./misc.ts";

// Adapter-neutral JSON messages (PLAN.md D6). Mail-only fields from
// upstream (IMAP refs, flags, Interchange headers) belong to the mail
// messaging adapter.

const recipients = "string | string[]";

// ECMAScript's `\s`, spelled out so every regex engine reads the same set
//.
const SPACE =
  "\\t\\n\\v\\f\\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF";

// Message ids are bare: a messaging adapter that frames them (mail's `<id>`) strips
// the framing on the way in and adds it on the way out, so the same message
// has the same id whichever adapter carried it.
const MessageId = matching(
  `^[^<>${SPACE}]+$`,
  "a message id: no space, < or >",
);

// A named file of bytes in the run's blobs, by its
// descriptor: the bytes never ride in an event.
export const Attachment = BlobDescriptor.merge({
  "+": "reject",
  name: "string",
});
export type Attachment = typeof Attachment.infer;

export const OutboundMessage = type({
  "+": "reject",
  to: recipients,
  "cc?": recipients,
  "replyTo?": "string",
  "subject?": "string",
  "content?": "string",
  "payload?": Fields,
  "attachments?": Attachment.array(),
  "inReplyTo?": MessageId,
  "references?": MessageId.array(),
  "correlationId?": "string",
});
export type OutboundMessage = typeof OutboundMessage.infer;

// `fromRunId` is the run that sent it, for a message a run's parent or
// child sent with `message.sent`: the node writes it, and no caller may.
export const InboundMessage = objectOnly(
  type({
    "+": "reject",
    "messageId?": MessageId,
    "from?": "string",
    "fromRunId?": RunId,
    "to?": "string[]",
    "cc?": "string[]",
    "replyTo?": "string",
    "subject?": "string",
    "date?": "string",
    "content?": "string",
    "payload?": Fields,
    "attachments?": Attachment.array(),
    "inReplyTo?": MessageId,
    "references?": MessageId.array(),
    "correlationId?": "string",
  }),
);
export type InboundMessage = typeof InboundMessage.infer;

export const SendReceipt = type({
  "+": "reject",
  messageId: MessageId,
  status: "'delivered' | 'queued'",
});
export type SendReceipt = typeof SendReceipt.infer;

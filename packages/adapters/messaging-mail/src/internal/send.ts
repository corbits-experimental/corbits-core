import {
  bareMessageId,
  raceAbort,
} from "@corbits-experimental/core-adapter-kit";
import {
  aborted,
  BytesAbsent,
  failure,
  type BytesReader,
  type Failure,
  type OutboundMessage,
  type PortResult,
  type SendReceipt,
} from "@corbits-experimental/core-protocol";
import type { NodemailerError, Transporter } from "nodemailer";
import { composeMail } from "./compose.ts";

type Sent = PortResult<{ receipt: SendReceipt }>;

// Codes for a message or configuration the server will refuse every time.
const PERMANENT_CODES = new Set([
  "EENVELOPE",
  "EMESSAGE",
  "EAUTH",
  "ENOAUTH",
  "ECONFIG",
]);

function failureOf(error: unknown): Failure {
  const err = error as Partial<NodemailerError>;
  const permanent =
    err.permanent === true || PERMANENT_CODES.has(err.code ?? "");
  const message = error instanceof Error ? error.message : String(error);
  return { message, code: "provider-error", retryable: !permanent };
}

// SMTP has no way to take a message back, so an abort stops waiting for the
// server, not the delivery itself.
export async function sendMail(
  transporter: Transporter,
  from: string,
  message: OutboundMessage,
  bytes: BytesReader,
  signal: AbortSignal,
): Promise<Sent> {
  if (signal.aborted) return aborted();
  let mail: Awaited<ReturnType<typeof composeMail>>;
  try {
    mail = await composeMail(message, from, bytes, signal);
  } catch (error) {
    if (!(error instanceof BytesAbsent)) throw error;
    const { code, message: why } = error;
    return {
      ok: false,
      error: failure({ code, message: why, retryable: false }),
    };
  }
  const sending = Promise.try(() => transporter.sendMail(mail)).then(
    (info): Sent => {
      // Accepted by the relay is all SMTP can say; delivery happens later.
      const messageId = bareMessageId(info.messageId);
      return { ok: true, output: { receipt: { messageId, status: "queued" } } };
    },
    (error: unknown): Sent =>
      signal.aborted ? aborted() : { ok: false, error: failureOf(error) },
  );
  return raceAbort(signal, sending);
}

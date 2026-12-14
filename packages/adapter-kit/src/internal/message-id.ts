// The input id of an inbound message that carries its own id. A message id
// is the sender's and may hold a colon (`<a@[IPv6:::1]>`), which a kernel
// input's id may not, so `%` and `:` are percent-encoded:
// two message ids stay two input ids, and the same message one.
export function messageInputId(messageId: string): string {
  const escaped = messageId.replaceAll("%", "%25").replaceAll(":", "%3A");
  return `message-${escaped}`;
}

// The input id of any inbound message: its own id's when it carries one,
// else one from the SHA-256 of what was received, so the same message
// received twice still dedups in the executor.
export async function inboundInputId(
  messageId: string | undefined,
  received: string | Uint8Array,
): Promise<string> {
  if (messageId !== undefined) return messageInputId(messageId);
  const bytes =
    typeof received === "string"
      ? new TextEncoder().encode(received)
      : new Uint8Array(received);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `message-${new Uint8Array(digest).toHex()}`;
}

// A message id without mail's `<id>` framing: ids are bare in messages
//.
export const bareMessageId = (id: string): string =>
  id.trim().replace(/^<(.*)>$/u, "$1");

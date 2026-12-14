import {
  aborted,
  type OutboundMessage,
  type Messaging,
} from "@corbits-experimental/core-protocol";

export type MessagingMemory = Messaging & {
  // What a real messaging would have put on the wire, in send order.
  readonly sent: readonly OutboundMessage[];
};

export function createMessagingMemory(): MessagingMemory {
  const sent: OutboundMessage[] = [];
  return {
    sent,
    send({ message }, _context, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      sent.push(structuredClone(message));
      const receipt = {
        messageId: `message-${String(sent.length)}`,
        status: "delivered",
      } as const;
      return Promise.resolve({ ok: true, output: { receipt } });
    },
  };
}

import {
  defineTool,
  createToolsFromHandlers,
} from "@corbits-experimental/core-adapter-kit";
import {
  OutboundMessage,
  type Tools,
  type Messaging,
} from "@corbits-experimental/core-protocol";

export interface ToolsMailOptions {
  // Given by the wiring at construction; this adapter never imports another.
  messaging: Messaging;
}

// The protocol's own schema decides what a valid message is, and is the
// schema the model is offered. A key the tool does not take is rejected, so
// a misspelt field is an error the model sees rather than a field silently
// dropped.
const input = OutboundMessage.onUndeclaredKey("reject");

// A messaging Failure is this tool's own failure, so the model hears of it,
// coded for a director to branch on; the Failure itself is kept for the application
// in `detail`. An abort is the port's, so it is thrown for the kit to turn
// into the `aborted` Failure. The send goes out under the context of the
// call that asked for it, which a handler is given only on a tools port.
export function createToolsMail(options: ToolsMailOptions): Tools {
  const { messaging } = options;
  const sendMail = defineTool({
    name: "send_mail",
    description:
      "Send a message to one address or several (to, cc), with a subject, plain-text content, a structured payload or attachments (each named by the blob, mediaType and size of bytes the run holds, as a message or tool result names them). Reply by setting inReplyTo (and references) to the message ids you are answering.",
    input,
    handler: async (message, { signal, context }) => {
      if (context === undefined) throw new Error("send_mail runs on a port");
      const sent = await messaging.send({ message }, context, signal);
      if (sent.ok) return { content: { ...sent.output.receipt } };
      if (sent.error.code === "aborted") throw new Error(sent.error.message);
      const text = `send failed: ${sent.error.message}`;
      return {
        content: text,
        isError: true,
        error: { code: sent.error.code ?? "send-failed", message: text },
        detail: sent.error,
      };
    },
  });
  return createToolsFromHandlers({ tools: [sendMail] });
}

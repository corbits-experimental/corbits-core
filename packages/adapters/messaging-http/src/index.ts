import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import type {
  Blobs,
  Inbox,
  Messaging,
} from "@corbits-experimental/core-protocol";
import { receiveHttp, type ResolveRun } from "./internal/receive.ts";
import { sendHttp } from "./internal/send.ts";

import type { Authenticate } from "./internal/typed.ts";

export type { ResolveRun } from "./internal/receive.ts";
export type { Authenticate } from "./internal/typed.ts";

export interface MessagingHttpOptions {
  inbox: Pick<Inbox, "push">;
  // Where a received message's attachments go, into its run, before the
  // message names them: the node's blob store.
  blobs: Pick<Blobs, "put">;
  // Where a message goes when its `to` is not itself an http(s) URL.
  webhookUrl?: string;
  fetch?: Fetch;
  // Sent with every POST, such as an Authorization header for the receiver.
  headers?: Record<string, string>;
  // Routes a received message that names no `runId` of its own.
  resolveRun?: ResolveRun;
  // Names who sent a message that says which input it is (`{ kind, data }`:
  // an answer to a gate or a module's input). Without it every such message
  // is refused 401, since an answer approves in its sender's name.
  authenticate?: Authenticate;
}

export type MessagingHttp = Messaging & {
  // Mount on any server that speaks web `Request`/`Response` (Bun.serve,
  // Hono, a hub route): 202 once the message is in the inbox, 400 for a body
  // that is not an InboundMessage, 404 when no run takes it. Attachments
  // come as `sendHttp` posts them, bytes inline as base64.
  receive(req: Request): Promise<Response>;
};

export function createMessagingHttp(
  options: MessagingHttpOptions,
): MessagingHttp {
  const send = {
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    headers: options.headers ?? {},
    ...(options.webhookUrl === undefined
      ? {}
      : { webhookUrl: options.webhookUrl }),
  };
  return {
    send: ({ message }, context, signal) =>
      sendHttp(message, send, context.bytes, signal),
    receive: (req) => receiveHttp(req, options),
  };
}

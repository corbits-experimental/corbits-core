// A conversation testee for port `hub` (stepped/row.ts): a hub
// at a base URL, driven through a target's control channel (target.ts). Its
// calls are the conversation vocabulary for a hub:
//
//   configure   {credentials?, spill?, maxBlobBytes?, faults?, processes?,
//               integrity?, maxUnreadBytes?}:
//               opens the hub again, configured so, beside the default
//               credentials (a first step); `faults` how its stores
//               misbehave (faults.ts), `integrity` whether it `links`
//               its logs or `signs` them, `processes` how many hubs share its stores
//               (a request's `via` names which answers)
//   request     an HTTP request (request.ts)
//   store-calls what the hub asked of its stores since this was last read,
//               in order: [{call, with}] (faults.ts)
//   stream-*, connect, send, answer, hang-up, socket-*
//               what a row holds open across its steps (held.ts)
//   revoke      {name}: the application's authenticate stops answering for
//               the credential `name`
//   <store>-<operation>, store one of log-store, lease, inbox, blobs: that
//               operation of the hub's own stores, past its door
//               (`inbox-pull`, `log-store-append`, `lease-holder`, ...);
//               the step's bytes, if any, are its byte stream (`blobs-put`)
//
// `advance` moves the hub's clock and its stores'. Default credentials:
// `operator` (may erase), `alice` (may not), `exec` (an executor serving
// every director); a credential's token is `<name>-token-0123456789abcdef`
// unless it gives its own.

import type {
  ConversationTestee,
  Outcome,
  Started,
} from "@corbits-experimental/core-protocol/conformance";
import { request, type HubRequest } from "./request.ts";
import { HubSession, type Configure } from "./session.ts";
import { HeldOpen } from "./held.ts";
import type { HubTarget } from "./target.ts";
import type { Json } from "./testee.ts";

interface Canonical {
  readonly base64?: string;
  readonly chunks?: readonly { readonly base64: string }[];
}

// A request's raw body, as the runner sends bytes: one `{base64}`, or the
// chunks of a stream, joined.
function bytesOf(bytes: Json | undefined): Uint8Array | undefined {
  const given = bytes as Canonical | null | undefined;
  if (typeof given?.base64 === "string") {
    return Uint8Array.fromBase64(given.base64);
  }
  const chunks = (given?.chunks ?? []).map((c) =>
    Uint8Array.fromBase64(c.base64),
  );
  if (chunks.length === 0) return undefined;
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  chunks.reduce((at, c) => (all.set(c, at), at + c.length), 0);
  return all;
}

interface Conversation {
  readonly session: HubSession;
  readonly held: HeldOpen;
}

async function outcome(
  { session, held }: Conversation,
  op: string,
  req: Json | undefined,
  bytes: Json | undefined,
  signal: AbortSignal,
): Promise<Outcome> {
  if (op === "configure") {
    await session.configure(req as Configure);
    return { answer: null };
  }
  if (op === "request") {
    const asked = req as unknown as HubRequest;
    return request(session.open, session.config, asked, bytesOf(bytes), signal);
  }
  if (op === "revoke") {
    session.revoke(String((req as { name?: string }).name));
    return { answer: null };
  }
  if (op === "store-calls") {
    return { answer: session.storeCalls() as unknown as Json };
  }
  const kept = await held.outcome(op, req);
  if (kept !== undefined) return kept;
  const stored = await session.store(op, req, bytesOf(bytes));
  if (stored === undefined) return { unsupported: `no hub call ${op}` };
  return { answer: stored.answer as Json };
}

export function hubTestee(
  target: HubTarget,
  implementation: string,
  // Whether the target answers at a real localhost port, so a row may hold
  // a connection to it (capability `socket`).
  socket = true,
): ConversationTestee {
  const session = new HubSession(target);
  const held = new HeldOpen(session);
  const conversation = { session, held };
  const aborts = new Map<number, AbortController>();
  let next = 0;
  return {
    hello: () =>
      Promise.resolve({
        implementation,
        ports: ["hub"],
        offers: socket ? ["clock", "socket"] : ["clock"],
      }),
    open: async (_port, clock) => {
      await session.start(clock);
      return {};
    },
    another: () => Promise.reject(new Error("a hub has one handle")),
    call: (_handle, op, req, bytes, options): Started => {
      next += 1;
      const id = next;
      const abort = new AbortController();
      if (options.aborted) abort.abort();
      aborts.set(id, abort);
      const { signal } = abort;
      const settled = outcome(conversation, op, req, bytes, signal).catch(
        (error: unknown): Outcome => {
          if (signal.aborted) return { refused: ["aborted"] };
          throw error;
        },
      );
      return { id, outcome: settled.finally(() => aborts.delete(id)) };
    },
    feed: () => Promise.reject(new Error("a hub takes no fed bytes")),
    cancel: (started) => aborts.get(started.id)?.abort(),
    advance: (ms) => Promise.resolve(session.advance(ms)),
    now: () => session.time,
    close: () => {
      held.close();
      return session.close();
    },
  };
}

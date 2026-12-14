import type { Json, Outcome } from "./row.ts";

// The stdio testee contract for conversations: JSON Lines,
// one request a line on the testee's stdin, one reply a line on its
// stdout, each reply carrying its request's `id`. Replies to calls may
// come in any order; every other request is answered before the next is
// sent. The same framing as the pure-row testee (scripts/rows-testee.ts),
// with these ops:
//
//   → {"id":1,"op":"hello"}
//   ← {"id":1,"ok":{"format":1,"implementation":"...","ports":["blobs",...],"offers":["clock",...]}}
//   → {"id":2,"op":"open","port":"lease","clock":"2026-01-01T00:00:00.000Z"}
//       a fresh backing for `port` under handle "main", on an injected
//       clock starting at `clock` when given (only when "clock" is offered)
//   ← {"id":2,"ok":{"fixture":...}}       (fixture only for a driven port)
//   → {"id":3,"op":"another","handle":"other"}    a second handle, one backing
//   → {"id":4,"op":"call","handle":"main","operation":"put",
//       "request":{...},"bytes":{"base64":"..."},"aborted":false,"fed":false}
//       `bytes` as one value, or {"chunks":[...],"end":"close"|"error"};
//       `fed`: the bytes come by later `feed`s, and the testee first sends
//       {"id":4,"reading":true} once the port has asked for bytes
//   ← {"id":4,"answer":<canonical JSON>}   absent as null, bytes {"base64"}
//     | {"id":4,"refused":{"code":"blob-size","or":["invalid-request"]}}
//     | {"id":4,"unsupported":"why"}        the row is skipped, never passed
//   → {"id":5,"op":"feed","call":4,"bytes":{"base64":"..."},"end":true}
//   → {"id":6,"op":"cancel","call":4}       abort that call's signal
//   → {"id":7,"op":"advance","ms":30}       move the injected clock
//   → {"id":8,"op":"close"}                 drop the backing and handles
//   ← {"id":n,"ok":{}}  for another/feed/cancel/advance/close,
//     or {"id":n,"error":"why"} when the testee itself cannot.
//
// A driven port's `open` answers its fixture, the values the rows name as
// `fixture/...`, and its harness is the testee's to build so that every
// answer is fixed in advance (testee-driven.ts in tests/e2e is the
// reference's). `hello`'s `offers` names each optional part it built:
//   "reader"   isolation: `fixture.reader`, a tool the sidecar runs that
//              answers `{ name }` with the text delivered under `name`
//   "dying"    isolation: `fixture.dying`, a spec whose sidecar says hello
//              and dies as the first message reaches it
//   "failing"  tools: `fixture.failing`, a call whose tool fails on its own
//   "pending"  tools: `fixture.pending` `{ input, pending }`, a call
//              answered pending, and that `pending`
//   "bad-argument"  tools: `fixture.badArgument` `{ input, content }`, a
//              call whose arguments do not fit, and the isError content
//   "hanging"  tools: `fixture.hanging`, a call whose tool runs until the
//              call is cancelled
// inference: `fixture.reply` `{ input, text }` and `fixture.toolCall`
// `{ input, name, arguments }`, answered as a scripted provider would.
// A row on real time requires "timing" and never gates a commit; every
// other row is deterministic on the injected clock.

export interface WireRequest {
  readonly id: number;
  readonly op: string;
  readonly [key: string]: Json | undefined;
}

export type WireReply =
  | { readonly id: number; readonly ok: Json }
  | { readonly id: number; readonly error: string }
  | { readonly id: number; readonly reading: true }
  | { readonly id: number; readonly answer: Json }
  | {
      readonly id: number;
      readonly refused: { readonly code: string; readonly or?: string[] };
    }
  | { readonly id: number; readonly unsupported: string };

// A call's outcome on the wire, and back.
export function outcomeReply(id: number, outcome: Outcome): WireReply {
  if ("answer" in outcome) return { id, answer: outcome.answer };
  if ("unsupported" in outcome) return { id, unsupported: outcome.unsupported };
  const [code = "", ...or] = outcome.refused;
  return { id, refused: or.length > 0 ? { code, or } : { code } };
}

export function replyOutcome(reply: WireReply): Outcome {
  if ("answer" in reply) return { answer: reply.answer };
  if ("unsupported" in reply) return { unsupported: reply.unsupported };
  if ("refused" in reply) {
    return { refused: [reply.refused.code, ...(reply.refused.or ?? [])] };
  }
  if ("error" in reply)
    return { unsupported: `the testee broke: ${reply.error}` };
  return { unsupported: "the testee answered a call with no outcome" };
}

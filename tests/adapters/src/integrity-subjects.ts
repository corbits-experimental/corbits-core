import {
  createIntegritySha256,
  eventBytes,
  eventLink,
} from "@corbits-experimental/core-adapter-integrity-sha256";
import type { NewEvent } from "@corbits-experimental/core-protocol";
import type { SubjectJudge } from "@corbits-experimental/core-protocol/conformance";

// The sha256 integrity scheme's subject (integrity/sha256.jsonl)
// as values an implementation in any language matches. One of:
// `bytes` (an event's bytes, as UTF-8 text), `link` (an event's link),
// `seal` (a log's first events sealed: each one's `prev` and own link) or
// `verify` (whether stored events continue from no head, and where not;
// the reason is words, never compared).
type Given =
  | { readonly bytes: NewEvent }
  | { readonly link: NewEvent }
  | { readonly seal: NewEvent[] }
  | { readonly verify: NewEvent[] };

async function sealed(events: NewEvent[]): Promise<unknown> {
  const out = await createIntegritySha256().seal(undefined, events);
  return Promise.all(
    out.map(async (event) => ({
      prev: event.prev,
      link: await eventLink(event),
    })),
  );
}

async function verified(events: NewEvent[]): Promise<unknown> {
  const verdict = await createIntegritySha256().verify(undefined, events);
  const { reason: _reason, ...seen } = verdict as { reason?: string };
  // As JSON, as any testee answers: a signer it does not know is null.
  return JSON.parse(JSON.stringify(seen)) as unknown;
}

function sha256(given: Given): unknown {
  if ("bytes" in given) {
    return { utf8: new TextDecoder().decode(eventBytes(given.bytes)) };
  }
  if ("link" in given) return eventLink(given.link);
  if ("seal" in given) return sealed(given.seal);
  return verified(given.verify);
}

export const INTEGRITY_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "integrity.sha256": sha256,
};

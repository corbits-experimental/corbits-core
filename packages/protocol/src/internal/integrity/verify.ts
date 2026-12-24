import { isFilled } from "../events/positions.ts";
import { formatFailure } from "../events/envelope.ts";
import type { Event } from "../events/schema.ts";
import { schemeTag, type IntegrityScheme } from "./scheme.ts";

export interface VerifyLogOptions {
  // The schemes this reader accepts; a log chained under any other is
  // refused, never checked by the wrong one.
  readonly schemes: readonly IntegrityScheme[];
  // When given, every event must carry a proof by one of these keys.
  readonly trusted?: readonly string[];
  readonly signal?: AbortSignal;
}

// `signers[i]` is the key whose proof holds on the event at seq `i + 1`.
export type LogVerdict =
  | { ok: true; scheme: string; signers: (string | undefined)[] }
  | { ok: false; seq: number; reason: string };

// `reason` names the event, so it reads on its own.
const bad = (seq: number, why: string): LogVerdict => ({
  ok: false,
  seq,
  reason: `seq ${String(seq)}: ${why}`,
});

// A format this reader does not know is refused before any chain is judged:
// it may cover what this reader would not hash. Nor is a
// filled event judged: a chain covers an event as stored (§3.7).
function unreadable(events: readonly Event[]): LogVerdict | undefined {
  for (const event of events) {
    const format = formatFailure(event);
    if (format) return { ok: false, seq: event.seq, reason: format.message };
    if (isFilled(event)) {
      return bad(
        event.seq,
        "it holds a value its blobs name: verify a log as stored, then fill it",
      );
    }
  }
  return undefined;
}

// A whole log, from seq 1, checked by the scheme its first `prev` names
//. An unchained log is refused: a reader that asks for
// integrity gets none from a log that never had it or had it stripped.
export async function verifyLog(
  events: readonly Event[],
  options: VerifyLogOptions,
): Promise<LogVerdict> {
  const misplaced = events.findIndex((event, i) => event.seq !== i + 1);
  if (misplaced >= 0) return bad(misplaced + 1, "it is out of place");
  const unread = unreadable(events);
  if (unread) return unread;
  const [first] = events;
  if (first === undefined) return bad(0, "the log is empty");
  if (first.prev === undefined) {
    return bad(1, "it carries no prev: the log is not chained");
  }
  const tag = schemeTag(first.prev);
  const scheme = options.schemes.find((s) => s.id === tag);
  if (scheme === undefined) {
    const known = options.schemes.map((s) => s.id).join(", ") || "none";
    return bad(
      1,
      `the log is chained with "${tag}", not a scheme this reader knows (${known})`,
    );
  }
  const report = await scheme.verify(undefined, events, options.signal);
  if (!report.ok) return bad(report.index + 1, report.reason);
  const { signers } = report;
  if (options.trusted !== undefined) {
    const trusted = new Set(options.trusted);
    const index = signers.findIndex(
      (key) => key === undefined || !trusted.has(key),
    );
    if (index >= 0) {
      const why =
        signers[index] === undefined
          ? "it is unsigned"
          : "it is signed by a key not trusted";
      return bad(index + 1, why);
    }
  }
  return { ok: true, scheme: scheme.id, signers };
}

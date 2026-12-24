import type { NewEvent } from "../../internal/events/schema.ts";
import { fnv1a64 } from "../../internal/shapes/hash.ts";
import {
  chainContent,
  type IntegrityReport,
  type IntegrityScheme,
} from "../../internal/integrity/scheme.ts";

// The smallest scheme the integrity cases accept: an unsigned FNV-1a chain
// over sorted-key JSON. It proves the cases ask no more than the integrity
// port's rules do and gives the executor cases a scheme to seal with; it is
// worthless against anyone who means to forge a log.

const TAG = "fnv1a64";
const GENESIS = `${TAG}-${"0".repeat(16)}`;

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sorted(item));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, sorted(item)]),
  );
}

function link(event: NewEvent): string {
  return `${TAG}-${fnv1a64(JSON.stringify(sorted(chainContent(event))))}`;
}

export function stubIntegrity(): IntegrityScheme {
  return {
    id: TAG,
    seal: (head, events) => {
      let prev = head === undefined ? GENESIS : link(head);
      return Promise.resolve(
        events.map(({ proof: _proof, ...event }) => {
          const linked = { ...event, prev } as NewEvent;
          prev = link(linked);
          return linked;
        }),
      );
    },
    verify: (head, events) => {
      let expected = head === undefined ? GENESIS : link(head);
      const signers: undefined[] = [];
      for (const [index, event] of events.entries()) {
        const reason =
          event.prev === expected
            ? event.proof && "it carries a proof this scheme cannot check"
            : "its prev is not the link of the event before it";
        if (reason !== undefined) {
          return Promise.resolve<IntegrityReport>({ ok: false, index, reason });
        }
        expected = link(event);
        signers.push(undefined);
      }
      return Promise.resolve({ ok: true, signers });
    },
  };
}

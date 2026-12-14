import type { NewEvent } from "../events/schema.ts";

// How one integrity scheme judged events: every one holds, with the key
// whose proof holds on each (undefined for an unsigned one), or the index of
// the first that does not and why.
export type IntegrityReport =
  | { ok: true; signers: (string | undefined)[] }
  | { ok: false; index: number; reason: string };

// Everything a log's integrity depends on, behind one interface: how an event becomes bytes, the link from each event to the one
// before it, whether and how a writer signs, and how all of that is
// checked. Nothing else in the protocol, the executor or a node knows an
// algorithm, so a scheme is replaced by passing another.
export interface IntegrityScheme {
  // The tag on every `prev` this scheme writes (`sha256` for
  // `sha256-<hex>`), by which a verifier picks the scheme for a log.
  readonly id: string;
  // The key its proofs name, when it signs.
  readonly key?: string;
  // `events` as they are appended after `head` (undefined for a run's
  // first append): each with its `prev`, and its `proof` when it signs.
  // Everything else is kept as given.
  seal(
    head: NewEvent | undefined,
    events: readonly NewEvent[],
    signal?: AbortSignal,
  ): Promise<NewEvent[]>;
  // Whether `events` continue from `head` under this scheme: every `prev`
  // and every `proof` they carry.
  verify(
    head: NewEvent | undefined,
    events: readonly NewEvent[],
    signal?: AbortSignal,
  ): Promise<IntegrityReport>;
}

// The scheme tag of a `prev`: what comes before its first `-`.
export function schemeTag(prev: string): string {
  return prev.slice(0, Math.max(prev.indexOf("-"), 0));
}

// What every scheme covers of an event: everything but
// what the store assigns (so a writer seals before appending) and its proof
// (which signs the rest). Its run is covered, so no log can be presented as
// another run's, and its format `v`, so no one changes what a reader takes
// it for.
export type ChainContent = Omit<NewEvent, "proof">;

export function chainContent(event: NewEvent): ChainContent {
  const {
    proof: _proof,
    seq: _seq,
    ...covered
  } = event as NewEvent & {
    seq?: number;
  };
  return covered;
}

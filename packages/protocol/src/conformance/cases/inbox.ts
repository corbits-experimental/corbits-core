import type { Clock } from "../../internal/clock.ts";
import type { Inbox } from "../../internal/ports/inbox.ts";
import type { Target } from "../stepped/in-process.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

// The inbox as conversation rows
// (conformance/conversations/inbox-*.jsonl), played on the port given.

// Its executor operations, pull and ack, with `push` the node's side of
// the same backing: what any client must pass.
export const inboxCases: readonly Case<Pick<Inbox, "push" | "pull" | "ack">>[] =
  rowCases(["inbox-executor.jsonl"]);

// The node's own: listen and delete, which a full adapter passes beside
// `inboxCases`. Listen's rows that wait on a delayed input falling due, and
// a pull woken by one, need real time (`timing`): a store on its own clock
// cannot be woken by an `advance` of an injected one.
export const inboxNodeCases: readonly Case<Inbox>[] = rowCases<Inbox>([
  "inbox-node.jsonl",
  "inbox-listen.jsonl",
]);

// Two handles on one backing, as two processes open it.
export const inboxSharedCases: readonly Case<Inbox>[] = rowCases([
  "inbox-shared.jsonl",
]);

// An inbox that reads the time from the clock it is given.
export type InboxAt = (clock: Clock) => Inbox;

function atClock(at: InboxAt): Target {
  return {
    make: (clock) => Promise.resolve({ port: at(clock ?? (() => new Date())) }),
    clocked: true,
  };
}

// When a delayed input falls due, and how long a run has waited, by the
// inbox's clock: `waiting` and `notBefore` to the
// millisecond.
export const inboxClockCases: readonly Case<InboxAt>[] = rowCases(
  ["inbox-clock.jsonl", "inbox-waiting.jsonl"],
  atClock,
);

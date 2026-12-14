import type { Clock } from "../../internal/clock.ts";
import type { Lease } from "../../internal/ports/lease.ts";
import type { Target } from "../stepped/in-process.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

// The lease as conversation rows
// (conformance/conversations/lease-*.jsonl), played on the port given.

// Its executor operations: what any client of them, an
// HTTP one among them, must pass.
export const leaseCases: readonly Case<
  Pick<Lease, "acquire" | "renew" | "release">
>[] = rowCases(["lease-executor.jsonl"]);

// The node's own: holder, abandoned, retire and listen, which a full
// adapter passes beside `leaseCases`. Listen's row on a lease running out
// needs real time (`timing`).
export const leaseNodeCases: readonly Case<Lease>[] = rowCases<Lease>([
  "lease-node.jsonl",
  "lease-listen.jsonl",
]);

// Two handles on one backing, as two processes open it.
export const leaseSharedCases: readonly Case<Lease>[] = rowCases([
  "lease-shared.jsonl",
]);

// A lease that reads the time from the clock it is given.
export type LeaseAt = (clock: Clock) => Lease;

// The rows' injected clock, given to the lease the case was handed.
function atClock(at: LeaseAt): Target {
  return {
    make: (clock) => Promise.resolve({ port: at(clock ?? (() => new Date())) }),
    clocked: true,
  };
}

// Expiry by the lease's clock, exact to the millisecond.
export const leaseClockCases: readonly Case<LeaseAt>[] = rowCases(
  ["lease-clock.jsonl"],
  atClock,
);

import type { PortInput } from "../../internal/events/port-ops.ts";
import type { Access } from "../../internal/ports/driven.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

type Request = PortInput<"access", "decide">;

export interface AccessFixture {
  // A request the adapter's rules allow.
  allowed: Request;
  // A request a rule denies.
  denied: Request;
}

// The access port as conversation rows
// (conformance/conversations/access.jsonl), played on the port given with
// its fixture.
export const accessCases: readonly Case<Access, AccessFixture>[] = rowCases([
  "access.jsonl",
]);

import type { PortInput } from "../../internal/events/port-ops.ts";
import type { Tools } from "../../internal/ports/driven.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

type Run = PortInput<"tools", "run">;

// What the adapter under test can do. Each optional call, when given, lets
// the rows that need it run (a fixture without one leaves them out).
export interface ToolsFixture {
  // A call the adapter runs to a result without error, with the grants it
  // needs.
  known: Run;
  // A call whose tool fails on its own.
  failing?: Run;
  // A call whose tool fails and says it is not to be tried again.
  notAgain?: Run;
  // A call whose tool fails and says when to come back.
  sayingWhen?: Run;
  // A call answered pending, and the `pending` its result holds.
  pending?: { input: Run; pending: unknown };
  // A call whose arguments do not fit its tool, and the content of the
  // isError result naming the field.
  badArgument?: { input: Run; content: string };
  // A call whose tool runs until it is aborted.
  hanging?: Run;
}

// The tools port as conversation rows (conformance/conversations/tools.jsonl).
export const toolsCases: readonly Case<Tools, ToolsFixture>[] = rowCases([
  "tools.jsonl",
]);

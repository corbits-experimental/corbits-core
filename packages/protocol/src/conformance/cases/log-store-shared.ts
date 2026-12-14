import type { LogStore } from "../../internal/ports/log-store.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

// The log store cases for two handles on one backing, as two processes
// open it: what one appends, the other reads and is fenced
// by. Conversation rows, conformance/conversations/log-store-shared.jsonl.
export const logStoreSharedCases: readonly Case<LogStore>[] = rowCases([
  "log-store-shared.jsonl",
]);

import type { LogStore } from "../../internal/ports/log-store.ts";
import { rowCases } from "../stepped/cases.ts";
import { followsWhileAppending } from "./log-store-listing.ts";
import type { Case } from "./support.ts";

// The log store's executor operations, append, read and head: what any client of them must pass. Each case is a conversation
// row (conformance/conversations/log-store-*.jsonl), played on the port given.
export const logStoreCases: readonly Case<
  Pick<LogStore, "append" | "read" | "head">
>[] = rowCases(["log-store-append.jsonl", "log-store-fencing.jsonl"]);

// The node's own: listRuns and delete, and what a store refuses of an
// event as it would keep it, which a full adapter passes beside
// `logStoreCases`.
export const logStoreNodeCases: readonly Case<LogStore>[] = [
  ...rowCases<LogStore>(["log-store-listing.jsonl", "log-store-delete.jsonl"]),
  followsWhileAppending,
];

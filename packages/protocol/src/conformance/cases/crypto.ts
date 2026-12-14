import type { Crypto } from "../../internal/ports/crypto.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

// The crypto port as conversation rows
// (conformance/conversations/crypto.jsonl), played on the port given.
export const cryptoCases: readonly Case<Crypto>[] = rowCases(["crypto.jsonl"]);

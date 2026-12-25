import type { CredentialHandle } from "../../internal/shapes/ids.ts";
import type { Secrets } from "../../internal/ports/driven.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

export interface SecretsFixture {
  // An agent allowed to resolve `handle`, and the handle.
  agent: string;
  handle: CredentialHandle;
}

// The secrets port as conversation rows
// (conformance/conversations/secrets.jsonl): the runner seals for and opens
// with key pairs of its own, by the envelope recipe of the crypto port.
export const secretsCases: readonly Case<Secrets, SecretsFixture>[] = rowCases([
  "secrets.jsonl",
]);

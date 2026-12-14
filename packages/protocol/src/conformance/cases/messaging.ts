import type { Messaging } from "../../internal/ports/driven.ts";
import type { OutboundMessage } from "../../internal/shapes/messages.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

export interface MessagingFixture {
  // A message the adapter can send.
  message: OutboundMessage;
}

// The messaging port as conversation rows
// (conformance/conversations/messaging.jsonl).
export const messagingCases: readonly Case<Messaging, MessagingFixture>[] =
  rowCases(["messaging.jsonl"]);

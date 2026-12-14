import type { PortInput } from "../../internal/events/port-ops.ts";
import type { Inference } from "../../internal/ports/driven.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

type Request = PortInput<"inference", "complete">;

// What the adapter under test answers, whatever it answered before: a
// scripted adapter is scripted to these, a provider adapter is pointed at a
// server that answers them.
export interface InferenceFixture {
  // A request answered with a plain text reply.
  reply: { input: Request; text: string };
  // A request answered with one call to a tool the request offers.
  toolCall: {
    input: Request;
    name: string;
    arguments: Record<string, unknown>;
  };
}

// The inference port as conversation rows
// (conformance/conversations/inference.jsonl).
export const inferenceCases: readonly Case<Inference, InferenceFixture>[] =
  rowCases(["inference.jsonl"]);

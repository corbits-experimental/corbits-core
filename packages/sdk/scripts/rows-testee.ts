// The reference as one stdio testee: the protocol's pure
// functions and the SDK's subjects (agents built from their descriptions,
// function ABI 1), so a row runner in any language runs every pure row of
// the corpus against it, the SDK's included. The protocol's own
// scripts/rows-testee.ts speaks the same JSON Lines, one request and one
// answer a line.
// Usage: bun packages/sdk/scripts/rows-testee.ts

import { REFERENCE_SUBJECTS } from "@corbits-experimental/core-protocol/conformance";
import {
  SDK_SUBJECTS,
  sdkTestee,
} from "../src/internal/conformance/subjects.ts";

interface Request {
  readonly id: number;
  readonly op: string;
  readonly subject?: string;
  readonly given?: unknown;
}

async function answer(request: Request): Promise<object> {
  const { id, op, subject = "", given } = request;
  if (op === "hello") {
    const subjects = [...REFERENCE_SUBJECTS, ...SDK_SUBJECTS];
    const ok = { format: 1, implementation: "typescript-reference", subjects };
    return { id, ok };
  }
  if (op !== "call") return { id, unsupported: `no op ${op}` };
  try {
    return { id, ...(await sdkTestee(subject, given)) };
  } catch (error) {
    // A subject that throws answers nothing a row can match.
    return { id, answer: { thrown: String(error) } };
  }
}

// One request answered on one line.
async function reply(line: string): Promise<void> {
  const answered = await answer(JSON.parse(line) as Request);
  process.stdout.write(`${JSON.stringify(answered)}\n`);
}

// Each request is answered in turn; the process ends with its input.
for await (const line of console) {
  if (line.trim() !== "") await reply(line);
}

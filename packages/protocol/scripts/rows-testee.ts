// The reference's pure functions as a stdio testee: a row
// runner in any language spawns this process and speaks JSON Lines to it,
// one request a line, one answer a line, each carrying the request's id.
//
//   → {"id":1,"op":"hello"}
//   ← {"id":1,"ok":{"format":1,"implementation":"typescript-reference","subjects":[...]}}
//   → {"id":2,"op":"call","subject":"blobs.servedRange","given":{"size":10}}
//   ← {"id":2,"answer":{"offset":0,"length":10}}
//     | {"id":2,"refused":{"code":"..."}} | {"id":2,"unsupported":"why"}
//
// With `--also "<command>"`, a subject the reference does not hold is asked
// of that testee in turn (also.ts), as an adapter's testee for the adapter
// rows.
// Usage: bun packages/protocol/scripts/rows-testee.ts [--also "<command>"]...

import {
  REFERENCE_SUBJECTS,
  referenceTestee,
} from "../src/conformance/rows.ts";
import { withAlso } from "./also.ts";
import { stdioTestee } from "./stdio-testee.ts";

const also = withAlso(referenceTestee, process.argv.slice(2), stdioTestee);

interface Request {
  readonly id: number;
  readonly op: string;
  readonly subject?: string;
  readonly given?: unknown;
}

async function answer(request: Request): Promise<object> {
  const { id, op, subject = "", given } = request;
  if (op === "hello") {
    const ok = {
      format: 1,
      implementation: "typescript-reference",
      subjects: REFERENCE_SUBJECTS,
    };
    return { id, ok };
  }
  if (op !== "call") return { id, unsupported: `no op ${op}` };
  try {
    return { id, ...(await also.testee(subject, given)) };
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
also.close();

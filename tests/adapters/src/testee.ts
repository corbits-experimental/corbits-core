// This repository's adapters as a stdio testee: the row
// runner, or the reference testee's `--also`, asks it the rows whose subject
// is an adapter's, one JSON line each way, as scripts/rows-testee.ts answers
// the reference's.
//
//   → {"id":1,"op":"hello"}
//   ← {"id":1,"ok":{"format":1,"implementation":"typescript-adapters","subjects":[...]}}
//   → {"id":2,"op":"call","subject":"inference.anthropic","given":{...}}
//   ← {"id":2,"answer":{...}} | {"id":2,"unsupported":"why"}
//
// Usage: bun tests/adapters/src/testee.ts

import { ADAPTER_SUBJECTS } from "./subjects.ts";

interface Request {
  readonly id: number;
  readonly op: string;
  readonly subject?: string;
  readonly given?: unknown;
}

// The answer to one request; a subject that throws answers nothing a row
// can match.
export async function answer(request: Request): Promise<object> {
  const { id, op, subject = "", given } = request;
  if (op === "hello") {
    const subjects = Object.keys(ADAPTER_SUBJECTS);
    return {
      id,
      ok: { format: 1, implementation: "typescript-adapters", subjects },
    };
  }
  if (op !== "call") return { id, unsupported: `no op ${op}` };
  const judge = ADAPTER_SUBJECTS[subject];
  if (judge === undefined) return { id, unsupported: `no subject ${subject}` };
  try {
    return { id, answer: await judge(given as never) };
  } catch (error) {
    return { id, answer: { thrown: String(error) } };
  }
}

if (import.meta.main) {
  for await (const line of console) {
    if (line.trim() === "") continue;
    const answered = await answer(JSON.parse(line) as Request);
    process.stdout.write(`${JSON.stringify(answered)}\n`);
  }
}

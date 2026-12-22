// The reference executor as a stdio testee of subject `executor.scenario`
// (spec: scenario.row): an executor given a
// scripted world. A row runner in any language spawns this process and
// speaks JSON Lines to it, one request a line, one answer a line, each
// carrying the request's id; an executor in another language is plugged in
// by a process that answers the same.
//
//   → {"id":1,"op":"hello"}
//   ← {"id":1,"ok":{"format":1,"implementation":"typescript-reference","subjects":["executor.scenario","runner.scenario"]}}
//   → {"id":2,"op":"call","subject":"executor.scenario","given":<ScenarioWorld>}
//   ← {"id":2,"answer":<ScenarioAnswer>} | {"id":2,"unsupported":"why"}
//
// It answers `runner.scenario` too, the runner given a scripted executor
// (runner-subject.ts). Each world runs on fresh memory stores.
// Usage: bun tests/executor/src/scenario-testee.ts [--variant]

import { createExecutor } from "@corbits-experimental/core-executor";
import type { ExecutorFactory } from "@corbits-experimental/core-protocol";
import {
  observeScenario,
  type ScenarioWorld,
} from "@corbits-experimental/core-protocol/conformance";
import { memory } from "./harness.ts";
import { runnerAnswer, type RunnerGiven } from "./runner-subject.ts";
import { legalVariant } from "./variant.ts";

const SUBJECT = "executor.scenario";
const RUNNER = "runner.scenario";

export interface Request {
  readonly id: number;
  readonly op: string;
  readonly subject?: string;
  readonly given?: unknown;
}

const variant = process.argv.includes("--variant");
const make: ExecutorFactory = variant ? legalVariant : createExecutor;
const implementation = variant
  ? "typescript-legal-variant"
  : "typescript-reference";

export async function answer(request: Request): Promise<object> {
  const { id, op, subject, given } = request;
  if (op === "hello") {
    return {
      id,
      ok: { format: 1, implementation, subjects: [SUBJECT, RUNNER] },
    };
  }
  if (op !== "call") return { id, unsupported: `no op ${op}` };
  if (subject === RUNNER) {
    return { id, answer: await runnerAnswer(given as RunnerGiven) };
  }
  if (subject !== SUBJECT)
    return { id, unsupported: `no subject ${String(subject)}` };
  const world = given as ScenarioWorld;
  return { id, answer: await observeScenario(world, make, memory) };
}

// A world that cannot be run (a broken start, a run never returning) answers
// nothing a row can match, so its row fails with the error as its reason.
async function reply(line: string): Promise<void> {
  const request = JSON.parse(line) as Request;
  const answered = await answer(request).catch((error: unknown) => ({
    id: request.id,
    answer: { thrown: String(error) },
  }));
  process.stdout.write(`${JSON.stringify(answered)}\n`);
}

if (import.meta.main) {
  for await (const line of console) {
    if (line.trim() !== "") await reply(line);
  }
}

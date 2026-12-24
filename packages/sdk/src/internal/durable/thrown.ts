import type { Failure } from "@corbits-experimental/core-protocol";

export { LetGo } from "./let-go.ts";

// What a step that failed throws in the function that waits for it.
export class StepFailed extends Error {
  readonly code: string | undefined;
  constructor(readonly failure: Failure) {
    super(failure.message);
    this.code = failure.code;
  }
}

// The error that ends a function, made of what it threw. It always has a
// code, so that whoever reads the run can branch on one.
export function failureOf(thrown: unknown): Failure {
  if (thrown instanceof StepFailed) return { code: "threw", ...thrown.failure };
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  return { code: "threw", message };
}

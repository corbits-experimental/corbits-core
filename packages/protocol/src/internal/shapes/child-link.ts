import { type } from "arktype";
import { RunId, StepId } from "./ids.ts";

// The trigger type a node starts a child with, and only it (§3.1).
export const PARENT_TRIGGER = "parent";

const ChildTriggerSchema = type({
  type: `'${PARENT_TRIGGER}'`,
  payload: {
    parentRunId: RunId,
    "stepId?": StepId,
    input: { ref: "string" },
  },
});
export type ChildTrigger = typeof ChildTriggerSchema.infer;

export function childTrigger(
  parentRunId: RunId,
  stepId: StepId | undefined,
  input: { ref: string },
): ChildTrigger {
  const payload =
    stepId === undefined
      ? { parentRunId, input }
      : { parentRunId, stepId, input };
  return { type: PARENT_TRIGGER, payload };
}

// The link a child's trigger carries; undefined for any trigger a node did
// not start a child with.
export function childLink(
  trigger: unknown,
): ChildTrigger["payload"] | undefined {
  const parsed = ChildTriggerSchema(trigger);
  return parsed instanceof type.errors ? undefined : parsed.payload;
}

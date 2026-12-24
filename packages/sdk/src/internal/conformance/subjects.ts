import {
  referenceTestee,
  type Testee,
} from "@corbits-experimental/core-protocol/conformance";
import { AGENT_SUBJECTS } from "./subjects-agent.ts";
import { DURABLE_SUBJECTS } from "./subjects-durable.ts";
import type { Subject } from "./subjects-common.ts";
import { WASM_SUBJECTS } from "./subjects-wasm.ts";
import { WORKFLOW_SUBJECTS } from "./subjects-workflow.ts";

// The SDK's subjects beside the protocol's: every row of the
// corpus whose file `requires` "sdk" names one of these. Each area's
// subjects live in their own file.
const SUBJECTS: Readonly<Record<string, Subject>> = {
  ...AGENT_SUBJECTS,
  ...DURABLE_SUBJECTS,
  ...WASM_SUBJECTS,
  ...WORKFLOW_SUBJECTS,
};

export const SDK_SUBJECTS: readonly string[] = Object.keys(SUBJECTS);

// An answer as a testee in another process gives it: JSON, so a key held
// `undefined` is a key left out.
const asJson = (value: unknown): unknown =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);

// The reference as one testee: the SDK's subjects, and the protocol's for
// every other.
export const sdkTestee: Testee = async (subject, given) => {
  const own = SUBJECTS[subject];
  if (own === undefined) return referenceTestee(subject, given);
  return { answer: asJson(await own(given)) };
};

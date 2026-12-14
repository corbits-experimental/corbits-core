import type { SubjectJudge } from "@corbits-experimental/core-protocol/conformance";
import { ACCESS_SUBJECTS } from "./access-subjects.ts";
import { INFERENCE_SUBJECTS } from "./inference-subjects.ts";
import { INTEGRITY_SUBJECTS } from "./integrity-subjects.ts";
import { KIT_SUBJECTS } from "./kit-subjects.ts";
import { MAIL_SUBJECTS } from "./mail-subjects.ts";
import { MESSAGING_SUBJECTS } from "./messaging-subjects.ts";

// Every subject this repository's adapters answer (manifest family
// `adapter`), by name: what `testee.ts` answers over stdio and
// `rows.test.ts` runs in process.
export const ADAPTER_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  ...ACCESS_SUBJECTS,
  ...INFERENCE_SUBJECTS,
  ...INTEGRITY_SUBJECTS,
  ...KIT_SUBJECTS,
  ...MAIL_SUBJECTS,
  ...MESSAGING_SUBJECTS,
};

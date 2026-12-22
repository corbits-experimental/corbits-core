import { INPUT_SUBJECTS } from "./subjects-inputs.ts";
import { LOG_SUBJECTS } from "./subjects-log.ts";
import { MODULE_SUBJECTS } from "./subjects-modules.ts";
import { PARSE_SUBJECTS } from "./subjects-parse.ts";
import { PROTOCOL_SUBJECTS } from "./subjects-protocol.ts";
import { READ_SUBJECTS } from "./subjects-reads.ts";

// The subjects over reads, inputs, the log and the parsers, kept apart from the runner
// so it stays within its imports.
export const MORE_SUBJECTS: Readonly<
  Record<string, (given: never) => unknown>
> = {
  ...READ_SUBJECTS,
  ...INPUT_SUBJECTS,
  ...LOG_SUBJECTS,
  ...PARSE_SUBJECTS,
  ...MODULE_SUBJECTS,
  ...PROTOCOL_SUBJECTS,
};

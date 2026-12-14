import { describe, test } from "bun:test";
import { subjectCases } from "@corbits-experimental/core-protocol/conformance";
import { ADAPTER_SUBJECTS } from "./subjects.ts";

// The adapters against every row of the corpus whose subject they answer
// (providers/**, adapters/**, integrity/**), judged as any implementation's
// rows are judged.

for (const file of subjectCases(ADAPTER_SUBJECTS)) {
  describe(`${file.path} (${file.subject})`, () => {
    for (const one of file.cases) test(one.name, () => one.run());
  });
}

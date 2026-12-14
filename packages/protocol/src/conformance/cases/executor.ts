import type { ExecutorFactory } from "../../index.ts";
import { executorFencingCases } from "./executor-fencing.ts";
import { executorGoldenCases } from "./executor-golden.ts";
import { moduleCases } from "./executor-modules.ts";
import { moduleOutputCases } from "./executor-modules-output.ts";
import { releaseCases } from "./executor-release.ts";
import { scenarioCases } from "./executor-scenarios.ts";
import type { ExecutorFixture } from "./executor-support.ts";
import { versionCases } from "./executor-versions.ts";
import type { Case } from "./support.ts";

// Every case an executor must pass: the scenarios, then what a scenario cannot script: modules, which
// are code, director versions, stores that fail or answer out of the ordinary,
// and the golden logs replayed.
export const executorCases: readonly Case<ExecutorFactory, ExecutorFixture>[] =
  [
    ...scenarioCases,
    ...moduleCases,
    ...moduleOutputCases,
    ...versionCases,
    ...releaseCases,
    ...executorFencingCases,
    ...executorGoldenCases,
  ];

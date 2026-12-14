import { createExecutor } from "@corbits-experimental/core-executor";
import { executorCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { memory } from "./harness.ts";

// The reference executor against the protocol's executor suite, on the
// memory stores.
conformance(
  "createExecutor passes executorCases on the memory adapters for the log store and inbox [executor.conformance]",
  () => Promise.resolve({ port: createExecutor }),
  executorCases,
  memory,
);

import { expect, test } from "bun:test";
import { context, live } from "@corbits-experimental/core-protocol/conformance";
import { createInferenceAnthropic, DEFAULT_MODEL } from "../index.ts";
import { KEY, replay, request, TEXT_REPLY } from "./wire.ts";

// The model a `defaultModel` names is in the provider's transcripts; the
// exported constant, the model asked for when nothing names one, is this
// package's own.
test("inference-anthropic exports `DEFAULT_MODEL`, the model it asks for a source that names none unless its `defaultModel` option names another [adapter.inference.default-model]", async () => {
  const { fetch, bodies } = replay(TEXT_REPLY);
  const input = { ...request, source: { sourceId: "anthropic" } };
  await createInferenceAnthropic({ apiKey: KEY, fetch }).complete(
    input,
    context(),
    live(),
  );
  expect(bodies[0]?.["model"]).toBe(DEFAULT_MODEL);
});

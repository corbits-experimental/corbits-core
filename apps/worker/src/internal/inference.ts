import {
  createInferenceAnthropic,
  DEFAULT_MODEL as ANTHROPIC_MODEL,
} from "@corbits-experimental/core-adapter-inference-anthropic";
import {
  createInferenceOpenai,
  DEFAULT_MODEL as OPENAI_MODEL,
} from "@corbits-experimental/core-adapter-inference-openai";
import {
  createInferenceRouted,
  listOf,
  required,
  type Env,
} from "@corbits-experimental/core-adapter-kit";
import { scripted } from "@corbits-experimental/core/testing";
import type { Inference } from "@corbits-experimental/core-protocol";
import { choose, optional, type Choices, type Wiring } from "./env.ts";

// <PREFIX>_API_KEY and <PREFIX>_BASE_URL; a source that names no model gets
// INFERENCE_MODEL, else the adapter's default, so such a director runs
// against either provider without configuration. Keys go only to the
// adapter.
function remote(env: Env, prefix: string, model: string) {
  return {
    apiKey: required(env, `${prefix}_API_KEY`),
    ...optional(env, `${prefix}_BASE_URL`, "baseUrl"),
    defaultModel: env["INFERENCE_MODEL"] || model,
  };
}

const INFERENCE: Choices<Inference> = {
  // Nobody listens to a reply as it comes: its reader is at the hub.
  scripted: ({ module }) => scripted(module.script ?? [])(() => {}),
  anthropic: ({ env }) =>
    createInferenceAnthropic(remote(env, "ANTHROPIC", ANTHROPIC_MODEL)),
  openai: ({ env }) =>
    createInferenceOpenai(remote(env, "OPENAI", OPENAI_MODEL)),
};

// INFERENCE names one adapter, or several, comma-separated, each answering
// the sources whose `sourceId` is its name and the first answering the rest.
export function inferenceFrom(wiring: Wiring): Inference {
  const [first = "", ...rest] = listOf(wiring.env, "INFERENCE");
  const build = (name: string): Inference =>
    choose(wiring, "INFERENCE", INFERENCE, name);
  const fallback = build(first);
  if (rest.length === 0) return fallback;
  const adapters = Object.fromEntries(rest.map((name) => [name, build(name)]));
  return createInferenceRouted({
    adapters: { ...adapters, [first]: fallback },
    fallback,
  });
}

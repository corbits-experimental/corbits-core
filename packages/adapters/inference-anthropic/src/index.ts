import {
  providerCall,
  type Fetch,
  type OnDelta,
} from "@corbits-experimental/core-adapter-kit";
import type { Inference } from "@corbits-experimental/core-protocol";
import { buildBody } from "./internal/request.ts";
import { MessageStream } from "./internal/stream.ts";

// Used when neither the input's source nor `defaultModel` names a model.
export const DEFAULT_MODEL = "claude-sonnet-5-5";

export interface InferenceAnthropicOptions {
  apiKey: string;
  // Default https://api.anthropic.com; requests go to `${baseUrl}/v1/messages`.
  baseUrl?: string;
  fetch?: Fetch;
  // Used when the input's source names no model; default DEFAULT_MODEL.
  defaultModel?: string;
  // Each fragment of text or thinking as it streams, for an application to show.
  onDelta?: OnDelta;
}

export function createInferenceAnthropic(
  options: InferenceAnthropicOptions,
): Inference {
  const { apiKey } = options;
  const base = options.baseUrl ?? "https://api.anthropic.com";
  return {
    complete: providerCall({
      provider: "anthropic",
      url: `${base.replace(/\/+$/u, "")}/v1/messages`,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      // A provider or network message may quote what it was sent.
      secrets: [apiKey],
      defaultModel: options.defaultModel ?? DEFAULT_MODEL,
      fetch: options.fetch,
      body: buildBody,
      stream: (model, delta) => new MessageStream(model, delta),
      onDelta: options.onDelta,
    }),
  };
}

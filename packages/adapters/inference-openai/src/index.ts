import {
  providerCall,
  type Fetch,
  type OnDelta,
} from "@corbits-experimental/core-adapter-kit";
import type { Inference } from "@corbits-experimental/core-protocol";
import { buildBody } from "./internal/request.ts";
import { ChunkStream } from "./internal/stream.ts";

// Used when neither the input's source nor `defaultModel` names a model.
export const DEFAULT_MODEL = "gpt-5.6-sol";

export interface InferenceOpenaiOptions {
  apiKey: string;
  // Default https://api.openai.com/v1; requests go to `${baseUrl}/chat/completions`.
  baseUrl?: string;
  fetch?: Fetch;
  // Used when the input's source names no model; default DEFAULT_MODEL.
  defaultModel?: string;
  // Each fragment of text or thinking as it streams, for an application to show.
  onDelta?: OnDelta;
}

export function createInferenceOpenai(
  options: InferenceOpenaiOptions,
): Inference {
  const { apiKey } = options;
  const base = options.baseUrl ?? "https://api.openai.com/v1";
  return {
    complete: providerCall({
      provider: "openai",
      url: `${base.replace(/\/+$/u, "")}/chat/completions`,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      // A provider or network message may quote what it was sent.
      secrets: [apiKey],
      defaultModel: options.defaultModel ?? DEFAULT_MODEL,
      fetch: options.fetch,
      body: buildBody,
      stream: (model, delta) => new ChunkStream(model, delta),
      onDelta: options.onDelta,
    }),
  };
}

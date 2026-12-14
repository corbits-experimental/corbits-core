import { createInferenceAnthropic } from "@corbits-experimental/core-adapter-inference-anthropic";
import { createInferenceOpenai } from "@corbits-experimental/core-adapter-inference-openai";
import {
  replayTranscript,
  type SubjectJudge,
  type TranscriptWiring,
} from "@corbits-experimental/core-protocol/conformance";

// The provider adapters' subjects: each replays a transcript of its
// provider (providers/<provider>/*.jsonl) against the adapter, built from
// the transcript's options with the replayed provider as its fetch.

const anthropic = (wiring: TranscriptWiring): object =>
  createInferenceAnthropic({
    ...(wiring.options as object),
    apiKey: String(wiring.options["apiKey"]),
    fetch: wiring.fetch,
    onDelta: wiring.onDelta,
  });

const openai = (wiring: TranscriptWiring): object =>
  createInferenceOpenai({
    ...(wiring.options as object),
    apiKey: String(wiring.options["apiKey"]),
    fetch: wiring.fetch,
    onDelta: wiring.onDelta,
  });

const PROVIDERS: Readonly<
  Record<string, (wiring: TranscriptWiring) => object>
> = { anthropic, openai };

interface FailureGiven {
  readonly provider: string;
  readonly respond: unknown;
}

// A row of the provider-neutral failure table (providers/inference/
// failures.jsonl): the provider's answer to any well-formed request, here
// one user turn, as a one-exchange transcript under a minted key.
function providerFailure(given: FailureGiven): Promise<unknown> {
  const make = PROVIDERS[given.provider];
  if (make === undefined) throw new Error(`no provider ${given.provider}`);
  const at = "1970-01-01T00:00:00.000Z";
  const turns = [{ role: "user", content: [{ type: "text", text: "Hi" }], at }];
  const transcript = {
    secrets: ["key"],
    adapter: { apiKey: "{{key}}" },
    call: {
      op: "complete",
      input: { source: { sourceId: given.provider }, turns, tools: [] },
    },
    exchange: [{ respond: given.respond }],
  };
  return replayTranscript(transcript, make);
}

export const INFERENCE_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "inference.anthropic": (given: unknown) => replayTranscript(given, anthropic),
  "inference.openai": (given: unknown) => replayTranscript(given, openai),
  "inference.provider-failure": providerFailure,
};

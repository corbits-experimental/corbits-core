import { failed, type Inference } from "@corbits-experimental/core-protocol";

export interface InferenceRoutedOptions {
  // By the `source.sourceId` each answers (which configured
  // inference adapter answers).
  adapters: Readonly<Record<string, Inference>>;
  // For a source no adapter is registered under; without one that source
  // fails `invalid-request`.
  fallback?: Inference;
}

// One Inference port over several, chosen by the request's source.
export function createInferenceRouted(
  options: InferenceRoutedOptions,
): Inference {
  const { adapters, fallback } = options;
  return {
    complete(input, context, signal) {
      const { sourceId } = input.source;
      const adapter = Object.hasOwn(adapters, sourceId)
        ? adapters[sourceId]
        : fallback;
      if (adapter === undefined) {
        return Promise.resolve(
          failed({
            message: `no inference adapter for source ${sourceId}`,
            code: "invalid-request",
          }),
        );
      }
      return adapter.complete(input, context, signal);
    },
  };
}

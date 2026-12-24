import { createInferenceAnthropic } from "@corbits-experimental/core-adapter-inference-anthropic";
import { createInferenceOpenai } from "@corbits-experimental/core-adapter-inference-openai";
import type { OnDelta } from "@corbits-experimental/core-adapter-kit";
import type {
  Inference,
  InferenceSourceRef,
} from "@corbits-experimental/core-protocol";
import { asFailure, Failed } from "./failed.ts";

/** A model an agent asks: the source its log names, and what a runtime opens to reach it. */
export interface Model {
  readonly source: InferenceSourceRef;
  open(onDelta: OnDelta): Inference;
}
/** A model, or only its name where the runtime's own `inference` answers. */
export type ModelRef = Model | InferenceSourceRef;
export const isModel = (m: ModelRef): m is Model => "open" in m;
export const sourceOf = (m: ModelRef): InferenceSourceRef =>
  isModel(m) ? m.source : m;

interface Reach {
  /** Read from the environment unless given. */
  readonly apiKey?: string;
  readonly baseUrl?: string;
  /** What the log calls it, where one provider is reached in two ways. */
  readonly as?: string;
}
type Opens = (o: {
  apiKey: string;
  baseUrl?: string;
  onDelta: OnDelta;
}) => Inference;

const keyOf = (name: string, given?: string): string => {
  const key = given ?? process.env[name];
  if (key) return key;
  throw new Failed({ code: "no-key", message: `set ${name}, or give apiKey` });
};
const provider =
  (id: string, variable: string, make: Opens) =>
  (model: string, { apiKey, baseUrl, as = id }: Reach = {}): Model => ({
    source: { sourceId: as, model },
    open: (onDelta) =>
      make({
        apiKey: keyOf(variable, apiKey),
        onDelta,
        ...(baseUrl ? { baseUrl } : {}),
      }),
  });
export const anthropic = provider(
  "anthropic",
  "ANTHROPIC_API_KEY",
  createInferenceAnthropic,
);
export const openai = provider(
  "openai",
  "OPENAI_API_KEY",
  createInferenceOpenai,
);

type Complete = Inference["complete"];
// Opened when it is its turn, so one without a key is one that does not answer.
const lazily = (m: Model, onDelta: OnDelta): Complete => {
  let port: Inference | undefined;
  return async (input, context, signal) => {
    try {
      port ??= m.open(onDelta);
    } catch (error) {
      if (!(error instanceof Failed)) throw error;
      return { ok: false, error: asFailure(error) };
    }
    const said = await port.complete(
      { ...input, source: m.source },
      context,
      signal,
    );
    return said.ok
      ? { ok: true, output: { served: m.source, ...said.output } }
      : said;
  };
};

/** The first of `models` that answers. The log names the one that did, so its tokens are its own. */
export function fallback(first: Model, ...rest: readonly Model[]): Model {
  const all = [first, ...rest];
  const sourceId = all.map((m) => m.source.sourceId).join("-or-");
  return {
    source: { ...first.source, sourceId },
    open: (onDelta) => {
      const asked = all.map((m) => lazily(m, onDelta));
      const from =
        (at: number): Complete =>
        async (input, context, signal) => {
          const said = await asked[at]!(input, context, signal);
          return said.ok || signal.aborted || at === asked.length - 1
            ? said
            : from(at + 1)(input, context, signal);
        };
      return { complete: from(0) };
    },
  };
}

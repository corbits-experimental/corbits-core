import type { OnDelta } from "@corbits-experimental/core-adapter-kit";
import type {
  Inference,
  PortResult,
} from "@corbits-experimental/core-protocol";
import { asFailure, Failed } from "../failed.ts";
import { isModel, type Model } from "../model.ts";
import type { Serving } from "../serving.ts";

const failed = (
  code: string,
  message: string,
  retryable = false,
): Promise<PortResult<never>> =>
  Promise.resolve({ ok: false, error: { code, retryable, message } });

// A port that cannot be opened, as one without its key, is a model that does not answer.
function tried(open: () => Inference): Inference | PortResult<never> {
  try {
    return open();
  } catch (error) {
    const failure =
      error instanceof Failed ? asFailure(error) : { code: "no-key" };
    const { message } = error as Error;
    return { ok: false, error: { retryable: false, message, ...failure } };
  }
}

/** Asks the very model that the agent of this cycle asked for. One is opened once, and let go with the agent that holds it. */
export function modelsOf(
  cycleOf: (runId: string) => Serving | undefined,
  onDelta: OnDelta,
): Inference {
  const opened = new WeakMap<Model, Inference>();
  const open = (model: Model): Inference => {
    const port = opened.get(model) ?? model.open(onDelta);
    opened.set(model, port);
    return port;
  };
  return {
    complete: (input, context, signal) => {
      const { sourceId } = input.source;
      const { directorRef: ref, runId } = context;
      const model = cycleOf(runId)?.models.get(sourceId);
      if (model === undefined) {
        // Asked for in a process that is gone: the agent asks again, and says its model again.
        return sourceId === "default"
          ? failed(
              "no-model",
              `agent ${ref} has no model: give agent({ model })`,
            )
          : failed("no-model", `the model of ${ref} was asked for there`, true);
      }
      if (!isModel(model)) {
        const message = `agent ${ref} names the source ${sourceId}, which the inference of the runtime has to answer: give runtime({ inference }), or give the agent a model such as anthropic(..)`;
        return failed("no-model", message);
      }
      const port = tried(() => open(model));
      return "complete" in port
        ? port.complete(input, context, signal)
        : Promise.resolve(port);
    },
  };
}

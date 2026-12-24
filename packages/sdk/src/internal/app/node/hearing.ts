import type {
  InferenceDelta,
  OnDelta,
} from "@corbits-experimental/core-adapter-kit";

type Hears = (d: InferenceDelta) => void;
export interface Hearing {
  readonly onDelta: OnDelta;
  hear(runId: string, on: Hears): () => void;
}

/** Hands what a model says as it says it to whoever listens to that run. */
export function hearing(): Hearing {
  const listeners = new Map<string, Set<Hears>>();
  return {
    onDelta: (d, { runId }) => {
      for (const on of listeners.get(runId) ?? []) on(d);
    },
    hear: (runId, on) => {
      const all = listeners.get(runId) ?? new Set();
      listeners.set(runId, all.add(on));
      return () => {
        all.delete(on);
        if (all.size === 0) listeners.delete(runId);
      };
    },
  };
}

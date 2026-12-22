import type { InferenceSourceRef } from "@corbits-experimental/core-protocol";

const SNAPSHOT = /^-\d{4}-?\d{2}-?\d{2}$/u;

// A model as its maker names it, without the vendor a relay puts before it.
const bare = (model: string): string =>
  model.slice(model.lastIndexOf("/") + 1).replace(/-latest$/u, "");

// The source that answered when it is not the one asked: a relay or a
// provider that fell back to another model says so in its reply. A dated
// snapshot of the model asked is that model, not another.
export function servedBy(
  asked: Required<InferenceSourceRef>,
  answered: string | undefined,
): InferenceSourceRef | undefined {
  if (answered === undefined || answered === asked.model) return undefined;
  const [want, got] = [bare(asked.model), bare(answered)];
  if (got === want) return undefined;
  if (got.startsWith(want) && SNAPSHOT.test(got.slice(want.length))) {
    return undefined;
  }
  return { sourceId: asked.sourceId, model: answered };
}

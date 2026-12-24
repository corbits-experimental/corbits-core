import {
  memory,
  tool,
  type,
  type Operator,
  type RunState,
  type Stores,
  type Tool,
} from "@corbits-experimental/core";
import type { RunId } from "@corbits-experimental/core-protocol";

export function countWords(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

const WORD_COUNT = {
  name: "word_count",
  description: "Count the words in a text.",
  input: type({ text: "string" }),
} as const;

export type WordCount = Tool<"word_count", { text: string }, string>;

export const wordCount: WordCount = tool({
  ...WORD_COUNT,
  run: ({ text }) => String(countWords(text)),
});

// A `word_count` that never answers on its own: it resolves `called` when
// invoked and returns only when its call is aborted.
export function hangingWordCount(): {
  readonly tool: WordCount;
  readonly called: Promise<void>;
} {
  const { promise: called, resolve } = Promise.withResolvers<void>();
  return {
    called,
    tool: tool({
      ...WORD_COUNT,
      run: (_input, { signal }) => {
        resolve();
        return new Promise<string>((_, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      },
    }),
  };
}

// The stores of a family that keeps no blobs, with blobs in memory.
export const withBlobs = (stores: Omit<Stores, "blobs">): Stores => ({
  ...memory(),
  ...stores,
});

// Every run in the tree under `runId`, parent first.
export async function runTree(
  runtime: Operator,
  runId: RunId,
): Promise<RunState[]> {
  const state = await runtime.state(runId);
  const children = await Promise.all(
    Object.keys(state.children).map((child) => runTree(runtime, child)),
  );
  return [state, ...children.flat()];
}

// The first child `runId` started.
export async function childOf(runtime: Operator, runId: RunId): Promise<RunId> {
  const [child] = Object.keys((await runtime.state(runId)).children);
  if (child === undefined) throw new Error("no child spawned");
  return child;
}

// Polls until `check` holds.
export async function eventually(check: () => Promise<boolean>): Promise<void> {
  if (await check()) return;
  await Bun.sleep(10);
  await eventually(check);
}

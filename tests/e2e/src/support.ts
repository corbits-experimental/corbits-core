import type { Tool } from "@corbits-experimental/core-adapter-kit";
import type { LocalRuntime } from "@corbits-experimental/core-local";
import type { RunId, RunState } from "@corbits-experimental/core-protocol";

export const WORD_COUNT = {
  name: "word_count",
  description: "Count the words in a text.",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
};

export function countWords(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

export const wordCountTool: Tool = {
  ...WORD_COUNT,
  handler: (args) => String(countWords(String(args["text"] ?? ""))),
};

// A tool that never answers on its own: it resolves `called` when invoked and
// returns only when its call is aborted.
export function hanging(tool: Tool): {
  tool: Tool;
  called: Promise<void>;
} {
  const { promise: called, resolve } = Promise.withResolvers<void>();
  return {
    called,
    tool: {
      ...tool,
      handler: (_args, { signal }) => {
        resolve();
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      },
    },
  };
}

// Every run in the tree under `runId`, parent first.
export async function runTree(
  runtime: LocalRuntime,
  runId: RunId,
): Promise<RunState[]> {
  const state = await runtime.state(runId);
  const children = await Promise.all(
    Object.keys(state.children).map((child) => runTree(runtime, child)),
  );
  return [state, ...children.flat()];
}

// The first child `runId` started.
export async function childOf(
  runtime: LocalRuntime,
  runId: RunId,
): Promise<RunId> {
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

import {
  aborted,
  failure,
  type Tools,
} from "@corbits-experimental/core-protocol";
import { framed } from "./fault.ts";
import { answerCall, type Tool, type ToolHandler } from "./handlers.ts";

export interface ToolsFromHandlersOptions {
  // The tools, or a read of them when they are not known up front (a remote
  // server's). A read's throw is a Failure for `list` (a Fault's reason,
  // else a retryable `provider-error`) and an error result for `run`.
  tools: readonly Tool[] | ((signal: AbortSignal) => Promise<readonly Tool[]>);
}

const unexpected = (cause: unknown) =>
  failure({
    message: cause instanceof Error ? cause.message : String(cause),
    code: "provider-error",
    retryable: true,
  });

const byName = (tools: readonly Tool[]): Map<string, ToolHandler> =>
  new Map(tools.map((t) => [t.name, t.handler]));

// Outside a sidecar nothing was delivered for a tool to read.
const noCredential = (): undefined => undefined;

// A Tools port over tools: an unknown name is an error result coded
// `not-found`, a handler that throws is an error result with its message,
// and an aborted signal is the `aborted` Failure, before or during a call.
// Tools that are read answer a call from the last read, and a name it does
// not hold reads them again before it is unknown.
export function createToolsFromHandlers(
  options: ToolsFromHandlersOptions,
): Tools {
  const { tools } = options;
  const read =
    typeof tools === "function" ? tools : () => Promise.resolve(tools);
  let handlers = byName(typeof tools === "function" ? [] : tools);
  const reread = async (signal: AbortSignal) => {
    const listed = await read(signal);
    handlers = byName(listed);
    return listed;
  };
  const find = (name: string, signal: AbortSignal) =>
    handlers.get(name) ??
    (typeof tools === "function"
      ? reread(signal).then(() => handlers.get(name))
      : undefined);
  return {
    list(_input, _context, signal) {
      return framed(signal, { unexpected }, async () => ({
        tools: (await reread(signal)).map(
          ({ name, description, inputSchema }) =>
            structuredClone({ name, description, inputSchema }),
        ),
      }));
    },
    async run({ call, grants }, context, signal) {
      if (signal.aborted) return aborted();
      const use = { context, grants, signal, credential: noCredential };
      const result = await answerCall(call, (n) => find(n, signal), use);
      if (signal.aborted && result.isError === true) return aborted();
      return { ok: true, output: { result } };
    },
  };
}

import { realpathSync } from "node:fs";
import {
  createToolsFromHandlers,
  type Tool,
  type ToolHandler,
} from "@corbits-experimental/core-adapter-kit";
import type {
  GrantRef,
  ToolCall,
  Tools,
} from "@corbits-experimental/core-protocol";
import { configuredTools } from "./internal/tools.ts";

// Defence in depth only. The executor's director is expected to have issued
// `access.decide` for the call already and to pass the grants it matched; this
// hook lets a wiring re-check them (or gate tools outright) without the
// adapter knowing the access port. Returning false refuses the call.
export type Authorize = (
  call: ToolCall,
  grants: readonly GrantRef[],
) => boolean | Promise<boolean>;

export interface ToolsPosixOptions {
  // Every path a tool touches must resolve, symlinks followed, inside it.
  workdir: string;
  // Interpreter for `shell`, run as `<shell> -c <command>`.
  shell?: string;
  // Environment for `shell` and `git`; defaults to this process's.
  env?: Record<string, string | undefined>;
  // Ceiling for `shell` and `git`; a call may ask for less, never more.
  timeoutMs?: number;
  authorize?: Authorize;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

// A refusal is an error result coded `denied`, so a director can tell it
// from the tool failing.
const guarded =
  (handler: ToolHandler, authorize: Authorize): ToolHandler =>
  async (args, use) => {
    if (!(await authorize(use.call, use.grants))) {
      const message = `not authorized: ${use.call.name}`;
      return {
        content: message,
        isError: true,
        error: { code: "denied", message },
      };
    }
    return handler(args, use);
  };

// The Tools the port is built over, for a process of their own: a sidecar
// (`runSidecar({ tools })`) or `createIsolationInprocess({ tools })`. Same
// options, same checks, `authorize` included, so where they run changes
// nothing about what they allow.
export function posixTools(options: ToolsPosixOptions): Tool[] {
  const tools = configuredTools({
    // Throws for a missing workdir: a wiring mistake, caught at construction.
    realRoot: realpathSync(options.workdir),
    shell: options.shell ?? "/bin/sh",
    env: options.env ?? process.env,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  const { authorize } = options;
  if (authorize === undefined) return tools;
  return tools.map(({ name, description, inputSchema, handler }): Tool => ({
    name,
    description,
    inputSchema,
    handler: guarded(handler, authorize),
  }));
}

export function createToolsPosix(options: ToolsPosixOptions): Tools {
  return createToolsFromHandlers({ tools: posixTools(options) });
}

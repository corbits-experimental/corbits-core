import {
  createToolsLsp,
  type LanguageServerCommand,
} from "@corbits-experimental/core-adapter-tools-lsp";
import { createToolsMail } from "@corbits-experimental/core-adapter-tools-mail";
import {
  createToolsMcp,
  type McpServer,
} from "@corbits-experimental/core-adapter-tools-mcp";
import { createToolsPosix } from "@corbits-experimental/core-adapter-tools-posix";
import type { Tools, Messaging } from "@corbits-experimental/core-protocol";
import {
  listOf,
  required,
  type Env,
} from "@corbits-experimental/core-adapter-kit";
import { jsonOf, moduleTools, type Choices, type Wiring } from "./env.ts";

// A JSON object of servers by name; none is a misconfiguration.
function servers<S>(env: Env, name: string, tools: string): Record<string, S> {
  const found = jsonOf<Record<string, S>>(env, name, {});
  if (Object.keys(found).length === 0) {
    throw new Error(`TOOLS=${tools} needs ${name}`);
  }
  return found;
}

// TOOLS=mail sends over the MESSAGING chosen, so the tools are built with it.
type ToolsWiring = Wiring & { readonly messaging: Messaging };

// Language servers and MCP servers are processes or sessions, so their
// ports join the stack.
export const TOOLS: Choices<Tools, ToolsWiring> = {
  local: (wiring) => moduleTools(wiring).port,
  posix: ({ env }) =>
    createToolsPosix({ workdir: required(env, "TOOLS_WORKDIR") }),
  "posix+lsp": ({ env, stack }) => {
    const workdir = required(env, "TOOLS_WORKDIR");
    return stack.use(
      createToolsLsp({
        workdir,
        servers: servers<LanguageServerCommand>(
          env,
          "LSP_SERVERS",
          "posix+lsp",
        ),
        inner: createToolsPosix({ workdir }),
        diagnoseAfter: listOf(env, "LSP_DIAGNOSE_AFTER"),
      }),
    );
  },
  mail: ({ messaging }) => createToolsMail({ messaging }),
  mcp: ({ env, stack }) =>
    stack.use(
      createToolsMcp({
        servers: servers<McpServer>(env, "MCP_SERVERS", "mcp"),
      }),
    ),
};

// The driven ports and crypto of the reference stdio testee (testee.ts),
// each a fresh adapter per row with the fixture its suite takes: the
// deterministic harness a testee in any language provides the same way
// (conformance/stepped/wire.ts): a scripted provider, tools
// that fail, wait or hang on cue, and a sidecar that dies on its first
// message.

import type { Target } from "@corbits-experimental/core-protocol/conformance";
import { specCrypto } from "@corbits-experimental/core-protocol/conformance";
import {
  createToolsFromHandlers,
  defineTool,
} from "@corbits-experimental/core-adapter-kit";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import { createSecretsMemory } from "@corbits-experimental/core-adapter-secrets-memory";
import type { Inference } from "@corbits-experimental/core-protocol";
import { type } from "arktype";

const fresh = (
  make: () => unknown,
  fixture?: unknown,
  offers: readonly string[] = [],
): Target => ({
  make: () => Promise.resolve({ port: make() }),
  ...(fixture === undefined
    ? {}
    : { fixture: fixture as NonNullable<Target["fixture"]> }),
  offers,
});

const run = (id: string, name: string, args: Record<string, unknown> = {}) => ({
  call: { id, name, arguments: args },
  grants: [],
});

const TOOLS = [
  defineTool({
    name: "echo",
    input: type({ text: "string" }),
    handler: ({ text }) => text,
  }),
  defineTool({
    name: "ask",
    handler: (args) => ({ pending: { request: args } }),
  }),
  defineTool({
    name: "failed",
    handler: () => ({ content: "none left", isError: true }),
  }),
  defineTool({
    name: "gone",
    handler: () => ({
      content: "sold out",
      isError: true,
      error: { code: "sold-out", message: "sold out", retryable: false },
    }),
  }),
  defineTool({
    name: "busy",
    handler: () => ({
      content: "come back",
      isError: true,
      error: { code: "busy", message: "come back", retryAfterMs: 30_000 },
    }),
  }),
  defineTool({
    name: "wait",
    handler: (_args, { signal }) =>
      new Promise<string>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("stopped")));
      }),
  }),
];

const TOOLS_FIXTURE = {
  known: run("c1", "echo", { text: "hi" }),
  failing: run("c2", "failed"),
  notAgain: run("c6", "gone"),
  sayingWhen: run("c7", "busy"),
  pending: {
    input: run("c3", "ask", { n: 3 }),
    pending: { request: { n: 3 } },
  },
  badArgument: {
    input: run("c4", "echo", { text: 1 }),
    content: "arguments for echo: text must be a string (was a number)",
  },
  hanging: run("c5", "wait"),
};

const AT = "2026-01-01T12:00:00.000Z";
const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, thinking: 0 };
const REQUEST = {
  source: { sourceId: "testee" },
  turns: [{ role: "user", content: [{ type: "text", text: "hi" }], at: AT }],
  tools: [],
};
const READ = { name: "read", description: "", inputSchema: {} };

// A script answers in order whatever it is asked, so the fixture's requests
// are told apart by whether they offer a tool.
function inference(): Inference {
  const reply = createInferenceScripted({
    script: [{ content: [{ type: "text", text: "one" }], usage: USAGE }],
  });
  const calling = createInferenceScripted({
    script: [
      {
        content: [
          { type: "tool_call", id: "c1", name: "read", arguments: { p: 1 } },
        ],
        usage: USAGE,
      },
    ],
  });
  return {
    complete: (input, context, signal) =>
      (input.tools.length > 0 ? calling : reply).complete(
        input,
        context,
        signal,
      ),
  };
}

const READER = [
  process.execPath,
  new URL("./fake-reader-server.ts", import.meta.url).pathname,
];
const DYING = [
  process.execPath,
  "-e",
  `console.log(JSON.stringify({ type: "hello", publicKey: "k" })); process.stdin.on("data", () => process.exit(1));`,
];

function isolation(): Target {
  return {
    make: () => {
      const port = createIsolationSubprocess();
      return Promise.resolve({
        port,
        dispose: async () => {
          await port[Symbol.asyncDispose]();
        },
      });
    },
    fixture: {
      spec: { command: READER },
      reader: "read",
      dying: { command: DYING },
    },
    offers: ["reader", "dying"],
  };
}

export const DRIVEN_PORTS: Readonly<Record<string, Target>> = {
  crypto: fresh(() => createCryptoWebcrypto()),
  access: fresh(
    () =>
      createAccessStatic({
        rules: [
          {
            agent: "agent:alice",
            action: "tool:read",
            resource: "doc:1",
            decision: "allow",
          },
          {
            agent: "agent:alice",
            action: "tool:delete",
            resource: "*",
            decision: "deny",
          },
        ],
      }),
    {
      allowed: { agent: "agent:alice", action: "tool:read", resource: "doc:1" },
      denied: {
        agent: "agent:alice",
        action: "tool:delete",
        resource: "doc:1",
      },
    },
  ),
  secrets: fresh(
    () =>
      createSecretsMemory({
        crypto: specCrypto(["seal"]),
        entries: {
          gh: {
            credentialId: "github",
            version: "3",
            material: new TextEncoder().encode("testee-material"),
            allow: ["agent-a"],
          },
        },
      }),
    { agent: "agent-a", handle: "gh" },
  ),
  isolation: isolation(),
  tools: fresh(() => createToolsFromHandlers({ tools: TOOLS }), TOOLS_FIXTURE, [
    "failing",
    "not-again",
    "saying-when",
    "pending",
    "bad-argument",
    "hanging",
  ]),
  messaging: fresh(() => createMessagingMemory(), {
    message: { to: "testee@example.invalid", content: "hi" },
  }),
  inference: fresh(inference, {
    reply: { input: REQUEST, text: "one" },
    toolCall: {
      input: { ...REQUEST, tools: [READ] },
      name: "read",
      arguments: { p: 1 },
    },
  }),
};

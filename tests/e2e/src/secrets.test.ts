// An agent's tools run in a sidecar that holds the credential the agent
// names (rules `adapter.isolation.*`): resolved, sealed for the sidecar and delivered
// under its name, read there by the tool that uses it, and never in the log.
// The executor stops the sidecar when the run ends.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { callTool } from "@corbits-experimental/core-adapter-inference-scripted";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import type { ToolHandler } from "@corbits-experimental/core-adapter-kit";
import { createSecretsMemory } from "@corbits-experimental/core-adapter-secrets-memory";
import {
  runLocal,
  type RunLocalResult,
} from "@corbits-experimental/core-local";
import {
  type Event,
  type Director,
  type SidecarSpec,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const SECRET = "sk-live-not-for-logs-0123456789";
const HANDLE = "billing-api-key";
const INVOICES = "INV-7 (120 EUR), INV-9 (40 EUR)";

const invoices = {
  name: "invoices",
  description: "Open invoices from the billing API.",
  inputSchema: { type: "object" },
};

function billing(spec?: SidecarSpec): Director {
  return defineAgent({
    id: "billing",
    systemPrompt: "Answer questions about invoices.",
    tools: [invoices],
    isolation: {
      ...(spec === undefined ? {} : { spec }),
      credentials: { apiKey: HANDLE },
    },
  });
}

const script = [callTool("invoices"), "Two open invoices."];

// The tool's result as the model read it.
function toolResult(result: RunLocalResult): unknown {
  for (const { turn } of result.state.conversation) {
    for (const block of turn.content) {
      if (block.type === "tool_result") return block.content;
    }
  }
  return undefined;
}

function expectNoSecret(events: readonly Event[]): void {
  const log = JSON.stringify(events);
  expect(log).not.toContain(SECRET);
  expect(log).not.toContain(btoa(SECRET));
  expect(log).not.toContain('"envelope"');
}

function expectStoppedAtTheEnd(result: RunLocalResult): void {
  expect(result.events.slice(-3).map((e) => e.kind)).toEqual([
    "run.completed",
    "intent.isolation.stop",
    "outcome.isolation.stop",
  ]);
  expect(result.state.isolation).toMatchObject([
    { status: "stopped", delivered: { apiKey: expect.any(String) } },
  ]);
}

test("`runLocal` runs an isolated agent unchanged: its tools run in an in-process sidecar, and `secrets` gives each credential by its handle [sdk.agent.isolation.local]", async () => {
  const handler: ToolHandler = (_args, { credential }) =>
    credential("apiKey") === SECRET ? INVOICES : "no key";
  const result = await runLocal(billing(), {
    input: "List my open invoices.",
    script,
    tools: [{ ...invoices, handler }],
    secrets: { [HANDLE]: SECRET },
  });
  expect(result.status).toBe("completed");
  expect(result.output).toBe("Two open invoices.");
  expect(toolResult(result)).toEqual([{ type: "text", text: INVOICES }]);
  expectStoppedAtTheEnd(result);
  expectNoSecret(result.events);
});

test("a sidecar process reads its credential, uses it, and is stopped with the run", async () => {
  const seen: (string | null)[] = [];
  await using api = Bun.serve({
    port: 0,
    fetch: (request) => {
      const auth = request.headers.get("authorization");
      seen.push(auth);
      return auth === `Bearer ${SECRET}`
        ? new Response(INVOICES)
        : new Response("unauthorized", { status: 401 });
    },
  });
  const spawned: ReturnType<typeof Bun.spawn>[] = [];
  const spawn = ((...args: Parameters<typeof Bun.spawn>) => {
    const proc = Bun.spawn(...args);
    spawned.push(proc);
    return proc;
  }) as typeof Bun.spawn;
  await using isolation = createIsolationSubprocess({ spawn });
  const sidecar = join(import.meta.dir, "fake-billing-server.ts");
  const spec = {
    command: [process.execPath, sidecar],
    env: { BILLING_URL: api.url.origin },
  };
  const result = await runLocal(billing(spec), {
    input: "List my open invoices.",
    script,
    secrets: { [HANDLE]: SECRET },
    ports: { isolation },
  });
  expect(result.status).toBe("completed");
  expect(toolResult(result)).toEqual([{ type: "text", text: INVOICES }]);
  expect(seen).toEqual([`Bearer ${SECRET}`]);
  expectStoppedAtTheEnd(result);
  expectNoSecret(result.events);
  expect(spawned).toHaveLength(1);
  expect(await spawned[0]?.exited).toBe(0);
});

test("a credential the agent may not use fails the run, naming it", async () => {
  const secrets = createSecretsMemory({
    crypto: createCryptoWebcrypto(),
    entries: {
      [HANDLE]: {
        credentialId: "cred-1",
        version: "v1",
        material: new TextEncoder().encode(SECRET),
        allow: ["agent:someone-else"],
      },
    },
  });
  const result = await runLocal(billing(), {
    input: "List my open invoices.",
    script,
    tools: [{ ...invoices, handler: () => INVOICES }],
    ports: { secrets },
  });
  expect(result.status).toBe("failed");
  expect(result.state.status.error).toMatchObject({
    code: "denied",
    message: `agent billing: credential apiKey (handle ${HANDLE}) was not delivered: agent:billing may not use ${HANDLE}`,
  });
  expect(result.state.isolation.map((s) => s.status)).toEqual(["stopped"]);
});

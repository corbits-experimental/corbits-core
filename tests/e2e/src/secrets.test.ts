// An agent's tools run in a sidecar that holds the credential the agent
// names (rules `adapter.isolation.*`): resolved, sealed for the sidecar and delivered
// under its name, read there by the tool that uses it, and never in the log.
// The executor stops the sidecar when the run ends.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import { createSecretsMemory } from "@corbits-experimental/core-adapter-secrets-memory";
import {
  agent,
  tool,
  type Agent,
  type Event,
  type RuntimeOptions,
} from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";
import type {
  RunReport,
  SidecarSpec,
  ToolDefinition,
} from "@corbits-experimental/core-protocol";

const SECRET = "sk-live-not-for-logs-0123456789";
const HANDLE = "billing-api-key";
const INVOICES = "INV-7 (120 EUR), INV-9 (40 EUR)";

const invoices = {
  name: "invoices",
  description: "Open invoices from the billing API.",
  inputSchema: { type: "object" },
};

function billing(
  offered: ToolDefinition,
  spec?: SidecarSpec,
): Agent<string, false> {
  return agent({
    name: "billing",
    instructions: "Answer questions about invoices.",
    tools: [offered],
    isolation: {
      ...(spec === undefined ? {} : { spec }),
      credentials: { apiKey: HANDLE },
    },
  });
}

interface Ran extends RunReport {
  readonly events: readonly Event[];
}

// One run of the agent in a runtime of its own, closed once it has ended.
async function ran(
  billed: Agent<string, false>,
  options: Pick<RuntimeOptions, "secrets" | "adapters">,
): Promise<Ran> {
  await using app = testRuntime({
    ...options,
    replies: [calls("invoices"), "Two open invoices."],
  });
  const report = await app.operator.run(billed, {
    input: "List my open invoices.",
  });
  return { ...report, events: await app.operator.events(report.runId) };
}

// The tool's result as the model read it.
function toolResult(result: Ran): unknown {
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

function expectStoppedAtTheEnd(result: Ran): void {
  expect(result.events.slice(-3).map((e) => e.kind)).toEqual([
    "run.completed",
    "intent.isolation.stop",
    "outcome.isolation.stop",
  ]);
  expect(result.state.isolation).toMatchObject([
    { status: "stopped", delivered: { apiKey: expect.any(String) } },
  ]);
}

test("a runtime of one process runs an isolated agent unchanged: its tools run in an in-process sidecar, and `secrets` gives each credential by its handle [sdk.agent.isolation.local][adapter.isolation.inprocess.local-default]", async () => {
  const handled = tool({
    name: "invoices",
    description: invoices.description,
    run: (_input, { credential }) =>
      credential("apiKey") === SECRET ? INVOICES : "no key",
  });
  const result = await ran(billing(handled), { secrets: { [HANDLE]: SECRET } });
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
  const result = await ran(billing(invoices, spec), {
    secrets: { [HANDLE]: SECRET },
    adapters: { isolation },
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
  const handled = tool({
    name: "invoices",
    description: invoices.description,
    run: () => INVOICES,
  });
  const result = await ran(billing(handled), { adapters: { secrets } });
  expect(result.status).toBe("failed");
  expect(result.state.status.error).toMatchObject({
    code: "denied",
    message: `agent billing: credential apiKey (handle ${HANDLE}) was not delivered: agent:billing may not use ${HANDLE}`,
  });
  expect(result.state.isolation.map((s) => s.status)).toEqual(["stopped"]);
});

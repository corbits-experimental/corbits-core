// The deployable hub and worker, built from environment maps alone: an
// isolated agent's tool runs in an in-process sidecar with the DIRECTORS
// module's tools and a credential read from the map, never from the
// process's own environment.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { createHubApp } from "@corbits-experimental/core-app-hub";
import { createWorkerApp } from "@corbits-experimental/core-app-worker";
import type { RunReport, RunState } from "@corbits-experimental/core-protocol";
import { directors, SECRET } from "./billing-directors.ts";
import { directors as charging } from "./payment-directors.ts";
import { eventually } from "./support.ts";

// What the model read back from its tool calls.
function toolResults(state: RunState | undefined): string {
  const results = state?.conversation.flatMap(({ turn }) =>
    turn.content.flatMap((block) =>
      block.type === "tool_result" ? [block.content] : [],
    ),
  );
  return JSON.stringify(results);
}

// The hub app on a real socket and an operator's call to it, answered as
// JSON. Disposing it stops the server, then disposes the app.
async function servedHub() {
  const app = await createHubApp({
    HUB_TOKENS: JSON.stringify({
      operator: [{ id: "op", token: "op" }],
      executor: [{ id: "worker", token: "ex", serves: ["*"] }],
    }),
  });
  const server = Bun.serve({ port: 0, fetch: (req) => app.fetch(req) });
  const { origin } = server.url;
  return {
    origin,
    call: async (path: string, body?: unknown): Promise<unknown> => {
      const response = await fetch(`${origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer op" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return response.json();
    },
    [Symbol.asyncDispose]: async () => {
      await server.stop(true);
      await app[Symbol.asyncDispose]();
    },
  };
}

test("the worker app runs an isolated agent end to end from an env map", async () => {
  expect(process.env["BILLING_KEY"]).toBeUndefined();
  await using hub = await servedHub();
  await using worker = await createWorkerApp({
    HUB_URL: hub.origin,
    HUB_TOKEN: "ex",
    ACCESS_ALLOW_ALL: "1",
    DIRECTORS: join(import.meta.dir, "billing-directors.ts"),
    SECRETS: "env",
    SECRETS_HANDLES: JSON.stringify({
      "billing-api-key": { env: "BILLING_KEY", allow: ["*"] },
    }),
    BILLING_KEY: SECRET,
  });
  const { runId } = (await hub.call("/runs", {
    directorRef: directors.billing.ref,
    trigger: { type: "manual", payload: "Any open invoices?" },
  })) as { runId: string };
  let state: RunState | undefined;
  await eventually(async () => {
    const report = (await hub.call(`/runs/${runId}`)) as RunReport;
    state = report.state;
    return report.status === "completed";
  });
  expect(toolResults(state)).toContain("INV-7");
  const log = JSON.stringify(await hub.call(`/runs/${runId}/events`));
  expect(log).not.toContain(SECRET);
});

test("the worker app runs a director that uses a module, with the adapter its DIRECTORS module exports", async () => {
  await using hub = await servedHub();
  await using worker = await createWorkerApp({
    HUB_URL: hub.origin,
    HUB_TOKEN: "ex",
    ACCESS_ALLOW_ALL: "1",
    DIRECTORS: join(import.meta.dir, "payment-directors.ts"),
  });
  const { runId } = (await hub.call("/runs", {
    directorRef: charging.checkout.ref,
    trigger: { type: "manual", payload: {} },
  })) as { runId: string };
  let report: RunReport | undefined;
  await eventually(async () => {
    report = (await hub.call(`/runs/${runId}`)) as RunReport;
    return report.status === "completed";
  });
  expect(report?.output).toEqual({ charge: { chargeId: "ch-5" } });
});

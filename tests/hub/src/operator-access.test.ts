// The rows of hub/operator-access.jsonl (rules `op.operator.*`): a static operator
// token with a scope sees and starts only runs carrying it, calls no port,
// and one whose scope is no labels stops the hub being created.

import { expect, test } from "bun:test";
import {
  createHub,
  type Hub,
  type OperatorToken,
} from "@corbits-experimental/core-hub";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import { call, memoryPorts, OPERATOR } from "./index.ts";

interface Given {
  readonly credential: Omit<OperatorToken, "token" | "sha256">;
  readonly runs?: readonly {
    readonly runId: string;
    readonly labels: Record<string, string>;
  }[];
  readonly call?: {
    readonly method: string;
    readonly path: string;
    readonly body?: unknown;
  };
}

const SCOPED = "scoped-token-0123456789";
const TRIGGER = { type: "manual", payload: null };

function hubFor(given: Given): Hub {
  return createHub({
    ports: memoryPorts(),
    tokens: {
      operator: [
        { id: "operator", token: OPERATOR },
        { ...given.credential, token: SCOPED },
      ],
    },
  });
}

async function judged(given: Given): Promise<unknown> {
  let hub: Hub;
  try {
    hub = hubFor(given);
  } catch {
    return "not created";
  }
  await Promise.all(
    (given.runs ?? []).map(({ runId, labels }) =>
      call(hub, "POST", "/runs", {
        runId,
        directorRef: "p",
        trigger: TRIGGER,
        labels,
      }),
    ),
  );
  if (given.call === undefined) return "created";
  const { method, path, body } = given.call;
  const answer = await call<Record<string, unknown>>(
    hub,
    method,
    path,
    body,
    SCOPED,
  );
  if (answer.status >= 400) return { refused: { code: answer.body["error"] } };
  if (path === "/runs" && method === "GET") {
    const runs = answer.body["runs"] as { runId: string }[];
    return { runIds: runs.map((row) => row.runId) };
  }
  const { runId } = answer.body as { runId: string };
  const run = await call<{ state: { status: { labels?: unknown } } }>(
    hub,
    "GET",
    `/runs/${runId}`,
    undefined,
    SCOPED,
  );
  return { labels: run.body.state.status.labels };
}

for (const row of readVectors<Given, unknown>("hub/operator-access.jsonl")) {
  test(row.name, async () => {
    expect(
      match(row.answer, await judged(row.given), { matching: "exact" }),
    ).toBeUndefined();
  });
}

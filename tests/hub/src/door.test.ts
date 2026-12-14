// The hub's own words on what an executor may not do (rules `hub.door.*`), over a
// real socket: a refusal's detail says what to change and names no other
// executor's lease. Who may do what, by status and code, is data
// (conformance hub/http-door.jsonl); the wording is this hub's.

import { expect, test } from "bun:test";
import type { RunId } from "@corbits-experimental/core-protocol";
import {
  answerOf,
  EXEC,
  EXECUTOR,
  event,
  memoryHub,
  OPERATOR,
  served,
} from "./index.ts";

const OTHER = "other-executor-token-0123456789";
const DESK = "desk-executor-token-0123456789";

const executors = [
  { id: "other", token: OTHER, serves: ["*"] },
  { id: "desk", token: DESK, serves: ["deployer"], spawns: ["deployer/*"] },
];

type Answer = { status: number; body: unknown };
type Post = (path: string, body: unknown, token?: string) => Promise<Answer>;

// A hub behind a socket, and a POST to it as a token's holder.
async function socketed(
  options: Parameters<typeof memoryHub>[0] = {},
  body: (post: Post) => Promise<void>,
): Promise<void> {
  const { hub } = memoryHub({ executors, ...options });
  const server = served(hub);
  const post: Post = async (path, json, token = OPERATOR) =>
    answerOf(
      await fetch(`${server.url}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(json),
      }),
    );
  try {
    await body(post);
  } finally {
    await server.stop();
  }
}

async function started(post: Post, directorRef: string): Promise<RunId> {
  const trigger = { type: "manual", payload: null };
  const { body } = await post("/runs", { directorRef, trigger });
  return (body as { runId: RunId }).runId;
}

async function acquired(post: Post, runId: RunId, token: string, id: string) {
  const { body } = await post(
    "/ports/lease/acquire",
    { runId, executorId: id, ttlMs: 1_000 },
    token,
  );
  return (body as { lease: number }).lease;
}

const resolved = (runId: RunId, lease: number, id = EXEC) => ({
  ...event(runId, lease, "director.resolved", {
    directorRef: "deployer",
    directorHash: "sha256-d",
  }),
  actor: { executorId: id, lease },
});

// A run the honest executor holds.
async function held(post: Post): Promise<{ runId: RunId; lease: number }> {
  const runId = await started(post, "deployer");
  return { runId, lease: await acquired(post, runId, EXECUTOR, EXEC) };
}

test("a refusal of an executor that does not hold the lease names no lease: pull and ack are each `lease lost`, detail saying to acquire it first [hub.auth.refusal.no-secret]", async () => {
  await socketed({}, async (post) => {
    const { runId } = await held(post);
    const inbox = await Promise.all([
      post("/ports/inbox/pull", { runId, max: 10 }, OTHER),
      post("/ports/inbox/ack", { runId, inputIds: ["m-1"] }, OTHER),
    ]);
    const refused = {
      status: 409,
      body: {
        error: "lease lost",
        detail: `run ${runId} is not held by executor other: acquire its lease first`,
      },
    };
    expect(inbox).toEqual([refused, refused]);
  });
});

test("a refusal's detail says what to change: a spawn outside a credential's spawns names the ref and says to give the credential spawns that cover it [hub.auth.refusal.detail]", async () => {
  await socketed({}, async (post) => {
    const runId = await started(post, "deployer");
    const lease = await acquired(post, runId, DESK, "desk");
    const spawn = (ref: string, child: string) => ({
      ...event(runId, lease, "child.spawned", {
        childRunId: child,
        directorRef: ref,
        input: { ref: "json:{}" },
      }),
      actor: { executorId: "desk", lease },
    });
    const append = (events: unknown[], expectedSeq: number) =>
      post(
        "/ports/log-store/append",
        { runId, expectedSeq, lease, events },
        DESK,
      );
    const outside = await append(
      [resolved(runId, lease, "desk"), spawn("coder", "child-1")],
      1,
    );
    expect(outside).toEqual({
      status: 403,
      body: {
        error: "forbidden",
        detail:
          "events[1] (child.spawned) starts coder, which executor desk may not spawn: give its credential spawns that cover coder",
      },
    });
    const inside = await append(
      [resolved(runId, lease, "desk"), spawn("deployer/check", "child-2")],
      1,
    );
    expect(inside.body).toEqual({ ok: true, head: 3 });
  });
});

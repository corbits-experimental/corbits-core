// A hub on memory adapters and a worker that works for it, wired the way
// apps/hub and apps/worker wire them, for the hub end-to-end tests.

import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import {
  createInferenceScripted,
  type ScriptedReply,
} from "@corbits-experimental/core-adapter-inference-scripted";
import {
  createToolsFromHandlers,
  type Tool,
} from "@corbits-experimental/core-adapter-kit";
import { createWorker, type Worker } from "@corbits-experimental/core-worker";
import {
  acquire,
  EXEC,
  EXECUTOR,
  memoryHub,
  OPERATOR,
  type TestHub,
} from "@corbits-experimental/core-tests-hub";
import {
  createRemotePorts,
  type Access,
  type AppendRequest,
  type AppendResult,
  type Director,
  type Event,
  type RunId,
} from "@corbits-experimental/core-protocol";

export { EXEC, EXECUTOR, OPERATOR } from "@corbits-experimental/core-tests-hub";

export interface Rig {
  readonly worker: Worker;
  // Every response body the hub sent, operator's and worker's alike.
  readonly bodies: Promise<string>[];
  readonly errors: unknown[];
  // An operator call to the public API.
  call(method: string, path: string, body?: unknown): Promise<Response>;
  close(): Promise<void>;
}

export interface RigOptions {
  readonly directors: Readonly<Record<string, Director>>;
  readonly script: readonly ScriptedReply[];
  readonly tools?: readonly Tool[];
  // Serve the hub on a real socket instead of calling it in-process.
  readonly socket?: boolean;
  // How the hub mints run ids.
  readonly ids?: () => string;
}

export function rig(options: RigOptions): Rig {
  const { hub } = memoryHub(options.ids ? { ids: options.ids } : {});
  const server = options.socket
    ? Bun.serve({ port: 0, idleTimeout: 60, fetch: (req) => hub.fetch(req) })
    : undefined;
  const endpoint = server?.url.origin ?? "http://localhost";
  const bodies: Promise<string>[] = [];
  const send = async (url: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(url, init);
    const res = await (server ? fetch(req) : hub.fetch(req));
    bodies.push(res.clone().text());
    return res;
  };
  const errors: unknown[] = [];
  const worker = createWorker({
    endpoint,
    token: EXECUTOR,
    directors: Object.values(options.directors),
    ports: {
      inference: createInferenceScripted({ script: options.script }),
      tools: createToolsFromHandlers({ tools: options.tools ?? [] }),
      access: allowAll(),
    },
    backoffMs: 10,
    fetch: send,
    onError: (error) => errors.push(error),
  });
  return {
    worker,
    bodies,
    errors,
    call: (method, path, body) =>
      send(`${endpoint}${path}`, {
        method,
        headers: { authorization: `Bearer ${OPERATOR}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    close: async () => {
      await worker[Symbol.asyncDispose]();
      await server?.stop(true);
    },
  };
}

// An access port that allows every call.
export function allowAll(): Access {
  return createAccessStatic({
    rules: [{ action: "*", resource: "*", decision: "allow" }],
  });
}

// A run's `run.started`, read over HTTP as an executor; the
// `director.resolved` that would follow it, unsealed; and an append after
// it under a lease the executor acquired.
export interface AfterStart {
  readonly started: Event;
  readonly resolved: AppendRequest["events"];
  append(events: AppendRequest["events"]): Promise<AppendResult>;
}

export async function afterStart(
  hub: TestHub["hub"],
  runId: RunId,
): Promise<AfterStart> {
  // In-process HTTP holds no connection, so nothing is left to dispose.
  const store = createRemotePorts(hub.connect(EXECUTOR)).logStore;
  const lease = await acquire(hub, runId);
  const [started] = await store.read({ runId });
  if (started === undefined) throw new Error(`${runId} has no log`);
  const { directorRef } = started.data as { directorRef: string };
  const next = {
    v: 1,
    runId,
    id: "next",
    at: started.at,
    causationId: started.id,
    actor: { executorId: EXEC, lease },
    kind: "director.resolved",
    data: { directorRef, directorHash: "sha256-next" },
  } as const;
  return {
    started,
    resolved: [next],
    append: (events) => store.append({ runId, expectedSeq: 1, lease, events }),
  };
}

export async function json<T>(response: Promise<Response>): Promise<T> {
  return (await (await response).json()) as T;
}

// The kinds of every SSE `event` frame of a stream that ends with its run.
export async function streamedKinds(response: Response): Promise<string[]> {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((frame) => frame.includes("\nevent: event\n"))
    .map((frame) => {
      const data = frame.split("\n").find((line) => line.startsWith("data: "));
      return (JSON.parse(data?.slice(6) ?? "{}") as { kind: string }).kind;
    });
}

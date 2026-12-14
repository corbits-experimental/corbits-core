import { createIsolationDocker } from "@corbits-experimental/core-adapter-isolation-docker";
import { createIsolationInprocess } from "@corbits-experimental/core-adapter-isolation-inprocess";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import { createMessagingHttp } from "@corbits-experimental/core-adapter-messaging-http";
import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import { httpCaller } from "@corbits-experimental/core-adapter-kit";
import {
  createClientTransportHttp,
  type Blobs,
  type Inbox,
  type Isolation,
  type Messaging,
} from "@corbits-experimental/core-protocol";
import {
  hubOf,
  moduleTools,
  numberOf,
  optional,
  type Choices,
  type Wiring,
} from "./env.ts";
import { messagingMail } from "./mail.ts";

// In process, a sidecar runs the DIRECTORS module's tools; in a process or a
// container, the reference sidecar runs none of its own.
export const ISOLATION: Choices<Isolation> = {
  inprocess: (wiring) => {
    const tools = moduleTools(wiring);
    return createIsolationInprocess({
      crypto: wiring.crypto,
      tools: (context) => tools.of(context.directorRef),
    });
  },
  subprocess: ({ stack }) => stack.use(createIsolationSubprocess()),
  docker: ({ env, stack }) => {
    const cpus = numberOf(env, "DOCKER_CPUS");
    const memoryMb = numberOf(env, "DOCKER_MEMORY_MB");
    return stack.use(
      createIsolationDocker({
        ...optional(env, "DOCKER_IMAGE", "image"),
        ...(cpus === undefined ? {} : { cpus }),
        ...(memoryMb === undefined ? {} : { memoryMb }),
      }),
    );
  },
};

// Messages that arrive go to their runs as any input from outside does,
// through the hub's `POST /runs/:id/inputs`, an operator route that is JSON
// over HTTP: the inbox is the node's, and no remote caller
// pushes to it. HUB_OPERATOR_URL is the hub's http(s): endpoint when
// HUB_URL is a WebSocket one.
const hubInbox = ({ env }: Wiring): Pick<Inbox, "push"> => {
  const hub = hubOf(env);
  const call = httpCaller({
    ...hub,
    endpoint: env["HUB_OPERATOR_URL"] || hub.endpoint,
  });
  return {
    push: async ({ runId, input }, signal) => {
      await call(`runs/${encodeURIComponent(runId)}/inputs`, input, signal);
      return { ok: true };
    },
  };
};

// A received message's attachments go to its run the same way, through the
// hub's `PUT /runs/:id/blobs`, before the input names them.
const hubBlobs = ({ env }: Wiring): Pick<Blobs, "put"> => {
  const hub = hubOf(env);
  const { base, fetch: send } = createClientTransportHttp({
    ...hub,
    endpoint: env["HUB_OPERATOR_URL"] || hub.endpoint,
  });
  return {
    put: async ({ runId, size, bytes }, signal) => {
      const response = await send(
        `${base}/runs/${encodeURIComponent(runId)}/blobs`,
        {
          method: "PUT",
          headers: {
            authorization: `Bearer ${hub.token}`,
            "content-type": "application/octet-stream",
            ...(size === undefined ? {} : { "content-length": String(size) }),
          },
          body: bytes,
          duplex: "half",
          ...(signal === undefined ? {} : { signal }),
        } as RequestInit,
      );
      if (!response.ok) {
        throw new Error(
          `runs/${runId}/blobs answered ${String(response.status)}`,
        );
      }
      const { blob, size: counted } = (await response.json()) as {
        blob: string;
        size: number;
      };
      return { blob, size: counted };
    },
  };
};

export const MESSAGING: Choices<Messaging> = {
  memory: () => createMessagingMemory(),
  http: (wiring) =>
    createMessagingHttp({
      inbox: hubInbox(wiring),
      blobs: hubBlobs(wiring),
      ...optional(wiring.env, "MESSAGING_WEBHOOK_URL", "webhookUrl"),
    }),
  mail: (wiring) =>
    wiring.stack.use(
      messagingMail(wiring.env, hubInbox(wiring), hubBlobs(wiring)),
    ),
};

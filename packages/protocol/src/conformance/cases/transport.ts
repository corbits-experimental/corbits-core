import type { Inbox } from "../../internal/ports/inbox.ts";
import { RemoteError } from "../../internal/transport/call.ts";
import type {
  ClientTransport,
  RemotePorts,
} from "../../internal/transport/transport.ts";
import { check, equal } from "./assert.ts";
import { blobsCases } from "./blobs.ts";
import { signal } from "./log-store-events.ts";
import { inboxCases } from "./inbox.ts";
import { leaseCases } from "./lease.ts";
import { logStoreCases } from "./log-store.ts";
import { fresh, live, sleep, type Case } from "./support.ts";

// A node reached over the transport under test, made
// fresh for each case. `another` is a second node on the same backing,
// reached afresh.
export interface TransportPorts {
  // The node's ports over the transport, as `token`'s holder; a case
  // disposes what it makes.
  remote(token: string): RemotePorts;
  // The client transport itself, for a call no port makes.
  readonly transport: ClientTransport;
  // The node's own push, which no remote operation makes.
  readonly push: Inbox["push"];
  // A token the node admits to every port operation.
  readonly operator: string;
  // A token the node admits as it does `operator` until `revoke` is
  // called, and never after.
  readonly revocable: string;
  revoke(): void;
}

// A port suite's cases over the transport, as the node's operator.
function through<P>(
  port: string,
  cases: readonly Case<P>[],
  pick: (ports: TransportPorts, remote: RemotePorts) => P,
): Case<TransportPorts>[] {
  return cases.map((c) => ({
    name: `${port}: ${c.name}`,
    rules: [
      "op.remote-ports.is-port",
      "op.remote-ports.conforms",
      "op.answer.port-result",
    ],
    run: async (ports, _, another) => {
      await using remote = ports.remote(ports.operator);
      const others: AsyncDisposable[] = [];
      try {
        await c.run(pick(ports, remote), undefined, async () => {
          const next = await another();
          const made = next.remote(next.operator);
          others.push(made);
          return pick(next, made);
        });
      } finally {
        await Promise.all(others.map((made) => made[Symbol.asyncDispose]()));
      }
    },
  }));
}

async function refusedWith(call: Promise<unknown>): Promise<number> {
  try {
    await call;
  } catch (error) {
    check(error instanceof RemoteError, `a RemoteError, not ${String(error)}`);
    return error.status;
  }
  throw new Error("answered where it should be refused");
}

const HELD_MS = 2_000;
const RUN_ID = new TextEncoder().encode("runId");

export const transportCases: readonly Case<TransportPorts>[] = [
  ...through("log-store", logStoreCases, (_, remote) => remote.logStore),
  ...through("lease", leaseCases, (_, remote) => remote.lease),
  ...through("inbox", inboxCases, (ports, remote) => ({
    ...remote.inbox,
    push: ports.push,
  })),
  ...through("blobs", blobsCases, (_, remote) => remote.blobs),
  {
    name: "a held pull answers when an input arrives while it waits",
    rules: ["wire.transport.suite#held-woken"],
    run: async (ports) => {
      await using remote = ports.remote(ports.operator);
      const runId = fresh("run");
      const pulled = remote.inbox.pull({ runId, max: 1, waitMs: HELD_MS });
      await sleep(50);
      await ports.push({ runId, input: signal("woken") }, live());
      const inputs = await pulled;
      equal(inputs.length, 1, "inputs pulled");
    },
  },
  {
    name: "aborting a held call rejects it with an AbortError",
    rules: ["wire.transport.suite#held-aborted", "op.remote-error.abort"],
    run: async (ports) => {
      await using remote = ports.remote(ports.operator);
      const abort = new AbortController();
      const pulled = remote.inbox.pull(
        { runId: fresh("run"), max: 1, waitMs: HELD_MS },
        abort.signal,
      );
      await sleep(50);
      abort.abort();
      const error = await pulled.catch((e: unknown) => e);
      check(
        error instanceof Error && error.name === "AbortError",
        `an AbortError, not ${String(error)}`,
      );
    },
  },
  {
    name: "the door judges a held call again as it answers: a credential revoked while it waited is refused",
    rules: ["wire.transport.suite#door-held"],
    run: async (ports) => {
      await using remote = ports.remote(ports.revocable);
      const pulled = remote.inbox.pull({
        runId: fresh("run"),
        max: 1,
        waitMs: 300,
      });
      await sleep(50);
      ports.revoke();
      equal(await refusedWith(pulled), 401, "status");
    },
  },
  {
    name: "the credential rides every call: a revoked one is refused at its next call on the same connection",
    rules: ["wire.credential.every-call"],
    run: async (ports) => {
      await using remote = ports.remote(ports.revocable);
      const runId = fresh("run");
      equal(await remote.logStore.head({ runId }), 0, "head before");
      ports.revoke();
      equal(await refusedWith(remote.logStore.head({ runId })), 401, "status");
    },
  },
  {
    name: "a media type the node does not speak is answered 415 with no body",
    rules: ["wire.media.unspoken"],
    run: async (ports) => {
      const body = new TextEncoder().encode('{"runId":"r"}');
      const answer = await ports.transport.call(
        {
          operation: "log-store.head",
          mediaType: "application/x-unknown",
          body,
        },
        ports.operator,
      );
      equal(answer.status, 415, "status");
      equal(answer.body?.length ?? 0, 0, "body bytes");
    },
  },
  {
    name: "every node speaks JSON: a call that says `application/json` is answered 200 in `application/json`",
    rules: ["wire.media.json"],
    run: async (ports) => {
      const body = new TextEncoder().encode('{"runId":"r"}');
      const call = { operation: "log-store.head", body };
      const answer = await ports.transport.call(
        { ...call, mediaType: "application/json" },
        ports.operator,
      );
      equal(answer.status, 200, "status");
      equal(answer.mediaType, "application/json", "media type");
      equal(new TextDecoder().decode(answer.body), "0", "head as JSON");
    },
  },
  {
    name: "an answer comes back in the media type its call said: a call in `application/cbor`, where the node speaks it (it answers 415 where it does not), is answered in `application/cbor`",
    rules: ["wire.media.same"],
    run: async (ports) => {
      // { "runId": "r" } as CBOR.
      const body = Uint8Array.of(0xa1, 0x65, ...RUN_ID, 0x61, 0x72);
      const call = { operation: "log-store.head", body };
      const answer = await ports.transport.call(
        { ...call, mediaType: "application/cbor" },
        ports.operator,
      );
      if (answer.status === 415) return;
      equal(answer.status, 200, "status");
      equal(answer.mediaType, "application/cbor", "media type");
      equal([...(answer.body ?? [])], [0], "head as CBOR");
    },
  },
  {
    name: "reconnect anywhere: a second node on the same backing answers the same credential with no session",
    rules: ["wire.credential.reconnect"],
    run: async (ports, _, another) => {
      const runId = fresh("run");
      {
        await using remote = ports.remote(ports.operator);
        const acquired = await remote.lease.acquire({
          runId,
          executorId: "transport",
          ttlMs: 5_000,
        });
        check(acquired.ok, "acquired");
      }
      const elsewhere = await another();
      await using remote = elsewhere.remote(elsewhere.operator);
      const again = await remote.lease.acquire({
        runId,
        executorId: "another",
        ttlMs: 5_000,
      });
      check(!again.ok, "the second node sees the first node's lease");
    },
  },
];

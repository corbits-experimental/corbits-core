// `authenticate`, the application in front of the hub identifying a caller
// no static token matches (rules `hub.auth.*`): when it is asked, what it is handed,
// and an answer that breaks a credential's rules. What the hub holds a good
// answer to is data (conformance hub/http-authenticate.jsonl).

import { expect, test } from "bun:test";
import {
  createHub,
  createServerTransportWebSocket,
} from "@corbits-experimental/core-hub";
import {
  createClientTransportWebSocket,
  createRemotePorts,
  type Presented,
} from "@corbits-experimental/core-protocol";
import {
  call,
  EXECUTOR,
  live,
  memoryHub,
  memoryPorts,
  request,
} from "./index.ts";

const GUEST = "guest-token-0123456789";

// An `authenticate` that knows GUEST as an operator, and what it was handed.
function guests(): { asked: Presented[]; authenticate: typeof answer } {
  const asked: Presented[] = [];
  const answer = (presented: Presented) => {
    asked.push(presented);
    return presented.token === GUEST ? { id: "guest" } : undefined;
  };
  return { asked, authenticate: answer };
}

const head = { runId: "r" };

test("a static token in `tokens` is tried first and `authenticate` is not asked; a call no static token matches goes to `authenticate(presented)` [hub.auth.tokens.first]", async () => {
  const { asked, authenticate } = guests();
  const { hub } = memoryHub({ authenticate });
  const statuses = [
    (await call(hub, "GET", "/runs")).status,
    (await call(hub, "POST", "/ports/log-store/head", head, EXECUTOR)).status,
  ];
  expect([statuses, asked]).toEqual([[200, 200], []]);
  expect((await call(hub, "GET", "/runs", undefined, GUEST)).status).toBe(200);
  expect(asked.map(({ token }) => token)).toEqual([GUEST]);
});

test("`authenticate` is given what the caller presented: on the operator API `{ token }` and the HTTP `request`, and on a call of the binding, over HTTP or over WebSocket, `{ token }` alone, `{}` when none was sent [hub.auth.authenticate.presented]", async () => {
  const { asked, authenticate } = guests();
  const websocket = createServerTransportWebSocket();
  const { hub } = memoryHub({ authenticate, transports: [websocket] });
  await using _ = hub;
  const listed = request("GET", "/runs", undefined, GUEST);
  listed.headers.set("x-user", "ann");
  await hub.fetch(listed);
  expect(asked[0]?.token).toBe(GUEST);
  expect(asked[0]?.request?.headers.get("x-user")).toBe("ann");
  await call(hub, "POST", "/ports/log-store/head", head, GUEST);
  await call(hub, "POST", "/ports/log-store/head", head, "");
  const { endpoint } = websocket;
  await using transport = createClientTransportWebSocket({ endpoint });
  const remote = createRemotePorts({ endpoint, token: GUEST, transport });
  expect(await remote.logStore.head(head, live())).toBe(0);
  expect(asked.slice(1)).toEqual([{ token: GUEST }, {}, { token: GUEST }]);
});

test("an executor `authenticate` answers that breaks the rules of a configured credential, one with no `serves` or one listing a pool that is no name, is answered 500 `internal error` and the rule it breaks told to `onError` [hub.auth.authenticate.broken][hub.auth.pools.name.authenticate]", async () => {
  const told: unknown[] = [];
  const broken: Record<string, object> = {
    unserving: { role: "executor", id: "worker" },
    pooled: { role: "executor", id: "worker", serves: ["*"], pools: ["GPU"] },
  };
  const hub = createHub({
    ports: memoryPorts(),
    authenticate: ({ token }) => broken[token ?? ""] as never,
    onError: (error) => told.push((error as Error).message),
  });
  const answers = [
    await call(hub, "POST", "/work/claim", { format: 1, max: 1 }, "unserving"),
    await call(hub, "POST", "/ports/log-store/head", head, "pooled"),
  ];
  const internal = { status: 500, body: { error: "internal error" } };
  expect(answers).toEqual([internal, internal]);
  expect(told).toEqual([
    'authenticate\'s executor (worker) needs serves: list the directors whose runs it runs, or ["*"] for every one',
    expect.stringContaining(
      'authenticate\'s executor.pools: "GPU" is not a name',
    ),
  ]);
});

test("an `authenticate` that throws is a 500 over HTTP and over WebSocket, without the cause, which `onError` is told", async () => {
  const cause = new Error("the directory is down");
  const told: unknown[] = [];
  const websocket = createServerTransportWebSocket();
  const hub = createHub({
    ports: memoryPorts(),
    authenticate: () => Promise.reject(cause),
    transports: [websocket],
    onError: (error) => {
      told.push(error);
    },
  });
  await using _ = hub;
  const answered = await call(
    hub,
    "POST",
    "/ports/log-store/head",
    head,
    GUEST,
  );
  expect(answered).toEqual({ status: 500, body: { error: "internal error" } });
  const { endpoint } = websocket;
  await using remote = createRemotePorts({ endpoint, token: GUEST });
  const late = Bun.sleep(1_000).then(() => "no answer");
  await expect(
    Promise.race([remote.logStore.head(head), late]),
  ).rejects.toMatchObject({
    status: 500,
    problem: { error: "internal error" },
  });
  expect(told).toEqual([cause, cause]);
});

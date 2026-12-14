// Who may call what: the executor token's limits, the application in front identifying the
// caller with `authenticate`, and the scope that keeps two tenants of one
// hub apart (rules `hub.auth.*`).

import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub, type Hub } from "@corbits-experimental/core-hub";
import {
  answerOf,
  BASE,
  EXEC,
  EXECUTOR,
  memoryPorts,
  request,
} from "./index.ts";

const TRIGGER = { type: "manual", payload: null };

test("a hub takes tokens, authenticate, or both, and needs one [hub.shape.options.credentials]", () => {
  expect(() => createHub({ ports: memoryPorts() })).toThrow(
    "a hub needs tokens, authenticate, or both",
  );
});

// A hub behind an application that identifies the caller from its own
// session, here a header on the operator API and the token on the binding,
// which presents nothing else, and scopes each to its tenant.
function tenants(): Hub {
  return createHub({
    ports: memoryPorts(),
    tokens: { executor: [{ id: EXEC, token: EXECUTOR, serves: ["*"] }] },
    authenticate: (presented) => {
      const user =
        presented.request?.headers.get("x-user") ?? presented.token ?? "";
      const [id, tenant] = user.split("@");
      return id && tenant ? { id, scope: { tenant } } : undefined;
    },
  });
}

function as(user: string, method: string, path: string, body?: unknown) {
  const req = request(method, path, body, "");
  req.headers.set("x-user", user);
  return req;
}

async function callAs<T>(
  hub: Hub,
  user: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  return answerOf<T>(await hub.fetch(as(user, method, path, body)));
}

test("authenticate answering { refused } is a 401 whose detail is that reason, which the client's HubError carries as its message, and answering undefined is a bare 401 that says nothing [hub.auth.authenticate.reason-message][hub.auth.authenticate.refused.bare][hub.auth.authenticate.refused.reason]", async () => {
  const hub = createHub({
    ports: memoryPorts(),
    authenticate: ({ token }) =>
      token === "old" ? { refused: "the request expired" } : undefined,
  });
  const answer = async (token: string) => {
    const response = await hub.fetch(request("GET", "/runs", undefined, token));
    return { status: response.status, body: await response.json() };
  };
  expect(await answer("old")).toEqual({
    status: 401,
    body: { error: "unauthorized", detail: "the request expired" },
  });
  expect(await answer("unknown")).toEqual({
    status: 401,
    body: { error: "unauthorized" },
  });
  const client = createHubClient(hub.connect("old"));
  const refused = await client.runs().catch((error: unknown) => error);
  expect(refused).toMatchObject({
    status: 401,
    error: "unauthorized",
    message: "the request expired",
  });
});

test("the feed sends a scoped caller only its own runs [hub.auth.scope.lists][client.feed][op.operator.feed.http]", async () => {
  const hub = tenants();
  await Promise.all(
    ["ann@acme", "gus@globex", "ann@acme"].map((user) =>
      callAs(hub, user, "POST", "/runs", {
        directorRef: "p",
        trigger: TRIGGER,
      }),
    ),
  );
  const client = createHubClient({
    endpoint: BASE,
    token: "",
    fetch: (url, init) => {
      const req = new Request(url, init);
      req.headers.set("x-user", "gus@globex");
      return hub.fetch(req);
    },
  });
  const signal = new AbortController();
  for await (const page of client.feed({ signal: signal.signal })) {
    expect(page.runs.map((row) => row.labels?.["tenant"])).toEqual(["globex"]);
    signal.abort();
  }
});

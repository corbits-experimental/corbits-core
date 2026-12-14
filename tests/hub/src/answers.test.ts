// What the operator routes answer over HTTP (rules `hub.answer.*`) is data
// (conformance hub/http-operator.jsonl); a client over a real socket stays.

import { expect, test } from "bun:test";
import { createHubClient, HubError } from "@corbits-experimental/core-client";
import { memoryHub, OPERATOR, served } from "./index.ts";

test("a client given no `fetch` calls the global one, and a refusal rejects with a `HubError` carrying the `status`, the `error` and the `detail`, its message the `detail` [client.create.fetch][client.refusal.hub-error]", async () => {
  const { hub } = memoryHub();
  const server = served(hub);
  try {
    const client = createHubClient({ endpoint: server.url, token: OPERATOR });
    expect(await client.runs()).toEqual({ runs: [] });
    const refused = await client.state("nobody").catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HubError);
    expect(refused).toMatchObject({
      status: 404,
      error: "no such run",
      detail: "no such run nobody",
      message: "no such run nobody",
    });
  } finally {
    await server.stop();
  }
});

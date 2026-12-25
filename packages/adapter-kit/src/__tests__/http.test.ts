import { expect, test } from "bun:test";
import { httpCaller, type Fetch } from "../index.ts";

const TOKEN = "s3cret-token";

// A caller of a server that answers `response`, and what it was sent.
function caller(response: () => Response) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetch: Fetch = (url, init = {}) => {
    sent.push({ url, init });
    return Promise.resolve(response());
  };
  const endpoint = "https://hub.test/api/";
  return { call: httpCaller({ endpoint, token: TOKEN, fetch }), sent };
}

test("httpCaller POSTs the body as JSON with the bearer token to the path under the endpoint, and resolves to the parsed answer", async () => {
  const { call, sent } = caller(() => Response.json({ runId: "run" }));
  expect(await call("/runs", { a: 1 })).toEqual({ runId: "run" });
  expect(sent.map(({ url }) => url)).toEqual(["https://hub.test/api/runs"]);
  const init: RequestInit = sent[0]?.init ?? {};
  expect(init.method).toBe("POST");
  expect(init.body).toBe(JSON.stringify({ a: 1 }));
  const headers = new Headers(init.headers);
  expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  expect(headers.get("content-type")).toBe("application/json");
});

test("httpCaller resolves to undefined for an answer with no body", async () => {
  const empty = caller(() => new Response(null, { status: 204 }));
  expect(await empty.call("runs/r/cancel", {})).toBeUndefined();
  const accepted = caller(() => new Response("", { status: 202 }));
  expect(await accepted.call("runs/r/input", {})).toBeUndefined();
});

test("httpCaller throws the route and status of a refusal, never the token", async () => {
  const { call } = caller(() => new Response(TOKEN, { status: 403 }));
  await expect(call("/runs", {})).rejects.toThrow(/^runs answered 403$/u);
});

test("httpCaller rejects with an AbortError when the server says the call went away, when aborted in flight, and when aborted before, which sends nothing", async () => {
  const aborted = { name: "AbortError" };
  const closed = caller(() => new Response(null, { status: 499 }));
  await expect(closed.call("runs", {})).rejects.toMatchObject(aborted);

  const controller = new AbortController();
  const { call, sent } = caller(() => Response.json({}));
  const flying = call("runs", {}, controller.signal);
  controller.abort();
  await expect(flying).rejects.toMatchObject(aborted);
  expect(sent[0]?.init.signal?.aborted).toBe(true);
  await expect(call("runs", {}, controller.signal)).rejects.toMatchObject(
    aborted,
  );
  expect(sent).toHaveLength(1);
});

test("httpCaller refuses an endpoint that would send the token in the clear, before any request", () => {
  const endpoint = "http://hub.test";
  expect(() => httpCaller({ endpoint, token: TOKEN })).toThrow();
});

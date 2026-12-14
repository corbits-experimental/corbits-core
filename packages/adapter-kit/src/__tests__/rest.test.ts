import { expect, test } from "bun:test";
import { fetchJson, type Fetch, type JsonCall } from "../index.ts";

// How `fetchJson` classifies each answer is data (the conformance corpus's
// adapters/kit-rest.jsonl); an abort in flight needs a request in flight.
const SECRET = "s3cret-token";

const call = (fetch: Fetch): JsonCall => ({
  service: "acme",
  fetch,
  url: `https://acme.invalid/v1?token=${SECRET}`,
  init: { headers: { authorization: SECRET } },
});

test("a request aborted in flight is aborted", async () => {
  const controller = new AbortController();
  const fetch: Fetch = (_url, init = {}) => {
    controller.abort();
    return Promise.reject(init.signal?.reason);
  };
  const result = await fetchJson(call(fetch), controller.signal);
  expect(result.ok || result.error.code).toBe("aborted");
});

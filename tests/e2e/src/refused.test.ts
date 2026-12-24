// A worker the hub refuses stops, and `stopped` says what to fix; what it
// carries on from it tells `onError`, by default a line on stderr. An
// endpoint its token may not travel to is refused before anything is sent.

import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  EXECUTOR,
  memoryHub,
  OPERATOR,
} from "@corbits-experimental/core-tests-hub";
import { agent } from "@corbits-experimental/core";
import { worker as workerOf } from "@corbits-experimental/core-service";
import { scripted } from "@corbits-experimental/core/testing";
import { createRemotePorts } from "@corbits-experimental/core-protocol";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import { reach } from "./hub-support.ts";
import { eventually } from "./support.ts";

const chat = agent({ name: "chat", instructions: "Chat." });

const stderr = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => stderr.mockClear());
afterAll(() => stderr.mockRestore());

test("a token the hub refuses stops the worker: stopped rejects saying so, and disposing it does not throw [hub.workers.refused]", async () => {
  const { hub } = memoryHub();
  const worker = workerOf({
    ...reach(hub, "not-a-token"),
    uses: [chat],
  });
  await expect(worker.stopped).rejects.toThrow(
    "the hub at http://localhost refused this worker's token (401): unauthorized",
  );
  await worker[Symbol.asyncDispose]();
});

test("a 4xx from a server that is not a hub stops the worker and says to check endpoint [hub.workers.refused]", async () => {
  const worker = workerOf({
    hub: "https://elsewhere.test",
    token: "t",
    uses: [chat],
    fetch: () =>
      Promise.resolve(new Response("<html>Not Found</html>", { status: 404 })),
  });
  await expect(worker.stopped).rejects.toThrow(
    "the hub at https://elsewhere.test refused this worker (404): not a hub's answer, so check endpoint",
  );
  await worker[Symbol.asyncDispose]();
});

test("a claim answered 503, 429 or 408 is reported and tried again, and the worker runs what the hub then offers [hub.workers.retried]", async () => {
  const { hub } = memoryHub();
  const busy = [503, 429, 408];
  const errors: unknown[] = [];
  await using worker = workerOf({
    ...reach(hub),
    fetch: (url, init) => {
      const status = url.endsWith("/work/claim") ? busy.shift() : undefined;
      return status === undefined
        ? hub.fetch(url, init)
        : Promise.resolve(new Response(null, { status }));
    },
    uses: [chat],
    backoffMs: 5,
    inference: scripted(["Hi."]),
    onError: (error) => errors.push(error),
  });
  const client = createHubClient(hub.connect(OPERATOR));
  expect((await client.run(chat, { input: "hi" })).status).toBe("completed");
  expect(errors.map(String)).toEqual([
    "RemoteError: work.claim answered 503",
    "RemoteError: work.claim answered 429",
    "RemoteError: work.claim answered 408",
  ]);
});

interface Scripted {
  readonly operation: "work.identity" | "work.claim";
  readonly status: number;
}

// What a worker does when `operation` first answers `status`: stops, its
// `stopped` rejecting, or calls it again.
async function answerTo({ operation, status }: Scripted): Promise<string> {
  const { hub } = memoryHub();
  const route = `/${operation.replace(".", "/")}`;
  let calls = 0;
  const worker = workerOf({
    ...reach(hub),
    fetch: (url, init) => {
      if (!url.endsWith(route)) return hub.fetch(url, init);
      calls += 1;
      if (calls > 1) return hub.fetch(url, init);
      const body = JSON.stringify({ error: "scripted", detail: "scripted" });
      return Promise.resolve(new Response(body, { status }));
    },
    uses: [chat],
    backoffMs: 5,
    onError: () => {},
  });
  const stopped = worker.stopped.then(
    () => "continue",
    () => "stop",
  );
  const again = eventually(() => Promise.resolve(calls > 1)).then(
    () => "continue",
  );
  const answer = await Promise.race([stopped, again]);
  await worker[Symbol.asyncDispose]();
  return answer;
}

for (const row of readVectors<Scripted, string>("work/claim-answers.jsonl")) {
  test(`work/claim-answers.jsonl: ${row.name}`, async () => {
    expect(
      match(row.answer, await answerTo(row.given), { matching: "exact" }),
    ).toBeUndefined();
  });
}

test("a worker given no onError writes what it carries on from to stderr [hub.workers.on-error]", async () => {
  let tries = 0;
  await using worker = workerOf({
    hub: "http://localhost",
    token: "t",
    uses: [chat],
    backoffMs: 5,
    fetch: () => {
      tries += 1;
      return Promise.reject(
        new Error(`refused ${String(Math.ceil(tries / 2))}`),
      );
    },
  });
  // Told of each trouble once, though it is met at one try after the other.
  await eventually(() => Promise.resolve(tries >= 5));
  expect(stderr.mock.calls.slice(0, 2)).toEqual([
    ["worker: the hub at http://localhost cannot be reached: refused 1"],
    ["worker: the hub at http://localhost cannot be reached: refused 2"],
  ]);
});

test("a worker, a hub client and remote ports refuse to be made for a token over plain http to a host that is not loopback, unless told insecure [op.operator.client-security][op.operator.client-security.http][wire.endpoint.judged.http]", async () => {
  const endpoint = "http://hub.lan";
  const hub = { endpoint, token: EXECUTOR };
  const sent: string[] = [];
  const fetch = (url: string): Promise<Response> => {
    sent.push(url);
    return Promise.resolve(new Response(null, { status: 503 }));
  };
  const makers = [
    (insecure: boolean) =>
      workerOf({
        hub: endpoint,
        token: EXECUTOR,
        insecure,
        fetch,
        uses: [chat],
      }),
    (insecure: boolean) => createHubClient({ ...hub, insecure, fetch }),
    (insecure: boolean) => createRemotePorts({ ...hub, insecure, fetch }),
  ];
  for (const make of makers) {
    expect(() => make(false)).toThrow(
      "http://hub.lan is not loopback: use https, or pass insecure: true",
    );
  }
  expect(sent).toEqual([]);
  const [worker] = makers.map((make) => make(true));
  await (worker as ReturnType<typeof workerOf>)[Symbol.asyncDispose]();
});

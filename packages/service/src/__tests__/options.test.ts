// What the hub, a worker and a client take beside what they cannot do without.
import { expect, test } from "bun:test";
import {
  defineModule,
  memory,
  type,
  workflow,
} from "@corbits-experimental/core";
import type { Messaging } from "@corbits-experimental/core-protocol";
import { connect, hub, worker } from "../index.ts";
import { code, hubFor } from "./pieces.ts";

const greet = workflow({
  name: "greet",
  version: "1",
  *run(flow) {
    yield* flow.now();
    return "hi";
  },
});
const far = "http://hub.internal:8080";
const heard = (): number[] =>
  ["SIGTERM", "SIGINT"].map((signal) => process.listenerCount(signal));

test("connect reaches a hub that is not here as its caller says: over plain http only where that is asked for", async () => {
  await using at = hubFor(greet);
  expect(() => connect({ hub: far, token: "op" })).toThrow("insecure: true");
  const asked: string[] = [];
  const app = connect({
    hub: far,
    token: "op",
    insecure: true,
    fetch: (url, init) => {
      asked.push(url);
      return at.here.fetch(new Request(url, init));
    },
  });
  await using _ = worker({ hub: at.here.url, token: "ex", uses: [greet] });
  expect(await (await app.start(greet)).output()).toBe("hi");
  expect(asked[0]).toStartWith(far);
  const down = connect({
    hub: far,
    token: "op",
    insecure: true,
    fetch: () => Promise.reject(new Error("no route")),
  });
  expect(await code(down.live())).toBe("unreachable");
  // What it trusts is checked as it is made.
  expect(() =>
    connect({ hub: "https://hub.internal", token: "op", pin: "x" }),
  ).toThrow("pin");
});

test("a hub refuses erasable beside a spill of its own, as a runtime does", () => {
  const given = { stores: memory(), workers: {}, spill: { over: 5 } };
  expect(() => hub({ ...given, erasable: true })).toThrow(
    "hub: give erasable, or a spill of your own",
  );
});

test("a hub and a worker listen for the signals that end the process until they are disposed, and not where signals is false", async () => {
  const before = heard();
  const uses = [greet];
  const workers = { w: { token: "ex", serves: uses } };
  {
    await using here = hub({ stores: memory(), workers });
    await using _ = worker({ hub: here.url, token: "ex", uses });
    expect(heard()).toEqual(before.map((n) => n + 2));
  }
  expect(heard()).toEqual(before);
  const signals = false;
  await using here = hub({ stores: memory(), workers, signals });
  await using _ = worker({ hub: here.url, token: "ex", uses, signals });
  expect(heard()).toEqual(before);
});

test("a worker's adapters are checked as they are written [port.module.checked-ports]", () => {
  const messaging = {} as Messaging;
  const to = { hub: far, token: "ex", uses: [] };
  const wrong = (): unknown =>
    // @ts-expect-error a port misspelt
    worker({ ...to, adapters: { mesaging: messaging } });
  expect(wrong).toThrow("insecure: true");
});

test("a worker refuses a module nobody serves with the code a runtime has for it", async () => {
  const till = defineModule({
    name: "till",
    ops: { open: { input: type({}), output: type({}) } },
  });
  const pays = workflow({
    name: "pays",
    version: "1",
    uses: [till],
    *run(flow) {
      yield* flow.call(till.ops.open, {});
    },
  });
  const made = (async () => {
    await Promise.resolve();
    return worker({ hub: far, token: "ex", insecure: true, uses: [pays] });
  })();
  expect(await code(made)).toBe("unserved-module");
});

test("an idle worker that is disposed stops without waiting out a backoff", async () => {
  await using at = hubFor(greet);
  const idle = worker({
    hub: at.here.url,
    token: "ex",
    uses: [greet],
    backoffMs: 5_000,
  });
  // By now the hub holds its claim.
  await Bun.sleep(200);
  const from = performance.now();
  await idle[Symbol.asyncDispose]();
  expect(performance.now() - from).toBeLessThan(1_000);
});

test("a claim answered with no list of runs is made again after a backoff, not at once", async () => {
  let claims = 0;
  const first = Promise.withResolvers<void>();
  const answers = (request: Request): Response => {
    if (request.url.endsWith("/identity")) {
      return Response.json({ executorId: "w" });
    }
    claims += 1;
    first.resolve();
    return Response.json({});
  };
  await using node = Bun.serve({ port: 0, fetch: answers });
  await using _ = worker({
    hub: `http://127.0.0.1:${String(node.port)}`,
    token: "ex",
    uses: [greet],
    backoffMs: 60_000,
  });
  await first.promise;
  await Bun.sleep(300);
  expect(claims).toBe(1);
});

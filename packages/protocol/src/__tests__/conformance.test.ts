// The driven, crypto and integrity suites against minimal stubs, so a suite that asks
// for more than the protocol requires fails here before it fails an adapter.
// The log store, lease and inbox suites run against the memory adapters in
// their own packages.

import { expect, test } from "bun:test";
import { conformance } from "../conformance/bun.ts";
import {
  accessCases,
  blobsSharedCases,
  cryptoCases,
  inferenceCases,
  integrityCases,
  isolationCases,
  runCases,
  secretsCases,
  toolsCases,
  messagingCases,
} from "../conformance/index.ts";
import {
  HANDLE,
  AGENT,
  stubAccess,
  stubInference,
  stubIsolation,
  READER,
  stubSecrets,
  stubTools,
  stubMessaging,
  userTurn,
} from "./stubs.ts";
import { createBlobsMemory } from "../index.ts";
import { stubIntegrity } from "../conformance/cases/integrity-stub.ts";
import { webCrypto } from "./webcrypto.ts";

function fresh<P>(make: () => P): () => Promise<{ port: P }> {
  return () => Promise.resolve({ port: make() });
}

conformance("webcrypto crypto", fresh(webCrypto), cryptoCases);
conformance("stub integrity", fresh(stubIntegrity), integrityCases);
conformance("stub inference", fresh(stubInference), inferenceCases, {
  reply: { input: userTurn("ping"), text: "pong" },
  toolCall: {
    input: userTurn("call echo"),
    name: "echo",
    arguments: { text: "hi" },
  },
});
conformance("stub tools", fresh(stubTools), toolsCases, {
  known: {
    call: { id: "call-1", name: "echo", arguments: { text: "hi" } },
    grants: [],
  },
});
conformance("stub messaging", fresh(stubMessaging), messagingCases, {
  message: { to: "conformance@example.invalid", content: "hi" },
});
conformance("stub access", fresh(stubAccess), accessCases, {
  allowed: { agent: AGENT, action: "read", resource: "doc" },
  denied: { agent: "agent:other", action: "read", resource: "doc" },
});
conformance("stub secrets", fresh(stubSecrets), secretsCases, {
  agent: AGENT,
  handle: HANDLE,
});
conformance("stub isolation", fresh(stubIsolation), isolationCases, {
  spec: {},
  reader: READER,
});

test("runCases runs each case, one at a time, on a fresh port from its factory, and disposes that port after, pass or fail; it reports each case as { name, ok }, a failing one with the error it threw, and never rejects for a failing case [port.suites.run-cases][port.suites.run-cases.report]", async () => {
  const log: string[] = [];
  let made = 0;
  const factory = () => {
    made += 1;
    const port = made;
    log.push(`made ${String(port)}`);
    const dispose = () =>
      Promise.resolve(void log.push(`disposed ${String(port)}`));
    return Promise.resolve({ port, dispose });
  };
  const failure = new Error("odd");
  const ran = async (port: number): Promise<void> => {
    log.push(`ran on ${String(port)}`);
    await Promise.resolve();
  };
  const cases = [
    { name: "even", run: ran },
    {
      name: "odd",
      run: async (port: number) => {
        await ran(port);
        throw failure;
      },
    },
  ];
  expect(await runCases(cases, factory)).toEqual([
    { name: "even", ok: true },
    { name: "odd", ok: false, error: failure },
  ]);
  const order = [
    "made 1",
    "ran on 1",
    "disposed 1",
    "made 2",
    "ran on 2",
    "disposed 2",
  ];
  expect(log).toEqual(order);
});

// A harness with no `another()`.
const noSecondHandle = () => Promise.resolve({ port: createBlobsMemory() });

test("each shared case asks the harness's `another()` for its second handle, and fails when the harness gives none [port.suites.shared.another]", async () => {
  const reports = await runCases(blobsSharedCases, noSecondHandle);
  const needs = "a shared case needs the harness to give `another`";
  expect(reports.length).toBe(blobsSharedCases.length);
  expect(
    reports.map(({ ok, error }) => [ok, (error as Error).message]),
  ).toEqual(blobsSharedCases.map(() => [false, needs]));
  let asked = 0;
  const shared = () => {
    const port = createBlobsMemory();
    const another = () => Promise.resolve(((asked += 1), port));
    return Promise.resolve({ port, another });
  };
  const passed = await runCases(blobsSharedCases, shared);
  expect(passed.map(({ ok }) => ok)).toEqual(blobsSharedCases.map(() => true));
  expect(asked).toBe(blobsSharedCases.length);
});

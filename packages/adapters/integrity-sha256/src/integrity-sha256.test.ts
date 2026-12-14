import { expect, test } from "bun:test";
import type { NewEvent } from "@corbits-experimental/core-protocol";
import { integrityCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createIntegritySha256, eventBytes } from "./index.ts";

// Unsigned here: signing needs a crypto adapter, so the signing scheme's
// run of the suite is in tests/e2e.
conformance(
  "integrity-sha256 passes integrityCases [adapter.integrity.sha256.passes]",
  () => Promise.resolve({ port: createIntegritySha256() }),
  integrityCases,
);

// An event's bytes, links, seals and verdicts are data (the conformance
// corpus's integrity/sha256.jsonl, run by tests/adapters); here what only a
// JavaScript value can hold: a toJSON, an absent property.
const event = {
  v: 1,
  runId: "run-1",
  id: "ev-1",
  at: "2026-12-09T10:00:00.000Z",
  actor: { lease: 1, executorId: "host" },
  kind: "run.started",
  data: { trigger: { type: "manual", payload: { é: 1.5 } }, directorRef: "d" },
  prev: `sha256-${"0".repeat(64)}`,
} as NewEvent;

test("signing without a crypto port is refused when the scheme is made", () => {
  const signingKey = { publicKey: "p", privateKey: "q" };
  expect(() => createIntegritySha256({ signingKey })).toThrow(
    "signing needs a crypto port",
  );
});

test("an event holding a value with toJSON verifies once stored as JSON [port.integrity.sha256.bytes.as-stored]", async () => {
  const scheme = createIntegritySha256();
  const at = new Date("2026-12-09T10:00:00.000Z");
  const payload = { at, url: new URL("https://example.com/a") };
  const live = {
    ...event,
    data: { ...event.data, trigger: { type: "manual", payload } },
  };
  const next = { ...event, id: "ev-2" };
  // The second event's `prev` is what checks the first one's bytes.
  const sealed = await scheme.seal(undefined, [live as NewEvent, next]);
  const stored = JSON.parse(JSON.stringify(sealed)) as NewEvent[];
  expect(await scheme.verify(undefined, stored)).toMatchObject({ ok: true });
});

const bytesOf = (payload: unknown): string => {
  const trigger = { type: "manual", payload };
  const live = { ...event, data: { ...event.data, trigger } } as NewEvent;
  const text = new TextDecoder().decode(eventBytes(live));
  return /"payload":(.*),"type"/u.exec(text)?.[1] ?? "";
};

test("an event's canonical JSON leaves out a property whose value is absent [port.integrity.sha256.bytes.canonical]", () => {
  expect(bytesOf({ b: 1, gone: undefined })).toBe('{"b":1}');
});

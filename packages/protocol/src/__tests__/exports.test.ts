import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { formatted } from "../../scripts/conformance.ts";
import { exportsDocument } from "../../scripts/exports.ts";
import { FORMAT, PORT_OPS, parseEvent } from "../index.ts";

// EXPORTS.md is every export with its line from the source; `bun run
// schema` writes it, and this fails until it is rewritten.

const FILE = new URL("../../../../.ai/docs/EXPORTS.md", import.meta.url)
  .pathname;

test("EXPORTS.md lists every export of the package, as `bun run schema` writes it [proto.exports.listed]", async () => {
  expect(readFileSync(FILE, "utf8")).toBe(
    await formatted(FILE, exportsDocument()),
  );
});

test("a director's intents reach six driven ports, inference, tools, messaging, access, secrets and isolation: PORT_OPS names no other, and there is no timer port [port.capabilities][timer.in-log]", () => {
  expect(Object.keys(PORT_OPS).toSorted()).toEqual([
    "access",
    "inference",
    "isolation",
    "messaging",
    "secrets",
    "tools",
  ]);
});

// An intent of `kind`, well formed but for its kind.
const intent = (kind: string): unknown => ({
  v: FORMAT,
  runId: "r",
  seq: 2,
  id: "e2",
  at: "2026-12-10T10:00:00.000Z",
  actor: { executorId: "x", lease: 1 },
  kind,
  data: { intentId: "i1", input: {} },
});

test("the ports not driven by intents (log store, lease, inbox, crypto, blobs) have no intent kinds: PORT_OPS names none of them, and an intent that names one is not an event [intent.driven-only]", () => {
  expect(parseEvent(intent("intent.tools.list")).ok).toBe(true);
  const undriven = {
    "log-store": ["logStore", "append"],
    lease: ["lease", "acquire"],
    inbox: ["inbox", "push"],
    crypto: ["crypto", "verify"],
    blobs: ["blobs", "put"],
  };
  for (const [port, [key = "", op = ""]] of Object.entries(undriven)) {
    expect(Object.keys(PORT_OPS)).not.toContain(port);
    expect(Object.keys(PORT_OPS)).not.toContain(key);
    expect(parseEvent(intent(`intent.${port}.${op}`)).ok).toBe(false);
    expect(parseEvent(intent(`intent.${key}.${op}`)).ok).toBe(false);
  }
});

import { expect, test } from "bun:test";
import {
  runConversations,
  stdioTestee,
} from "@corbits-experimental/core-protocol/conformance";
import { referenceConversations } from "./conversation-testee.ts";

// The stdio testee `bun run conformance:rows` and the Go runner spawn: the
// whole conversation corpus (ports, node, hub) passes in process, and over
// stdio gives the same lines. A row is skipped only for a capability the
// reference does not offer, never for a target it does not serve.

const TESTEE = new URL("./conversation-testee.ts", import.meta.url).pathname;

test("every conversation passes on the reference testee, the same lines over stdio as in process", async () => {
  const inProcess = await runConversations(referenceConversations());
  expect(inProcess.filter((line) => line.result === "fail")).toEqual([]);
  const unserved = inProcess.filter((line) =>
    line.reason?.includes("serves no"),
  );
  expect(unserved).toEqual([]);
  for (const target of ["hub/", "conversations/node-", "conversations/"]) {
    const ran = inProcess.filter(
      (line) => line.row.startsWith(target) && line.result === "pass",
    );
    expect(ran.length).toBeGreaterThan(0);
  }
  const testee = stdioTestee(`bun ${TESTEE}`);
  const lines = await runConversations(testee);
  testee.end();
  expect(lines.map((l) => [l.row, l.result, l.reason])).toEqual(
    inProcess.map((l) => [l.row, l.result, l.reason]),
  );
}, 300_000);

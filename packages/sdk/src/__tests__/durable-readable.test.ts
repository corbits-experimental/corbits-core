// The schema of a step's record says twice what can be read: once for a
// person and any validator (`readable`), once in this engine's code. The two
// are held together over the logs nobody can wholly read. What the engine
// writes is held to the stricter side, the schema itself.

import { expect, test } from "bun:test";
import {
  jsonRef,
  refValue,
  type Event,
} from "@corbits-experimental/core-protocol";
import { corpusValidator } from "@corbits-experimental/core-protocol/conformance";
import { recordOf } from "../internal/durable/records.ts";
import { durableCase } from "./durable-cases.ts";

const SCHEMA = "schemas/durable-step.schema.json#/$defs";
const validator = corpusValidator();

function isReadable(stepId: string, record: unknown): boolean {
  const isPlaced = stepId !== "durable-stop" && !stepId.startsWith("undo-");
  const named = isPlaced ? "readableStep" : "readable";
  return validator.check(`${SCHEMA}/${named}`, record).length === 0;
}

test("the engine reads the records the schema calls readable, and no other [durable.read.unreadable]", () => {
  const wrong: unknown[] = [];
  const seen = { read: 0, unread: 0 };
  for (let seed = 1; seed <= 200; seed += 1) {
    for (const event of durableCase(seed, "unread").given.log as Event[]) {
      if (event.kind !== "step.started") continue;
      const { stepId, input } = event.data;
      const isRead = recordOf(event.data) !== null;
      seen[isRead ? "read" : "unread"] += 1;
      const record = refValue(input);
      if (isRead !== isReadable(stepId, record)) wrong.push([stepId, record]);
    }
  }
  expect(wrong).toEqual([]);
  expect(Math.min(seen.read, seen.unread)).toBeGreaterThan(100);
});

// A schema bounds no depth, knows no calendar and compares no two values, so
// it says of these what its description does and no more.
test("the engine reads no record of what only it can tell [durable.read.unreadable#asked]", () => {
  const nest = (n: number): object => (n === 1 ? {} : { a: nest(n - 1) });
  const call = { tool: "t", with: { id: 1 } };
  const told = [
    { n: 1, call: { tool: "t", with: nest(33) } },
    { n: 1, until: { at: "2026-02-30T10:00:00.000Z" } },
    { n: 1, call, undo: { call, outputAs: "id" } },
  ];
  for (const record of told) {
    expect(isReadable("a", record)).toBe(true);
    expect(recordOf({ stepId: "a", input: jsonRef(record) })).toBeNull();
  }
});

test("each record the engine writes is one the schema says an engine writes: the undo of a step a whole record, with its `retry` and `idempotent` and no `n` or `undo` [durable.undo.record][durable.step.record]", () => {
  const wrong: unknown[] = [];
  let undos = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    for (const event of durableCase(seed, "changed").answer.log as Event[]) {
      if (event.kind !== "step.started") continue;
      const { json } = event.data.input as unknown as { json: object };
      if ("undo" in json) undos += 1;
      const said = validator.check("schemas/durable-step.schema.json", json);
      if (said.length > 0) wrong.push([json, said]);
    }
  }
  expect(wrong).toEqual([]);
  expect(undos).toBeGreaterThan(100);
});

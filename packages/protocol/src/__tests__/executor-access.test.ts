import { expect, test } from "bun:test";
import type { ExecutorAccessGiven } from "../conformance/fixtures.ts";
import { readVectors } from "../conformance/vectors.ts";
import { EXECUTOR_OPERATIONS, parseAppendRequest } from "../index.ts";

// The door's rows as calls a node could be sent; the door's
// answers to them are replayed with every pure row (conformance-rows).

const FILE = "hub/executor-access.jsonl";

// An append's body is one a store's parser takes, so each row is a call a
// node could be sent.
test("every append a row makes is one a store's parser takes", () => {
  const wrong = readVectors<ExecutorAccessGiven, unknown>(FILE).flatMap(
    ({ name, given: { call } }) => {
      if (call.operation !== "log-store.append") return [];
      return parseAppendRequest(call.body).ok ? [] : [name];
    },
  );
  expect(wrong).toEqual([]);
});

// The door judges only what the binding carries.
test("every row calls an executor's operation [hub.auth.door.cases]", () => {
  const wrong = readVectors<ExecutorAccessGiven, unknown>(FILE).flatMap(
    ({ name, given: { call } }) =>
      EXECUTOR_OPERATIONS.includes(call.operation) ? [] : [name],
  );
  expect(wrong).toEqual([]);
});

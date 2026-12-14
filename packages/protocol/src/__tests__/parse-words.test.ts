// The words of the reference's parse refusals. Rows (conformance/parse/)
// match a refused value by its code alone; the issue the reference gives
// beside it, naming the key or the bound it broke, is its own and is
// pinned here, as are the values the parsers hand back.

import { expect, test } from "bun:test";
import { goldenLogs } from "../conformance/golden.ts";
import {
  CancelRequest,
  FORMAT,
  NewEvent,
  parse,
  parseAppendRequest,
  parseEvent,
  parseNewInput,
  RunId,
  timerInput,
  ToolResult,
  Turn,
} from "../index.ts";

const issues = (parsed: { ok: boolean; issues?: readonly string[] }) =>
  parsed.ok ? [] : (parsed.issues ?? []);

const envelope = {
  v: FORMAT,
  runId: "r",
  id: "e1",
  at: "2026-12-09T10:00:00.000Z",
  actor: { executorId: "x", lease: 1 },
};
const started = {
  ...envelope,
  seq: 1,
  kind: "run.started",
  data: { directorRef: "d", trigger: { type: "manual", payload: null } },
};
const event = (value: unknown) => issues(parseEvent(value));

test("a format the reader does not know is refused with the message of the unsupported-format Failure as its one issue [format.unknown.parse]", () => {
  expect(event({ ...started, v: 2 })).toEqual([
    "seq 1: format 2, and this reader reads up to 1",
  ]);
});

test("a key the format does not name is refused by its path, and an unknown kind by its name [format.closed.parse]", () => {
  const trigger = { type: "manual", payload: null, customer: "c" };
  expect(event({ ...started, data: { ...started.data, trigger } })).toEqual([
    "data.trigger.customer must be removed",
  ]);
  expect(event({ ...started, seq2: 1 })).toEqual(["seq2 must be removed"]);
  expect(
    event({ ...started, actor: { ...envelope.actor, principal: "p" } }),
  ).toEqual(["actor.principal must be removed"]);
  expect(event({ ...started, kind: "run.begun" })).toEqual([
    "kind run.begun is not one this takes",
  ]);
  const noted = { ...envelope, seq: 3, kind: "notes:noted" };
  expect(event({ ...noted, data: { data: 1, extra: true } })).toEqual([
    "data.extra must be removed",
  ]);
  expect(event({ ...started, causationId: "e0" })).toEqual([
    "causationId must be removed",
  ]);
});

test("an input to push, refused, names the key or the kind [format.closed]", () => {
  const cancel = {
    kind: "input.cancel",
    data: { inputId: "c", reason: "no", origin: "operator", note: "x" },
  };
  expect(issues(parseNewInput(cancel))).toEqual(["data.note must be removed"]);
  expect(issues(parseNewInput({ kind: "input.refused", data: {} }))).toEqual([
    "kind input.refused is not one this takes",
  ]);
  expect(
    issues(parse(CancelRequest, { reason: "stop", signed: true })),
  ).toEqual(["signed must be removed"]);
});

test("a signature's stray key and a principal's length are named [run.sigs.shape][run.principal.id]", () => {
  const ed25519 = { key: `ed25519-${"A".repeat(43)}=`, sig: "B".repeat(88) };
  const signed = { ...started.data, sigs: [{ ...ed25519, alg: "ed25519" }] };
  expect(event({ ...started, data: signed }).join()).toContain(
    "alg must be removed",
  );
  const principal = "p".repeat(257);
  expect(
    event({ ...started, data: { ...started.data, principal } }).join(),
  ).toContain("1 to 256 characters");
});

test("a structured answer whose content is an array of non-blocks says it wants an object [format.closed]", () => {
  const answer = { content: [1] };
  const data = { inputId: "i", gateId: "g", answer };
  expect(
    issues(parseNewInput({ kind: "input.answer", data })).join("; "),
  ).toContain("an object, not an array");
});

test("a refused shape gives one issue for one fault [kind.parse.functions]", () => {
  const at = "1970-01-01T00:00:00.000Z";
  expect(issues(parse(Turn, { role: "robot", content: [], at }))).toHaveLength(
    1,
  );
});

test("each parser hands back the value it took, as given [kind.parse.functions][port.log.parse-append]", () => {
  const first = goldenLogs["agent-tool-call"]?.[0];
  if (first === undefined) throw new Error("no agent-tool-call log");
  expect(parseEvent(first)).toEqual({ ok: true, value: first });
  const { seq: _seq, ...unstored } = first;
  expect(parse(NewEvent, unstored)).toEqual({ ok: true, value: unstored });
  const timer = timerInput("t");
  expect(parseNewInput(timer)).toEqual({ ok: true, value: timer });
  const said = { role: "user" as const, content: [], at: first.at };
  expect(parse(Turn, said)).toEqual({ ok: true, value: said });
  const req = {
    runId: first.runId,
    expectedSeq: 0,
    lease: 1,
    events: [unstored],
  };
  expect(parseAppendRequest(req)).toEqual({ ok: true, value: req });
  const result = { callId: "c", content: [] };
  expect(parse(ToolResult, result)).toEqual({ ok: true, value: result });
  expect(parse(RunId, "run-1")).toEqual({ ok: true, value: "run-1" });
});

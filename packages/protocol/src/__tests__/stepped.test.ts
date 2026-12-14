import { expect, test } from "bun:test";
import { createBlobsMemory } from "../internal/blobs/stored.ts";
import { asIs } from "../conformance/stepped/cases.ts";
import { inProcessTestee } from "../conformance/stepped/in-process.ts";
import type { Json, SteppedRow, Step } from "../conformance/stepped/row.ts";
import { runRow } from "../conformance/stepped/run.ts";

// The stepped runner refuses what a row does not claim: a wrong answer, a
// wrong refusal code, an extra item, an operation the port lacks. A runner
// that passed these would pass any conversation.

const PUT: Step = {
  call: "put",
  with: { runId: { $: "run" }, size: 3 },
  bytes: { utf8: "abc" },
  saveAs: "put",
};

const row = (steps: readonly Step[], extra: Partial<SteppedRow> = {}) => ({
  id: "probe",
  name: "probe",
  rules: ["port.blobs.get.stored"],
  port: "blobs",
  given: { fresh: ["run"] },
  steps: [PUT, ...steps],
  ...extra,
});

async function play(steps: readonly Step[], extra: Partial<SteppedRow> = {}) {
  const store = createBlobsMemory();
  const testee = inProcessTestee(
    asIs(store, undefined, () => Promise.resolve(store)),
  );
  const { offers } = await testee.hello();
  return runRow(row(steps, extra), testee, offers);
}

const get = (answer: Json): Step => ({
  call: "get",
  with: { runId: { $: "run" }, blob: { $: "put/blob" } },
  answer,
});

test("a row whose steps hold passes", async () => {
  const report = await play([
    get({ $exact: { size: 3, bytes: { utf8: "abc" } } }),
    {
      call: "stat",
      with: { runId: { $: "run" }, ids: [{ $: "put/blob" }] },
      answer: [3],
    },
  ]);
  expect(report.result).toBe("pass");
});

test("a wrong answer, an extra item and an extra key under $exact each fail", async () => {
  const wrong = await play([get({ size: 4 })]);
  expect(wrong.result).toBe("fail");
  expect(wrong.step).toBe(1);
  const extra = await play([
    {
      call: "stat",
      with: { runId: { $: "run" }, ids: [{ $: "put/blob" }] },
      answer: [3, null],
    },
  ]);
  expect(extra.result).toBe("fail");
  const keys = await play([get({ $exact: { size: 3 } })]);
  expect(keys.result).toBe("fail");
});

test("a refusal matches by its code, and an answer where a refusal is claimed fails", async () => {
  const bad = { runId: { $: "run" }, size: 4 };
  const ok = await play([
    {
      call: "put",
      with: bad,
      bytes: { utf8: "abc" },
      refused: { code: "blob-size" },
    },
  ]);
  expect(ok.result).toBe("pass");
  const code = await play([
    {
      call: "put",
      with: bad,
      bytes: { utf8: "abc" },
      refused: { code: "too-large" },
    },
  ]);
  expect(code.result).toBe("fail");
  const answered = await play([
    {
      call: "get",
      with: { runId: { $: "run" }, blob: { $: "put/blob" } },
      refused: {},
    },
  ]);
  expect(answered.result).toBe("fail");
});

test("a row is skipped for a capability the testee does not offer, and fails on an operation the port lacks", async () => {
  const skipped = await play([], { requires: ["clock"] });
  expect(skipped).toMatchObject({ result: "skipped", missing: ["clock"] });
  const unknown = await play([{ call: "rename", with: {} }]);
  expect(unknown.result).not.toBe("pass");
});

test("$maybe drops a key bound to nothing, and a symbolic value must equal what it bound", async () => {
  const report = await play([
    {
      call: "stat",
      with: {
        runId: { $: "run" },
        ids: [{ $: "put/blob" }],
        absent: { $maybe: "nothing" },
      },
      answer: [3],
    },
  ]);
  expect(report.result).toBe("pass");
  const rebound = await play([
    get({ size: { $: "size" } }),
    {
      call: "put",
      with: { runId: { $: "run" }, size: 2 },
      bytes: { utf8: "ab" },
      answer: { size: { $: "size" } },
    },
  ]);
  expect(rebound.result).toBe("fail");
});

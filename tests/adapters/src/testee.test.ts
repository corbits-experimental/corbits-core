import { expect, test } from "bun:test";
import { answer } from "./testee.ts";

test("the adapters' testee names its subjects, answers one, and calls a subject it lacks unsupported, never answered", async () => {
  const hello = (await answer({ id: 1, op: "hello" })) as {
    ok: { subjects: string[] };
  };
  expect(hello.ok.subjects).toContain("inference.anthropic");
  const given = { header: "17" };
  expect(
    await answer({ id: 2, op: "call", subject: "kit.retry-after", given }),
  ).toEqual({ id: 2, answer: 17_000 });
  expect(
    await answer({ id: 3, op: "call", subject: "blobs.name", given: {} }),
  ).toEqual({ id: 3, unsupported: "no subject blobs.name" });
});

test("a transcript whose request strays from it answers what the harness saw, never the port's answer", async () => {
  const exchange = [
    {
      expectRequest: { body: { model: "another-model" } },
      respond: { status: 500, body: {} },
    },
  ];
  const at = "1970-01-01T00:00:00.000Z";
  const given = {
    secrets: ["key"],
    adapter: { apiKey: "{{key}}" },
    call: {
      op: "complete",
      input: {
        source: { sourceId: "anthropic", model: "m" },
        turns: [{ role: "user", content: [{ type: "text", text: "Hi" }], at }],
        tools: [],
      },
    },
    exchange,
  };
  const got = (await answer({
    id: 4,
    op: "call",
    subject: "inference.anthropic",
    given,
  })) as { answer: { harness?: string[] } };
  expect(got.answer.harness).toEqual([
    'request 0 at body/model differs: sent "m"',
  ]);
});

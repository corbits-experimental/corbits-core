// What an agent decides for an op tool's call is data (agent/decide.jsonl).
// What stays is TypeScript's own: `asTool`'s return, the director's
// `tools` and `modules`, and the wording a shape library gives arguments
// that do not fit, which the rows match only by the parts the rule names.

import { expect, test } from "bun:test";
import { asTool, defineAgent } from "../internal/lower.ts";
import { assistant, begun, mailer, source, usage } from "./agent-fixtures.ts";

test("a call of an op tool whose arguments do not fit the op's input is answered in the reference's wording, `<tool>: <what does not fit>` [sdk.agent.op-tool.unfit]", () => {
  const sender = defineAgent({
    id: "editor",
    systemPrompt: "Be brief.",
    tools: [asTool(mailer.ops.send, { description: "Send a message." })],
    source,
  });
  const { log, first } = begun();
  const call = { id: "c1", name: "send", arguments: { to: 5 } };
  const cause = log.outcome(first, {
    ok: true,
    output: { turn: assistant(call), usage, stopReason: "tool-use" },
  });
  const commands = sender.decide(log.state(), cause);
  expect(JSON.stringify(commands)).toContain('"text":"send: to must be');
});

const plain = { name: "wordCount", description: "Count", inputSchema: {} };

test("`asTool(op, { name?, description })` is named `name`, its `inputSchema` the op's input shape as JSON Schema [sdk.agent.op-tool.signature][sdk.agent.op-tool.name][sdk.agent.op-tool.input-schema]", () => {
  const renamed = asTool(mailer.ops.send, { name: "mail", description: "M." });
  expect(renamed.name).toBe("mail");
  expect(renamed.inputSchema).toMatchObject({
    type: "object",
    required: ["to"],
    properties: {
      to: { anyOf: [{ type: "string" }, { type: "array" }] },
      subject: { type: "string" },
    },
  });
});

test("an op tool is not among the director's `tools`, which a tools port serves, and the director carries its module (`Director.modules`) [sdk.agent.op-tool.not-listed][sdk.agent.op-tool.carried]", () => {
  const both = defineAgent({
    id: "editor",
    systemPrompt: "Be brief.",
    tools: [plain, asTool(mailer.ops.send, { description: "Send." })],
  });
  expect(both.tools).toEqual([plain]);
  expect(both.modules).toEqual([mailer]);
});

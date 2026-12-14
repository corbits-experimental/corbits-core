// The `after` seam runs through @corbits-experimental/core-local: a check before a reply
// stands, and a person's sign-off with a message that arrives meanwhile.

import { expect, test } from "bun:test";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule, lastReply } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const checks = defineModule({
  name: "checks",
  ops: {
    cited: {
      input: type({ text: "string" }),
      output: type({ passed: "boolean" }),
    },
  },
});

test("`after` returning `call` holds the reply on that op; asked again on its outcome it decides afresh, and the `show` it returns asks the model again, whose next reply is checked in turn and stands [sdk.agent.seam.after.call][sdk.agent.seam.after.again][sdk.agent.seam.after.show][sdk.agent.seam.after.stands]", async () => {
  const checked: string[] = [];
  const agent = defineAgent({
    id: "cited",
    systemPrompt: "Answer, citing a source.",
    modules: [checks],
    after: ({ state, cause }) => {
      const verdict = checks.ops.cited.outcome(cause);
      if (!verdict) {
        return {
          call: checks.ops.cited.issue({ text: lastReply(state) ?? "" }),
        };
      }
      if (verdict.ok && verdict.output.passed) return;
      return { show: "Cite a source." };
    },
  });
  await using runtime = createLocalRuntime({
    script: ["Paris.", "Paris (source: an atlas)."],
    ports: {
      checks: checks.adapter({
        cited: ({ text }) => {
          checked.push(text);
          return { ok: true, output: { passed: text.includes("source") } };
        },
      }),
    },
  });
  const done = await runtime.run(agent, { input: "Capital of France?" });
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Paris (source: an atlas).");
  expect(checked).toEqual(["Paris.", "Paris (source: an atlas)."]);
});

test("`after` returning `ask` opens an `answer` gate and the reply waits; asked again with the answer (`ctx.answer`) it decides afresh, and a message that arrives during the hold asks the model again once the hold ends [sdk.agent.seam.after.ask][sdk.agent.seam.after.again][sdk.agent.seam.after.hold-message]", async () => {
  const agent = defineAgent({
    id: "signed",
    systemPrompt: "Draft what you are asked.",
    after: ({ answer }) => {
      if (!answer) return { ask: { signOff: "draft" } };
      const { content } = answer;
      if (content === "Approved.") return;
      return { show: typeof content === "string" ? content : "Revise it." };
    },
  });
  await using runtime = createLocalRuntime({
    script: ["Dear Pat.", "Dear Pat, thank you.", "Cher Pat, merci."],
  });
  const first = await runtime.run(agent, { input: "Write a note." });
  expect(first.waitingOn).toBe("answer");
  await runtime.answer(first.gates[0], {
    content: "Thank them.",
    principal: "sam",
  });
  const second = await runtime.run(first.runId);
  expect(second.waitingOn).toBe("answer");
  await runtime.send(first.runId, "In French, please.");
  await runtime.answer(second.gates[0], {
    content: "Approved.",
    principal: "sam",
  });
  const third = await runtime.run(first.runId);
  expect(third.waitingOn).toBe("answer");
  await runtime.answer(third.gates[0], {
    content: "Approved.",
    principal: "sam",
  });
  const done = await runtime.run(first.runId);
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Cher Pat, merci.");
});

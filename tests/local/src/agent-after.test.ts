// The `after` seam run by a runtime: a check before a reply
// stands, and a person's sign-off with a message that arrives meanwhile.

import { expect, test } from "bun:test";
import { agent, defineModule, lastReply } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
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
  const cited = agent({
    name: "cited",
    instructions: "Answer, citing a source.",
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
  await using app = testRuntime({
    replies: ["Paris.", "Paris (source: an atlas)."],
    adapters: {
      checks: checks.adapter({
        cited: ({ text }) => {
          checked.push(text);
          return { ok: true, output: { passed: text.includes("source") } };
        },
      }),
    },
  });
  const done = await app.operator.run(cited, { input: "Capital of France?" });
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Paris (source: an atlas).");
  expect(checked).toEqual(["Paris.", "Paris (source: an atlas)."]);
});

test("`after` returning `ask` opens an `answer` gate and the reply waits; asked again with the answer (`ctx.answer`) it decides afresh, and a message that arrives during the hold asks the model again once the hold ends [sdk.agent.seam.after.ask][sdk.agent.seam.after.again][sdk.agent.seam.after.hold-message]", async () => {
  const signed = agent({
    name: "signed",
    instructions: "Draft what you are asked.",
    after: ({ answer }) => {
      if (!answer) return { ask: { signOff: "draft" } };
      const { content } = answer;
      if (content === "Approved.") return;
      return { show: typeof content === "string" ? content : "Revise it." };
    },
  });
  await using app = testRuntime({
    replies: ["Dear Pat.", "Dear Pat, thank you.", "Cher Pat, merci."],
  });
  const first = await app.operator.run(signed, { input: "Write a note." });
  expect(first.waitingOn).toBe("answer");
  await app.operator.answer(first.gates[0], {
    content: "Thank them.",
    principal: "sam",
  });
  const second = await app.operator.run(first.runId);
  expect(second.waitingOn).toBe("answer");
  await app.operator.send(first.runId, "In French, please.");
  await app.operator.answer(second.gates[0], {
    content: "Approved.",
    principal: "sam",
  });
  const third = await app.operator.run(first.runId);
  expect(third.waitingOn).toBe("answer");
  await app.operator.answer(third.gates[0], {
    content: "Approved.",
    principal: "sam",
  });
  const done = await app.operator.run(first.runId);
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Cher Pat, merci.");
});

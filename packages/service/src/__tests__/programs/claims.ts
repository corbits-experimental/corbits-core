import { agent, tool, type, workflow } from "@corbits-experimental/core";

export const Claim = type({
  person: "string",
  amount: "number",
  letter: "string",
});
const assessor = agent({
  name: "assessor",
  instructions: "Summarize the claim in one line.",
});
const score = tool({
  name: "score",
  input: type({ person: "string", amount: "number" }),
  idempotent: true,
  run: async ({ amount }) => {
    await Bun.sleep(700);
    return { risk: amount > 5000 ? "high" : "low" };
  },
});
const pay = tool({
  name: "pay",
  input: type({ person: "string", amount: "number" }),
  run: ({ amount }) => ({ paid: amount }),
});

export const claim = workflow({
  name: "claim",
  version: "1",
  input: Claim,
  uses: [assessor, score, pay],
  *run(flow, { person, amount, letter }) {
    const summary = yield* flow.child(assessor, letter);
    const { risk } = yield* flow.call(score, { person, amount });
    if (risk === "high")
      yield* flow.approve(
        "adjuster",
        { person, amount, summary },
        { timeout: "7d" },
      );
    return yield* flow.call(pay, { person, amount });
  },
});

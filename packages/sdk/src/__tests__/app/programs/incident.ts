import { agent, Failed, tool, type, workflow } from "../../../index.ts";

const Finding = type({ cause: "string", sure: "boolean" });
const specialist = (name: string) =>
  agent({
    name,
    instructions: `You read the ${name} of an incident.`,
    output: Finding,
  });
const specialists = {
  logs: specialist("logs"),
  deploys: specialist("deploys"),
};
const supervisor = agent({
  name: "supervisor",
  instructions: "Ask a specialist again, or propose a plan.",
  output: type({ ask: "'logs' | 'deploys'", question: "string" }).or({
    plan: "string",
  }),
});
export const apply = tool({
  name: "apply",
  input: type({ plan: "string" }),
  run: ({ plan }) => `did ${plan}`,
});

export const incident = workflow({
  name: "incident",
  version: "1",
  input: type({ what: "string" }),
  uses: [...Object.values(specialists), supervisor, apply],
  *run(flow, input) {
    const findings = yield* flow.all({
      logs: flow.child(specialists.logs, input),
      deploys: flow.child(specialists.deploys, input),
    });
    const notes: string[] = [];
    for (;;) {
      const next = yield* flow.child(supervisor, { input, findings, notes });
      if ("ask" in next) {
        findings[next.ask] = yield* flow.child(
          specialists[next.ask],
          next.question,
        );
        continue;
      }
      const first = yield* flow.race({
        person: flow.ask("plan", next, {
          output: type({ yes: "boolean", "why?": "string" }),
        }),
        note: flow.message(),
        late: flow.sleep("1h"),
      });
      if (first.winner === "late")
        throw new Failed({
          code: "nobody-answered",
          message: "no answer in an hour",
        });
      if (first.winner === "note") {
        notes.push(first.output);
      } else if (first.output.yes) {
        return { plan: next.plan, result: yield* flow.call(apply, next) };
      } else {
        notes.push(first.output.why ?? "refused");
      }
    }
  },
});

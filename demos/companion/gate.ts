// The story's third beat: a gate the mind asks on the Basic, answered
// with its button, checked against the hub's records and what it shows.
import type { BodyChild } from "./mind/bodies.ts";
import { MIND_RUN, PERSON, TASK_REF } from "./mind/config.ts";
import { check } from "./mind/records.ts";
import { mark, saying, shows, since, sounds, type Scene } from "./scene.ts";

// Answers the id of the task the person approved.
export async function asks(scene: Scene): Promise<string> {
  const { client, records, core2, basic, shoot } = scene;
  const after = await records.head();
  const from = await since(records);
  const seen = mark(basic);
  await client.send(MIND_RUN, "Please tidy my Downloads folder.");
  // The gate's question stays on basic until it is answered there.
  const prompt = await records.until("the gate's question on basic", async () =>
    (await records.children())
      .slice(from)
      .find(
        (c) => c.ref === "gate" && c.body === "basic" && c.status === undefined,
      ),
  );
  const asked = String(prompt.payload["prompt"]);
  await shows(
    basic,
    seen,
    `asking Curious [Allow*||Deny] exclusive{card ${JSON.stringify(asked)} question} `,
  );
  await sounds(basic, seen, "chimes");
  await shoot(3, [core2, basic]);
  // Button A, under "Allow".
  basic.send("press a");
  await shows(basic, seen, "happy Happy [||] Allowed.");
  // A moment's look lasts a few seconds, and Pip rests.
  const allowed = basic.lines.length;
  await shows(basic, allowed, "idle Hello [||] ");
  return approved(scene, prompt, after, from);
}

// The gate answered on basic: its question done, the answer the person's,
// and the task it allowed started. Answers the task's id.
async function approved(
  { records }: Scene,
  prompt: BodyChild,
  after: number,
  from: number,
): Promise<string> {
  await records.child(
    "the gate's question, done once answered",
    { ref: "gate", body: "basic", since: from },
    (c) => c.childRunId === prompt.childRunId,
  );
  const answered = await records.event(
    "the gate's answer",
    (e) => e.kind === "input.answer",
    after,
  );
  const given = answered.data as {
    gateId: string;
    answer: { decision: string; principal?: string };
  };
  check(
    given.gateId === prompt.payload["gateId"],
    `gate ${given.gateId} was shown on basic: "${String(prompt.payload["prompt"])}"`,
  );
  check(
    given.answer.decision === "approved" && given.answer.principal === PERSON,
    "basic's button A answered approved, as principal person",
  );
  const spawned = await records.event(
    "the task",
    (e) => e.kind === "child.spawned" && e.data.directorRef === TASK_REF,
    answered.seq,
  );
  if (spawned.kind !== "child.spawned") throw new Error("no task");
  const task = spawned.data.childRunId;
  check(spawned.data.pool === "mind", `task ${task} started in pool mind`);
  await records.child(
    "the task's announcement",
    { ref: "say", body: "basic", since: from },
    saying("Tidying"),
  );
  return task;
}

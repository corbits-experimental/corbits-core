// The first seven beats of the story, each played as the person would and
// checked against the hub's records and what the bodies show; the gate's
// is in gate.ts, the three of sound in sound.ts.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { BodyChild } from "./mind/bodies.ts";
import { MIND_RUN } from "./mind/config.ts";
import { check, type Records } from "./mind/records.ts";
import {
  mark,
  said,
  saying,
  shows,
  since,
  sounds,
  told,
  wokeQuietly,
  working,
  type Scene,
} from "./scene.ts";

export { asks } from "./gate.ts";

// The Core2's button C on the panel, where a screen's right-hand choice
// goes.
const RIGHT_BUTTON = "tap 266 222";

// The tilt screen beside Pip (mind/model.ts): framed while it has the
// content area to itself, under the verdict's one line once Pip says it.
const TILT = ["lcd 1.8 deg", 'label "left to right"'];
const FRAMED = ['frame "Desk tilt"', ...TILT].join("; ");
const UNDER_A_LINE = ['title "Desk tilt"', ...TILT].join("; ");

// Basic wakes moments after core2 last spoke, with nothing to tell: Pip
// moves to it without a word. Asked, it answers there, of a talk from
// before it woke.
export async function wakes({
  client,
  records,
  core2,
  basic,
  shoot,
}: Scene): Promise<void> {
  await wokeQuietly(records, "basic");
  const from = await since(records);
  await client.send(MIND_RUN, "Which body are you in now?");
  const greeting = await records.child(
    "basic's answer",
    { ref: "say", body: "basic", since: from },
    saying("desk"),
  );
  check(
    said(greeting).includes("desk"),
    `basic says "${said(greeting)}", of a talk from before it woke`,
  );
  check(
    (await records.executorOf(greeting.childRunId)) === "body-basic",
    `${greeting.childRunId} ran on body-basic`,
  );
  // No Talk on B: the Basic has no microphone.
  await shows(basic, 0, `happy Happy [||] ${said(greeting)}`);
  // Each powered on to its startup sound.
  await sounds(core2, 0, "startup");
  await sounds(basic, 0, "startup");
  await shoot(1, [core2, basic]);
}

export async function composes(scene: Scene): Promise<BodyChild> {
  const { client, records, core2, basic, shoot } = scene;
  const from = await since(records);
  const seen = mark(basic);
  await client.send(MIND_RUN, "Is the desk level?");
  const screen = await records.child("the tilt screen", {
    ref: "screen",
    body: "basic",
    since: from,
  });
  const tree = JSON.stringify(screen.payload["tree"]);
  check(
    tree.includes('"t":"num"') && tree.includes('"say":"How do I level it?"'),
    "the screen holds the tilt and two buttons, compiled from OpenUI Lang",
  );
  const verdict = await records.child("the verdict", {
    ref: "say",
    body: "basic",
    since: from,
  });
  check(
    (await records.executorOf(screen.childRunId)) === "body-basic",
    `${screen.childRunId} drawn by body-basic; it says "${said(verdict)}"`,
  );
  await shows(
    basic,
    seen,
    `measuring Measure [Help|Close|Later] exclusive{${FRAMED}} `,
  );
  await shows(
    basic,
    seen,
    `puzzled Confused [Help|Close|Later] compact{${UNDER_A_LINE}} ${said(verdict)}`,
  );
  await shoot(2, [core2, basic]);
  return screen;
}

// The two children basic did not finish, each ended by the node, whose
// code says which had started: the line it was saying when it died, and
// one it never started.
async function unfinished(
  records: Records,
  from: number,
  line: string,
): Promise<void> {
  const cut = await records.child(
    "the line basic died saying",
    { ref: "say", body: "basic", since: from, status: "failed" },
    (c) => c.childRunId === line,
  );
  check(
    cut.code === "unserved-after-start",
    `${cut.childRunId} was cut off mid-line on body-basic, and the node ended it: ${cut.code ?? ""}`,
  );
  const lost = await records.child(
    "a child basic never started",
    { body: "basic", since: from, status: "failed" },
    (c) => c.childRunId !== cut.childRunId,
  );
  check(
    lost.code === "schedule-to-start-exceeded",
    `${lost.childRunId} never started on body-basic: ${lost.code ?? ""}`,
  );
}

export async function moves(scene: Scene, screen: BodyChild): Promise<void> {
  const { client, records, core2, basic, shoot } = scene;
  const from = await since(records);
  const seen = mark(core2);
  await client.send(MIND_RUN, "How do I level it?");
  const line = await working(records, from, "Loosen");
  await basic.kill("SIGKILL");
  await client.send(MIND_RUN, "Are you still there?");
  await unfinished(records, from, line.childRunId);
  const again = await records.child(
    "the line again, on core2",
    { ref: "say", body: "core2", since: from },
    saying("Loosen"),
  );
  const still = await records.child(
    "the answer on core2",
    { ref: "say", body: "core2", since: from },
    saying("Still here"),
  );
  const moved = await records.child("the screen moved to core2", {
    ref: "screen",
    body: "core2",
    since: from,
  });
  check(
    JSON.stringify(moved.payload) === JSON.stringify(screen.payload),
    "core2 shows the screen basic showed",
  );
  check(
    (await records.executorOf(again.childRunId)) === "body-core2" &&
      (await records.executorOf(still.childRunId)) === "body-core2",
    `core2 says "${said(again)}", then "${said(still)}"`,
  );
  // Said beside the screen, Pip speaking or done.
  await shows(
    core2,
    seen,
    (l) =>
      l.buttons === "Help|Talk|Later" &&
      l.layout === "compact" &&
      l.widgets.join("; ") === UNDER_A_LINE &&
      l.bubble === said(still),
  );
  await shoot(4, [core2]);
}

export async function taps(scene: Scene): Promise<void> {
  const { records, core2, shoot } = scene;
  const after = await records.head();
  const from = await since(records);
  const seen = mark(core2);
  core2.send(RIGHT_BUTTON);
  await told(records, "I'll level it later.", after);
  const reply = await records.child(
    "the answer to the button",
    { ref: "say", body: "core2", since: from },
    saying("No rush"),
  );
  check(
    (await records.executorOf(reply.childRunId)) === "body-core2",
    `core2 says "${said(reply)}"`,
  );
  await shows(core2, seen, "thinking Thinking [|Talk|] Hmm...");
  await shows(core2, seen, `happy Speaking [|Talk|] ${said(reply)}`);
  await shoot(5, [core2]);
}

export async function stops(scene: Scene, task: string): Promise<void> {
  const { client, records, core2, shoot } = scene;
  const from = await since(records);
  const seen = mark(core2);
  core2.send("shake");
  const cancelled = await records.until("the task cancelled", async () => {
    const child = (await client.view(MIND_RUN, "children"))[task];
    return child?.status === "cancelled" ? child : undefined;
  });
  check(cancelled.cancelRequested, `the mind cancelled ${task} on the shake`);
  const ended = await records.status(task);
  check(ended === "cancelled", `run ${task} ended ${ended}`);
  const calm = await records.child(
    "Pip on the shake",
    { ref: "say", body: "core2", since: from },
    saying("Still here"),
  );
  const status = await records.status();
  check(status === "running", `run pip is ${status}; "${said(calm)}"`);
  await shows(core2, seen, "alarmed Alert [|Talk|] Whoa!");
  await shows(core2, seen, `alarmed Alert [|Talk|] ${said(calm)}`);
  const files = await readdir(join(scene.dataDir, "folders", "Downloads"));
  check(
    files.every((name) => name.includes(".")),
    "Downloads was left as it was",
  );
  await shoot(6, [core2]);
}

export async function resumes({
  client,
  records,
  minds,
  core2,
  shoot,
}: Scene): Promise<void> {
  const after = await records.head();
  const from = await since(records);
  const seen = mark(core2);
  await client.send(MIND_RUN, "What should I check next?");
  const thought = await records.event(
    "the inference intent",
    (e) => e.kind === "intent.inference.complete",
    after,
  );
  const victim = thought.actor?.executorId ?? "";
  await minds[victim]?.kill("SIGKILL");
  const answer = await records.event(
    "the answer after the takeover",
    (e) =>
      e.kind === "turn.appended" && JSON.stringify(e.data).includes("Tighten"),
    thought.seq,
  );
  const survivor = answer.actor?.executorId ?? "";
  check(
    victim !== "" && survivor !== "" && survivor !== victim,
    `${victim} was killed thinking; ${survivor} resumed run pip and answered`,
  );
  const next = await records.child(
    "the answer on core2",
    { ref: "say", body: "core2", since: from },
    saying("Tighten"),
  );
  await shows(core2, seen, `idle Hello [|Talk|] ${said(next)}`);
  await shoot(7, [core2]);
}

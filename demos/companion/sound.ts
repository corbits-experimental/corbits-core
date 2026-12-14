// The story's three beats of sound: every line heard on the body that said
// it, push-to-talk on the Core2 with the recording erased and a streamed
// recording made fit for whisper, and the Basic,
// which has no microphone, declining to listen.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isPosition,
  readAll,
  type BlobDescriptor,
  type Event,
  type ValueRef,
} from "@corbits-experimental/core-protocol";
import type { BodyChild } from "./mind/bodies.ts";
import type { Child } from "./mind/child.ts";
import { KEEPER, MIND_RUN, PERSON, SPEECH, VOICE } from "./mind/config.ts";
import { check, storeHolds } from "./mind/records.ts";
import { mark, printed, shows, sounds, wokeQuietly } from "./scene.ts";
import { said, saying, since, working, type Scene } from "./scene.ts";
import { soundOf, streamedHeard, type Sound } from "./wav.ts";

const audioOf = (c: BodyChild): BlobDescriptor | undefined =>
  c.payload["audio"] as BlobDescriptor | undefined;

const median = (xs: number[]): number =>
  xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? Number.NaN;

const ms = (samples: number): string =>
  ((samples * 1000) / VOICE.sampleRate).toFixed(0);

// A line a body played, beside the sound the mind made of it.
interface Heard {
  readonly line: BodyChild;
  readonly body: Child;
  readonly made: Sound;
  readonly played: Sound;
  readonly size: number;
}

async function hear(scene: Scene, line: BodyChild): Promise<Heard> {
  const audio = audioOf(line);
  const body = line.body === "core2" ? scene.core2 : scene.basic;
  if (!audio) throw new Error(`${line.childRunId} holds no sound`);
  const source = await scene.client.bytes(MIND_RUN).open(audio);
  const made = soundOf(await readAll(source));
  const wav = join(scene.audioDir, `${line.body}-${line.childRunId}.wav`);
  const played = soundOf(new Uint8Array(await readFile(wav)));
  return { line, body, made, played, size: audio.size };
}

// How long each sentence took from the mind deciding it (its `speak`
// intent) to its first sound on the body that first played it.
function delays(events: readonly Event[], lines: readonly Heard[]): number[] {
  const decided = new Map<string, number>();
  for (const e of events) {
    if (e.kind !== "intent.tools.run") continue;
    const { call } = e.data.input;
    if (call.name !== VOICE.speak) continue;
    decided.set(String(call.arguments["text"]), Date.parse(e.at));
  }
  const first = new Map<string, number>();
  for (const { line, body } of lines) {
    const at = decided.get(said(line));
    const sound = Number(printed(body, "sound", line.childRunId)[2] ?? 0);
    if (at === undefined || sound === 0 || first.has(said(line))) continue;
    first.set(said(line), sound - at);
  }
  return [...first.values()];
}

// Every line Pip said aloud so far, on each body, as the body played it:
// as long as the sound the mind made, and not silent.
export async function heard(scene: Scene): Promise<void> {
  const lines = (await scene.records.children()).filter(
    (c) => c.ref === "say" && c.status === "completed" && audioOf(c),
  );
  const all = await Promise.all(lines.map((line) => hear(scene, line)));
  for (const { line, made, played } of all) {
    check(
      Math.abs(played.samples - made.samples) <= 160 && played.rms > 300,
      `${line.body} played "${said(line)}": ${ms(played.samples)} ms of ${ms(made.samples)} ms, rms ${played.rms.toFixed(0)}`,
    );
  }
  for (const body of ["basic", "core2"]) {
    const count = all.filter((h) => h.line.body === body).length;
    check(count > 0, `${body} said ${String(count)} lines aloud`);
  }
  check(
    all.some((h) => h.line.body === "core2" && said(h.line).includes("Loosen")),
    "the line basic died saying was heard on core2 after the hand-over",
  );
  const waits = delays(await scene.records.events(), all);
  check(
    waits.length > 0,
    `first sound ${String(Math.min(...waits))} to ${String(Math.max(...waits))} ms after the mind decided a sentence, median ${String(median(waits))} ms, over ${String(waits.length)} sentences`,
  );
  const rate = median(
    all.map((h) => h.size / (h.made.samples / VOICE.sampleRate)),
  );
  const held = all.map((h) =>
    Number(printed(h.body, "played", h.line.childRunId).at(-2) ?? 0),
  );
  console.log(
    `        ${rate.toFixed(0)} bytes a second of speech; a body held at most ${String(Math.max(...held))} bytes of a line`,
  );
}

type Recording = BlobDescriptor & { name: string };

const named = (ref: ValueRef): string =>
  isPosition(ref) ? `seq ${String(ref.seq)} ${ref.path}` : `blob ${ref.blob}`;

// The person holds core2's talk key (here, `listen` on its standard input
// with the story's recording): core2 puts the recording into run pip as
// the person, chunked as it is said, and tells the mind so.
async function speaksOver(
  scene: Scene,
  after: number,
): Promise<{ input: Event; recording: Recording }> {
  const { core2, records, fixture, client } = scene;
  core2.send(`listen ${fixture}`);
  const line = (await core2.line(/^heard sha256-/u)).split(" ");
  const [, blob = "?", size, , held] = line;
  const input = await records.event(
    "the person's recording",
    (e) => e.kind === "input.message" && JSON.stringify(e.data).includes(blob),
    after,
  );
  const recording = (
    input.kind === "input.message"
      ? input.data.message.attachments?.[0]
      : undefined
  ) as Recording | undefined;
  check(
    input.kind === "input.message" &&
      input.data.principal === PERSON &&
      recording?.mediaType === "audio/wav" &&
      String(recording.size) === size,
    `core2 put ${String(size)} bytes of speech into run pip and told it, as principal person, holding at most ${String(held)} of them`,
  );
  if (!recording) throw new Error("the input names no recording");
  const bytes = await readAll(await client.bytes(MIND_RUN).open(recording));
  const fixtureBytes = new Uint8Array(await readFile(fixture));
  check(
    Buffer.compare(bytes, fixtureBytes) === 0,
    `run pip held the recording ${recording.blob.slice(0, 15)}...`,
  );
  return { input, recording };
}

// What the mind heard reached the conversation, and Pip answered it aloud.
async function answers(
  scene: Scene,
  from: number,
  input: Event,
): Promise<Event> {
  const { records } = scene;
  const turn = await records.event(
    "the transcript",
    (e) =>
      e.kind === "turn.appended" &&
      e.data.turn.role === "user" &&
      JSON.stringify(e.data.turn.content).includes(SPEECH.fixture),
    input.seq,
  );
  check(
    true,
    `the conversation heard "${SPEECH.fixture}" at seq ${String(turn.seq)}`,
  );
  const answer = await records.child(
    "Pip's answer to what it heard",
    { ref: "say", body: "core2", since: from },
    saying("Loud and clear"),
  );
  check(
    (await records.executorOf(answer.childRunId)) === "body-core2",
    `core2 says "${said(answer)}"`,
  );
  await shows(scene.core2, 0, `happy Speaking [|Talk|] ${said(answer)}`);
  return turn;
}

// The recording erased by the keeper, not by the run: a record names its
// blob and its eraser, no tool of the run claims to have erased it, its
// bytes read absent and are gone from the hub's store, and the log still
// reads whole, the words heard kept.
async function forgotten(
  scene: Scene,
  input: Event,
  recording: Recording,
  turn: Event,
): Promise<void> {
  const { records, client, dataDir } = scene;
  const erased = (await records.event(
    "the recording erased",
    (e) => e.kind === "values.erased",
    input.seq,
  )) as Extract<Event, { kind: "values.erased" }>;
  const names = (erased.data.values ?? []).map((v) => named(v));
  check(
    names.includes(`blob ${recording.blob}`) &&
      erased.data.principal === KEEPER,
    `values.erased at seq ${String(erased.seq)} names the recording by its blob (${names.join(", ")}), erased by ${String(erased.data.principal)}`,
  );
  check(
    !(await storeHolds(dataDir, MIND_RUN, recording.blob)),
    "the hub's blob store no longer holds the recording's bytes",
  );
  const claims = (await records.events()).filter(
    (e) =>
      e.kind === "outcome.tools.run" &&
      /eras|forg/iu.test(JSON.stringify(e.data.result)),
  );
  check(
    claims.length === 0,
    "no tool outcome of run pip claims an erasure: the run erases none of its own values",
  );
  const absent = await client
    .bytes(MIND_RUN)
    .open(recording)
    .then(() => false)
    .catch(() => true);
  check(absent, "the recording's bytes now read absent");
  const events = await records.events();
  check(
    events.every((e, i) => e.seq === i + 1) &&
      JSON.stringify(events.find((e) => e.seq === turn.seq)).includes(
        SPEECH.fixture,
      ),
    `the log still reads whole: ${String(events.length)} events, the transcript kept`,
  );
}

// The person speaks while Pip is speaking: core2 stops to listen, the mind
// hears it and answers, and the keeper erases the recording.
export async function listens(scene: Scene): Promise<void> {
  const { client, records, core2, shoot } = scene;
  const from = await since(records);
  await client.send(MIND_RUN, "Tell me about yourself.");
  const speaking = await working(records, from, "I'm Pip", "core2");
  // A line longer than the bubble holds: its first page.
  const line = said(speaking);
  await shows(core2, 0, (l) => line.startsWith(`${l.bubble} `));
  const over = mark(core2);
  const { input, recording } = await speaksOver(scene, await records.head());
  await shows(core2, over, "listening Listening [|Talk|] Listening...");
  await shows(core2, over, "thinking Thinking [|Talk|] Hmm...");
  const cut = await records.child(
    "the line core2 stopped to listen",
    { ref: "say", body: "core2", since: from, status: "failed" },
    (c) => c.childRunId === speaking.childRunId,
  );
  check(
    printed(core2, "cut", cut.childRunId).length > 0,
    `core2 stopped saying "${said(cut)}" to listen; the mind made no more of that reply`,
  );
  const turn = await answers(scene, from, input);
  await forgotten(scene, input, recording, turn);
  await streamedHeard(scene.fixture);
  await shoot(9, [core2]);
}

// Basic comes back and is heard again; asked to listen, it says it cannot.
export async function declines(scene: Scene): Promise<void> {
  const { records, core2, shoot, fixture } = scene;
  const from = await since(records);
  const after = await records.head();
  const basic = scene.wake("basic");
  await sounds(basic, 0, "startup");
  await wokeQuietly(records, "basic", after);
  await scene.client.send(MIND_RUN, "Are you still there?");
  const greeting = await records.child(
    "basic's answer",
    { ref: "say", body: "basic", since: from },
    (c) => audioOf(c) !== undefined,
  );
  check(
    printed(basic, "played", greeting.childRunId).length > 0,
    `basic is back and says "${said(greeting)}" aloud`,
  );
  const asked = mark(basic);
  basic.send(`listen ${fixture}`);
  await basic.line(/^listen-refused no microphone$/u);
  await sounds(basic, asked, "chord");
  const refused = "I have no microphone. Type to me on the laptop!";
  await shows(basic, 0, `puzzled Confused [||] ${refused}`);
  await Bun.sleep(500);
  const recordings = (await records.events()).filter(
    (e) =>
      e.seq > after &&
      e.kind === "input.message" &&
      JSON.stringify(e.data).includes("attachments"),
  );
  check(
    recordings.length === 0,
    "basic said it has no microphone, and put nothing into run pip",
  );
  await shoot(10, [core2, basic]);
}

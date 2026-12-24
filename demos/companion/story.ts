// The companion's ten beats, headless: the bodies run on SDL's dummy video
// and audio drivers, the story plays the person (messages from the laptop,
// buttons, taps, shakes and speech on a body), and each beat is checked
// against the hub's records.
// A PNG of every live body is saved after each beat, and a WAV file of
// every line a body played.
//
//   bun demos/companion/story.ts [--shots DIR] [--audio DIR]
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Connected } from "@corbits-experimental/core-service";
import { asks, composes, moves, resumes, stops, taps, wakes } from "./beats.ts";
import { MIND_RUN, type Body } from "./mind/config.ts";
import { buildBodies, Launch, startMind } from "./mind/launch.ts";
import { Records } from "./mind/records.ts";
import { makeFixture } from "./mind/voice.ts";
import type { Scene } from "./scene.ts";
import { declines, heard, listens } from "./sound.ts";

const dataDir = resolve(import.meta.dir, ".data", "story");
// The story thinks by the scripted cues and hears with the scripted
// transcriber, whatever key is set (bun reads one from a .env file too) and
// whatever model is on disk: both set empty, for the processes it starts.
process.env["ANTHROPIC_API_KEY"] = "";
process.env["WHISPER_MODEL"] = "";
const dirArg = (flag: string, otherwise: string): string => {
  const at = process.argv.indexOf(flag);
  return resolve(at > 0 ? (process.argv[at + 1] ?? "") : otherwise);
};
const shotsDir = dirArg("--shots", join(dataDir, "shots"));
const audioDir = dirArg("--audio", join(dataDir, "audio"));
const launch = new Launch(dataDir, false);
const shots: string[] = [];

async function shoot(
  beat: number,
  bodies: Parameters<Scene["shoot"]>[1],
): Promise<void> {
  // Long enough for the face to settle and a line to be drawn.
  await Bun.sleep(600);
  const paths = bodies.map((body) => {
    const name = body.name.replace(/^body-/u, "");
    const path = join(shotsDir, `beat-${String(beat)}-${name}.png`);
    body.send(`shot ${path}`);
    return body.line(new RegExp(`^shot ${path}$`, "u")).then(() => path);
  });
  shots.push(...(await Promise.all(paths)));
}

// Before the story: Pip's mind, its keeper and its first body, and a talk
// about a desk.
async function setup(app: Connected, records: Records): Promise<Scene> {
  const pip = app.open(MIND_RUN);
  const fixture = await makeFixture(dataDir);
  const minds = Object.fromEntries(
    (await launch.minds()).map((m) => [m.name, m]),
  );
  await startMind(app);
  await launch.keeper();
  const wake: Scene["wake"] = (body: Body) =>
    launch.body(body, { headless: true, audioDir });
  const core2 = wake("core2");
  await records.child("core2's first words", { ref: "say", body: "core2" });
  await pip.send("I'm leveling my new standing desk today.");
  await records.child(
    "an answer about the desk",
    { ref: "say", body: "core2" },
    (c) => String(c.payload["text"]).includes("standing desk"),
  );
  const basic = wake("basic");
  return {
    pip,
    records,
    minds,
    core2,
    basic,
    dataDir,
    audioDir,
    fixture,
    shoot,
    wake,
  };
}

async function story(app: Connected): Promise<void> {
  const scene = await setup(app, new Records(app));
  console.log("beat 1: a body wakes and remembers");
  await wakes(scene);
  console.log("beat 2: a screen the mind composed");
  const screen = await composes(scene);
  console.log("beat 3: a gate, approved with the Basic's button");
  const task = await asks(scene);
  console.log("beat 4: the body dies mid-line, the conversation moves");
  await moves(scene, screen);
  console.log("beat 5: a button tapped on the screen that moved");
  await taps(scene);
  console.log("beat 6: shake to stop");
  await stops(scene, task);
  console.log("beat 7: the mind's worker dies mid-thought");
  await resumes(scene);
  console.log("beat 8: every line heard, on both bodies, the hand-over too");
  await heard(scene);
  console.log("beat 9: push-to-talk on the Core2, the recording erased");
  await listens(scene);
  console.log("beat 10: the Basic comes back, and cannot listen");
  await declines(scene);
}

await rm(dataDir, { recursive: true, force: true });
await buildBodies();
await launch.prepare();
await mkdir(shotsDir, { recursive: true });
await mkdir(audioDir, { recursive: true });
let failed = false;
try {
  await story(await launch.hub());
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : error);
  const lines = launch.children.flatMap((c) => c.lines).slice(-40);
  for (const line of lines) console.error(`  [${line.from}] ${line.text}`);
} finally {
  await launch.stop();
}
console.log(shots.map((s) => `  ${s}`).join("\n"));
console.log(`  played lines in ${audioDir}`);
console.log(failed ? "story: failed" : "story: 10 beats passed");
process.exit(failed ? 1 : 0);

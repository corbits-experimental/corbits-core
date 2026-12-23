// Pip's voice and ears, on the laptop: the tools the mind's layer calls
// through the tools port, so each line made into sound and each recording
// heard is an intent and an outcome in the mind's run. They are tools, not
// a module's ops, since a module's values count as held until the run ends
// (packages/protocol, blobs/held.ts), and the keeper could then never erase
// a recording from a conversation that goes on.
//
// - `speak` turns one sentence into IMA ADPCM, mono, 16 kHz, in a WAV file
//   of 256-byte blocks (body/src/adpcm.hpp reads it a block at a time), with
//   macOS `say` and ffmpeg, and hands it to the run as bytes.
// - `transcribe` reads a recording the person made through the run's bytes
//   reader and answers what they said: whisper-cli with the model
//   whisperModel finds, given the recording as ffmpeg rewrites it, or,
//   without one, a scripted transcriber that knows only the story's
//   fixture recording and fails any other with SPEECH.noModel.
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { defineTool } from "@corbits-experimental/core-adapter-kit";
import { bytes, readAll } from "@corbits-experimental/core-protocol";
import { SPEECH, VOICE } from "./config.ts";
import { Transcribing } from "./voice-calls.ts";

const FFMPEG =
  Bun.which("ffmpeg") ?? "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg";

async function run(cmd: string[]): Promise<string> {
  const child = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`${cmd[0] ?? ""} exited ${String(code)}: ${err.trim()}`);
  }
  return out;
}

async function inScratch<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "pip-voice-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// `text` said by macOS, in `voice` or the Mac's own, as ffmpeg encodes
// `codec` mono at 16 kHz.
function said(
  text: string,
  codec: string[],
  voice?: string,
): Promise<Uint8Array> {
  return inScratch(async (dir) => {
    const aiff = join(dir, "said.aiff");
    const wav = join(dir, "said.wav");
    const named = voice === undefined ? [] : ["-v", voice];
    await run(["say", ...named, "-o", aiff, text]);
    await run([
      FFMPEG,
      "-nostdin",
      "-v",
      "error",
      "-i",
      aiff,
      "-ac",
      "1",
      "-ar",
      String(VOICE.sampleRate),
      ...codec,
      "-fflags",
      "+bitexact",
      "-map_metadata",
      "-1",
      wav,
    ]);
    return new Uint8Array(await readFile(wav));
  });
}

// A line in sentences: each is made into sound and played on its own, so
// the first is heard while the next is made, and a stop falls between two.
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=\S)/u)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

export const speak = defineTool({
  name: VOICE.speak,
  description: "Say one sentence aloud: its sound, as bytes of the run.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  handler: async (args) => {
    const sound = await said(
      String(args["text"] ?? ""),
      ["-c:a", "adpcm_ima_wav", "-block_size", String(VOICE.blockBytes)],
      VOICE.name,
    );
    return [
      {
        type: "audio",
        source: { kind: "blob", ...bytes(sound, VOICE.mediaType) },
      },
    ];
  },
});

// The story's recording of the person: `say` reading SPEECH.fixture, as
// 16-bit PCM, the format the body records in. Made at run time into the
// data directory, never kept in the repository.
export const fixturePath = (dataDir: string): string =>
  join(dataDir, "voice", "fixture.wav");

export async function makeFixture(dataDir: string): Promise<string> {
  const path = fixturePath(dataDir);
  await mkdir(join(dataDir, "voice"), { recursive: true });
  await writeFile(path, await said(SPEECH.fixture, ["-c:a", "pcm_s16le"]));
  return path;
}

const sha256 = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

// `recording` as whisper-cli is given it: 16 kHz mono 16-bit PCM WAV whose
// head states its true sizes. A body streams its recording before it knows
// the length, so its head states 0xFFFFFFFF for both, which ffmpeg reads
// as "to the end of the file" and a reader that trusts the head does not.
export function wellFormedWav(recording: Uint8Array): Promise<Uint8Array> {
  return inScratch(async (dir) => {
    const heard = join(dir, "heard.wav");
    const wav = join(dir, "pcm.wav");
    await writeFile(heard, recording);
    await run([
      FFMPEG,
      "-nostdin",
      "-v",
      "error",
      "-i",
      heard,
      "-ac",
      "1",
      "-ar",
      String(VOICE.sampleRate),
      "-c:a",
      "pcm_s16le",
      "-fflags",
      "+bitexact",
      "-map_metadata",
      "-1",
      wav,
    ]);
    return new Uint8Array(await readFile(wav));
  });
}

// The whisper.cpp model the mind hears with: WHISPER_MODEL's, or the first
// in SPEECH.models; none when WHISPER_MODEL is set empty, as the story sets
// it so as not to depend on a model.
export function whisperModel(): string | undefined {
  const named = process.env["WHISPER_MODEL"];
  if (named !== undefined) return named === "" ? undefined : named;
  if (!existsSync(SPEECH.models)) return undefined;
  const found = readdirSync(SPEECH.models)
    .filter((f) => /^ggml-.*\.bin$/u.test(f))
    .toSorted()[0];
  return found === undefined ? undefined : join(SPEECH.models, found);
}

// How long and how loud `pcm` (16-bit PCM WAV with a 44-byte head) is: what
// the log says of a recording, never what was said in it.
function level(pcm: Uint8Array): string {
  const samples = new Int16Array(
    pcm.buffer,
    pcm.byteOffset + 44,
    Math.floor((pcm.byteLength - 44) / 2),
  );
  let sum = 0;
  let energy = 0;
  let peak = 0;
  for (const s of samples) {
    sum += s;
    energy += s * s;
    peak = Math.max(peak, Math.abs(s));
  }
  const n = Math.max(samples.length, 1);
  const rms = Math.sqrt(Math.max(0, energy / n - (sum / n) ** 2));
  const dbfs = rms > 0 ? 20 * Math.log10(rms / 32768) : -120;
  const ms = (samples.length * 1000) / VOICE.sampleRate;
  return `${ms.toFixed(0)} ms, rms ${dbfs.toFixed(1)} dBFS, peak ${String(peak)}, ${String(pcm.byteLength)} bytes`;
}

// What the person said in `recording`: whisper's reading with a model, or
// the scripted one's, which knows the fixture by its hash and nothing else.
async function transcript(recording: Uint8Array): Promise<string> {
  const pcm = await wellFormedWav(recording);
  const model = whisperModel();
  console.log(`heard ${level(pcm)}; transcriber ${transcriberKind()}`);
  if (model !== undefined) {
    return inScratch(async (dir) => {
      const wav = join(dir, "heard.wav");
      await writeFile(wav, pcm);
      const out = await run([
        "whisper-cli",
        "-m",
        model,
        "-f",
        wav,
        "-l",
        "en",
        "-nt",
        "-np",
      ]);
      return out.replaceAll(/\s+/gu, " ").trim();
    });
  }
  const fixture = fixturePath(process.env["COMPANION_DATA"] ?? "");
  const known = existsSync(fixture)
    ? sha256(new Uint8Array(await readFile(fixture)))
    : undefined;
  if (sha256(recording) === known) return SPEECH.fixture;
  throw new Error(SPEECH.noModel);
}

export function transcriberKind(): string {
  const model = whisperModel();
  return model === undefined
    ? "scripted transcripts"
    : `whisper (${basename(model)})`;
}

export const transcribe = defineTool({
  name: VOICE.transcribe,
  description: "What the person said in a recording of the run.",
  inputSchema: {
    type: "object",
    properties: { recording: { type: "object" } },
    required: ["recording"],
  },
  handler: async (args, use) => {
    const { recording } = Transcribing.assert(args);
    const heard = await transcript(
      await readAll(await use.context.bytes.open(recording)),
    );
    if (heard === "") throw new Error("nothing could be made out");
    return heard;
  },
});

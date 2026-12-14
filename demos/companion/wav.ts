// Reading the WAV files of the story's sound: how many samples each holds,
// how loud a body's recording of what it played is, and whether what
// whisper-cli is given of a streamed recording states its true sizes.
import { readFile } from "node:fs/promises";
import { check } from "./mind/records.ts";
import { VOICE } from "./mind/config.ts";
import { wellFormedWav } from "./mind/voice.ts";

// What a WAV file of Pip's speech holds: IMA ADPCM, as the mind made it
// (its samples), or 16-bit PCM, as a body played it (its samples and how
// loud they are, root mean square of full scale 32768).
export interface Sound {
  readonly samples: number;
  readonly rms: number;
}

function chunks(wav: Uint8Array): Map<string, DataView> {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const found = new Map<string, DataView>();
  for (let at = 12; at + 8 <= wav.length;) {
    const id = new TextDecoder().decode(wav.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    const length = Math.min(size, wav.length - at - 8);
    found.set(id, new DataView(wav.buffer, wav.byteOffset + at + 8, length));
    at += 8 + size + (size & 1);
  }
  return found;
}

// The rate, channels and samples of 16-bit PCM WAV whose head states its
// true sizes, RIFF the file less its first 8 bytes and every chunk within
// the file, a `data` chunk last (`pcmOf`); undefined for any other file.
interface Pcm {
  readonly rate: number;
  readonly channels: number;
  readonly data: Uint8Array;
}

function pcmOf(wav: Uint8Array): Pcm | undefined {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (wav.length < 12 || view.getUint32(4, true) !== wav.length - 8) return;
  let fmt: DataView | undefined;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = new TextDecoder().decode(wav.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size;
    if (end > wav.length) return;
    if (id === "fmt ") fmt = new DataView(wav.buffer, wav.byteOffset + at + 8);
    if (id === "data") {
      if (fmt === undefined || end + (size & 1) !== wav.length) return;
      if (fmt.getUint16(0, true) !== 1 || fmt.getUint16(14, true) !== 16) {
        return;
      }
      const data = wav.subarray(at + 8, end);
      const rate = fmt.getUint32(4, true);
      return { rate, channels: fmt.getUint16(2, true), data };
    }
    at = end + (size & 1);
  }
  return undefined;
}

// `wav` with the head a body writes as it starts to stream a recording,
// whose length it does not know yet: 0xFFFFFFFF for RIFF and `data`.
function streamedHead(wav: Uint8Array): Uint8Array {
  const out = wav.slice();
  const view = new DataView(out.buffer);
  view.setUint32(4, 0xffffffff, true);
  for (let at = 12; at + 8 <= out.length;) {
    const id = new TextDecoder().decode(out.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    if (id === "data") {
      view.setUint32(at + 4, 0xffffffff, true);
      return out;
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("not a WAV file");
}

// What whisper-cli is given for a recording core2's microphone streamed,
// whose head states 0xFFFFFFFF for sizes it did not know yet: WAV stating
// its true sizes, the samples unchanged. Checked on the file, so it holds
// with no whisper model.
export async function streamedHeard(fixture: string): Promise<void> {
  const recorded = new Uint8Array(await readFile(fixture));
  const streamed = streamedHead(recorded);
  const given = pcmOf(await wellFormedWav(streamed));
  const samples = pcmOf(recorded)?.data;
  check(
    pcmOf(streamed) === undefined &&
      given?.rate === VOICE.sampleRate &&
      given.channels === 1 &&
      samples !== undefined &&
      Buffer.compare(given.data, samples) === 0,
    `a recording streamed with its sizes unknown is given to whisper as ${String(VOICE.sampleRate)} Hz mono PCM WAV stating them, its ${String((samples?.length ?? 0) / 2)} samples unchanged`,
  );
}

export function soundOf(wav: Uint8Array): Sound {
  const found = chunks(wav);
  const fmt = found.get("fmt ");
  const data = found.get("data");
  if (!fmt || !data) throw new Error("not a WAV file");
  if (fmt.getUint16(0, true) === 0x11) {
    const align = fmt.getUint16(12, true);
    const whole = Math.floor(data.byteLength / align);
    const rest = data.byteLength - whole * align;
    const perBlock = 1 + (align - 4) * 2;
    const tail = rest >= 4 ? 1 + (rest - 4) * 2 : 0;
    return { samples: whole * perBlock + tail, rms: Number.NaN };
  }
  const samples = data.byteLength / 2;
  let energy = 0;
  for (let i = 0; i < samples; i++) energy += data.getInt16(i * 2, true) ** 2;
  return { samples, rms: samples === 0 ? 0 : Math.sqrt(energy / samples) };
}

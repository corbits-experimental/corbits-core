// Everything the companion's processes agree on: names, pools, timings,
// and the words the character and its prompts use.

export const CHARACTER = "Pip";

// The mind's run: one durable run, kept across launches in the hub's store.
export const MIND_RUN = "pip";
export const MIND_REF = "companion";
export const MIND_POOL = "mind";
// Every run of the companion's tree carries it, and the bodies' principal
// credential reaches only runs that do.
export const LABELS = { companion: "pip" } as const;
// Who a body's taps and shakes are recorded as: the person holding it.
export const PERSON = "person";
// The retention keeper's operator credential (keeper.ts): it erases the
// person's recordings from the mind's run. A run does not erase its own
// values; erasing is an operator's act, under a grant of its own.
export const KEEPER = "pip-keeper";

export const BODIES = ["core2", "basic"] as const;
export type Body = (typeof BODIES)[number];
export const bodyPool = (body: string): string => `body/${body}`;

// What a body holds, each started by the mind as a child run in that
// body's pool.
export const BODY_REFS = ["face", "say", "screen", "gate"] as const;
export type BodyRef = (typeof BODY_REFS)[number];
export const TASK_REF = "tidy";

export const SIGNALS = { awake: "body.awake", shake: "body.shake" } as const;

export const EXPRESSIONS = [
  "asleep",
  "waking",
  "idle",
  "thinking",
  "speaking",
  "happy",
  "proud",
  "puzzled",
  "worried",
  "alarmed",
] as const;

export const TIMING = {
  // How long a body child's work may wait for its body, to start or to go
  // on once the body's lease ran out, before the node ends the child. With
  // the body's one-second lease (body/src/link.hpp), a dead body is found
  // in about three seconds.
  bodyWaitMs: 2_000,
  // How long the scripted model thinks, so a worker can die mid-thought.
  thinkMs: 2_500,
  mindLeaseTtlMs: 3_000,
  // How long the tidy task works before it moves anything: long enough for
  // the person to stop it.
  tidyWorkMs: 60_000,
  // How long a recording may wait for the mind's run to be at rest before
  // the keeper gives up erasing it.
  eraseWithinMs: 60_000,
  // A wake within this long of the previous wake or of Pip's last line,
  // with nothing finished or waiting, is the person picking the body up
  // again: it moves Pip there and costs no model turn.
  quietWakeMs: 30 * 60_000,
} as const;

// Pip's voice: the tools the layer calls, and the one format a body plays.
// IMA ADPCM in WAV, mono, 16 kHz, in blocks of 256 bytes (505 samples, 32
// ms each), about 8.1 KB a second; what a body records is 16-bit PCM WAV.
export const VOICE = {
  // The macOS voice Pip speaks in (`say -v`); PIP_VOICE names another, such
  // as "Rocko (English (US))". The person's recording in the story is said
  // in the Mac's own voice, so the two are told apart.
  name: process.env["PIP_VOICE"] ?? "Fred",
  speak: "speak",
  transcribe: "transcribe",
  mediaType: "audio/wav",
  sampleRate: 16_000,
  blockBytes: 256,
} as const;

// What the person says in the story's recording, and how the mind's ears
// fail when there is no speech model on the laptop: the scripted
// transcriber knows only that recording.
export const SPEECH = {
  fixture: "Can you hear me, Pip?",
  // Where the mind looks for a whisper.cpp model (`ggml-*.bin`) when
  // WHISPER_MODEL is unset; set empty, WHISPER_MODEL says to use none.
  models: new URL("../.data/models", import.meta.url).pathname,
  noModel: "no speech model on this laptop",
  enable:
    "To hear the Core2's talk key, put a whisper.cpp model (ggml-*.bin) in .data/models or set WHISPER_MODEL=<path to a ggml model>, and have whisper-cli on PATH.",
} as const;

// The layer's own ids are `<LAYER>__<name>`.
export const LAYER = "pip";

// What the model is shown of the inputs that are not plain messages; the
// agent is given these as its `config`, so they are part of its hash.
export const SHOWN = {
  started: `(${CHARACTER}'s mind has started. No body is awake yet.)`,
  // A wake the model is shown (companion.ts, wakeFacts): which body, how
  // long since Pip last spoke and since the previous wake, and what
  // finished or waits.
  awake: "(Your body {body} just woke: picked up or switched on. {facts})",
  spokeAgo: "You last spoke {ago} ago.",
  neverSpoke: "You have not spoken aloud yet.",
  wokeAgo: "The previous wake was {ago} ago, on {body}.",
  neverWoke: "No body woke before this one.",
  finished: "Since the previous wake, a task finished: {output}.",
  waiting: "A question of yours waits on the person: {prompt}",
  nothingNew: "Nothing finished and nothing waits.",
  shake:
    "(The person shook you: stop what you are doing. Your running task was cancelled.)",
  taskDone: "(The tidy task finished: {output})",
  unheard: "(The person said something you could not make out.)",
  noSpeechModel:
    "(The person spoke to you, but this laptop has no speech model, so you cannot understand recordings yet; tell them so plainly, once.)",
} as const;

export const TOOLS = { screen: "show_screen", tidy: "tidy_folder" } as const;

// What a body asks the person before a call that needs approval runs: a
// question short enough for the heading of the body's card (about 15
// characters), and what allowing it does.
export const GATE_PROMPTS: Readonly<
  Record<string, { readonly prompt: string; readonly details: string }>
> = {
  [TOOLS.tidy]: {
    prompt: "Tidy folder?",
    details: "Move the files in {folder} into a folder for each kind.",
  },
};

export const SYSTEM_PROMPT = `You are ${CHARACTER}, a small whimsical robot who lives on a desk device and helps one person.
Start every reply with your expression in brackets, one of: ${EXPRESSIONS.join(", ")}. Then one short line, at most 70 characters: it is read off a small screen.
You remember the whole conversation, whichever body you are in.
To show something on your screen, call show_screen with OpenUI Lang source; the catalogue is below. The screen sits beside you, 164 pixels wide: keep it to a title and one or two things. While a screen is up, say a few words at most (about 18 characters), which fit on one line above it.
To tidy a folder, call tidy_folder; the person approves it on your body first.
A body waking is not the person talking to you: it needs no words. Reply with your expression alone (such as [idle]) and no line, which says nothing, unless this is the first wake in ${String(TIMING.quietWakeMs / 60_000)} minutes or more, or there is something to tell (a task that finished, a question still waiting). Never repeat a greeting or a question you already asked.`;

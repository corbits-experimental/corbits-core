// What the layer reads of its own voice calls (voice.ts): a call's
// arguments and result as the run recorded them, the sound `speak` made,
// and a recording a person's message holds.
import type {
  Attachment,
  BlobDescriptor,
  Cause,
  Event,
} from "@corbits-experimental/core-protocol";

// A `speak` call's arguments: the sentence, the face to say it with, the
// sentences after it, and how many turns the conversation held once the
// line was in it, so a later turn (the person spoke, or shook the body)
// leaves the rest unsaid.
export interface Speaking {
  readonly text: string;
  readonly expression: string;
  readonly rest: readonly string[];
  readonly heard: number;
}

export type Outcome = Extract<Cause, { type: "outcome" }>;

// A tool call's result as its outcome records it, when it ran.
export function resultOf(
  cause: Outcome,
): { content?: unknown; isError?: boolean } | undefined {
  const { result } = cause.event.data as {
    result: {
      ok: boolean;
      output?: { result?: { content?: unknown; isError?: boolean } };
    };
  };
  return result.ok ? result.output?.result : undefined;
}

export function argumentsOf(cause: Outcome): Record<string, unknown> {
  const input = cause.intent.data.input as {
    call?: { arguments?: Record<string, unknown> };
  };
  return input.call?.arguments ?? {};
}

// The sound `speak` made: the audio block's bytes in the run.
export function soundOf(cause: Outcome): BlobDescriptor | undefined {
  const out = resultOf(cause);
  if (!out || out.isError || !Array.isArray(out.content)) return undefined;
  const block = (out.content as { type?: string; source?: unknown }[]).find(
    (b) => b.type === "audio",
  );
  const source = block?.source as
    (BlobDescriptor & { kind?: string }) | undefined;
  if (source?.kind !== "blob") return undefined;
  const { blob, mediaType, size } = source;
  return { blob, mediaType, size };
}

// A recording the person made on a body: a message from them that holds
// sound, which the layer hears before the agent does.
export function recordingOf(event: Event): Attachment | undefined {
  if (event.kind !== "input.message") return undefined;
  return event.data.message.attachments?.find((a) =>
    a.mediaType.startsWith("audio/"),
  );
}

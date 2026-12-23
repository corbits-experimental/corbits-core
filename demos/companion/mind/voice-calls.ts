// What the layer reads of a tools call it made or watched (voice.ts,
// show_screen): the call as its intent records it, the result as its
// outcome does, the sound `speak` made, and a recording a person's message
// holds.
import { type } from "arktype";
import {
  BlobDescriptor,
  type Attachment,
  type Cause,
  type Event,
  type ToolCall,
  type ToolResult,
} from "@corbits-experimental/core-protocol";

// A `speak` call's arguments: the sentence, the face to say it with, the
// sentences after it, and how many turns the conversation held once the
// line was in it, so a later turn (the person spoke, or shook the body)
// leaves the rest unsaid.
export const Speaking = type({
  text: "string",
  expression: "string",
  rest: "string[]",
  heard: "number",
});
export type Speaking = typeof Speaking.infer;

// A `transcribe` call's arguments: the recording's bytes in the run.
export const Transcribing = type({ recording: BlobDescriptor });

// A tools call that was answered: its result only when it ran.
export interface Answered {
  readonly event: Event;
  readonly call: ToolCall;
  readonly result?: ToolResult;
}

export function answeredCall(cause: Cause): Answered | undefined {
  if (cause.type !== "outcome") return undefined;
  const { event, intent } = cause;
  if (event.kind !== "outcome.tools.run") return undefined;
  if (intent.kind !== "intent.tools.run") return undefined;
  const { call } = intent.data.input;
  const { result } = event.data;
  return {
    event,
    call,
    ...(result.ok ? { result: result.output.result } : {}),
  };
}

// The sound `speak` made: the audio block's bytes in the run.
export function soundOf({ result }: Answered): BlobDescriptor | undefined {
  if (!result || result.isError || !Array.isArray(result.content)) {
    return undefined;
  }
  for (const block of result.content) {
    if (block.type !== "audio" || block.source.kind !== "blob") continue;
    const { blob, mediaType, size } = block.source;
    return { blob, mediaType, size };
  }
  return undefined;
}

// A recording the person made on a body: a message from them that holds
// sound, which the layer hears before the agent does.
export function recordingOf(event: Event): Attachment | undefined {
  if (event.kind !== "input.message") return undefined;
  return event.data.message.attachments?.find((a) =>
    a.mediaType.startsWith("audio/"),
  );
}

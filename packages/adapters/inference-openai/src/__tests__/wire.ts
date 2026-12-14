// The Chat Completions answers the suite replays, read from the provider's
// recorded transcripts (the conformance corpus's providers/openai), and an
// injected fetch that replays them.

import type { PortInput } from "@corbits-experimental/core-protocol";
import {
  readVectors,
  replayFetch,
  respondText,
  type Replayed,
} from "@corbits-experimental/core-protocol/conformance";

type Json = Record<string, unknown>;

export const KEY = "sk-proj-test-secret-key";

export const request: PortInput<"inference", "complete"> = {
  source: { sourceId: "openai", model: "gpt-4o" },
  turns: [
    {
      role: "user",
      content: [{ type: "text", text: "Hi" }],
      at: "1970-01-01T00:00:00.000Z",
    },
  ],
  tools: [],
};

interface Transcript {
  readonly exchange: readonly { readonly respond: unknown }[];
}

// The provider's first answer in the transcript `id` of the stream file.
function recorded(id: string): string {
  const rows = readVectors<Transcript, unknown>(
    "providers/openai/stream.jsonl",
  );
  const respond = rows.find((row) => row.id === id)?.given.exchange[0];
  if (respond === undefined) throw new Error(`no transcript ${id}`);
  return respondText(respond.respond);
}

export const TEXT_REPLY = recorded("base-url-and-text-reply");
export const TOOL_REPLY = recorded("one-tool-call-whole");

// The provider's answer replayed, as it gives it only to a request that
// carries the key.
export function replay(wire: string | ((body: Json) => string)): Replayed {
  return replayFetch(wire, { requires: { authorization: `Bearer ${KEY}` } });
}

import {
  readAll,
  type BlobDescriptor,
  type BytesReader,
  type ContentBlock,
  type Turn,
} from "@corbits-experimental/core-protocol";

// Each blob a call's turns name as media, by name, as base64: a provider
// takes media inline in its request body, so the adapter reads the bytes
// at call time.
export type MediaData = ReadonlyMap<string, string>;

function mediaIn(block: ContentBlock): BlobDescriptor[] {
  if (block.type === "tool_result") return block.content.flatMap(mediaIn);
  if (block.type !== "image" && block.type !== "document") return [];
  return block.source.kind === "blob" ? [block.source] : [];
}

// Read once each, however many turns name a blob. A blob the run no longer
// holds rejects with `BytesAbsent`, which fails the call with code
// "absent".
export async function mediaData(
  turns: readonly Turn[],
  bytes: BytesReader,
  signal?: AbortSignal,
): Promise<MediaData> {
  const named = new Map<string, BlobDescriptor>();
  for (const block of turns.flatMap((turn) => turn.content)) {
    for (const media of mediaIn(block)) named.set(media.blob, media);
  }
  const read = [...named].map(async ([blob, media]) => {
    const stream = await bytes.open(media, undefined, signal);
    return [blob, (await readAll(stream)).toBase64()] as const;
  });
  return new Map(await Promise.all(read));
}

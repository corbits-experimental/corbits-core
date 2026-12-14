import type { ByteStream } from "../ports/blobs.ts";

// A put whose bytes run past the most one blob holds (`maxBlobBytes`).
export class BlobTooLargeError extends Error {
  constructor(readonly max: number) {
    super(`a blob is at most ${String(max)} bytes, and this put sent more`);
    this.name = "BlobTooLargeError";
  }
}

// `bytes`, erroring with `BlobTooLargeError` once more than `max` came: how
// a node bounds a put that states no size, so no store need know the
// maximum, and the store keeps nothing of it.
export function capped(bytes: ByteStream, max: number): ByteStream {
  let got = 0;
  return bytes.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        got += chunk.length;
        if (got > max) throw new BlobTooLargeError(max);
        controller.enqueue(chunk);
      },
    }),
  );
}

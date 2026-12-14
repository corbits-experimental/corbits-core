import type { ByteStream } from "../ports/blobs.ts";

// A bytes call or answer carries its head, a value in the
// call's codec, then the blob's raw bytes. On HTTP both ride one body, and
// this header says how many of its first bytes are the head.
export const HEAD_LENGTH = "corbits-head-length";

// `head`, then every byte of `rest`.
export function prefixed(head: Uint8Array, rest: ByteStream): ByteStream {
  const reader = rest.getReader();
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      if (!sent) {
        sent = true;
        if (head.length > 0) {
          controller.enqueue(head);
          return;
        }
      }
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

// The first `length` bytes of `stream`, and a stream of the rest, which is
// read only as its reader asks.
export async function headOff(
  stream: ByteStream,
  length: number,
): Promise<{ head: Uint8Array; rest: ByteStream }> {
  const reader = stream.getReader();
  const head = new Uint8Array(length);
  let left: Uint8Array | undefined;
  // One read at a time until the head is whole; what the last read holds
  // past it is the first of the rest.
  const fill = async (at: number): Promise<void> => {
    if (at >= length) return;
    const { done, value } = await reader.read();
    if (done) {
      throw new Error(`the body ended inside its ${String(length)}-byte head`);
    }
    const take = Math.min(length - at, value.length);
    head.set(value.subarray(0, take), at);
    if (take < value.length) left = value.subarray(take);
    await fill(at + take);
  };
  await fill(0);
  const rest = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      if (left !== undefined) {
        controller.enqueue(left);
        left = undefined;
        return;
      }
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { head, rest };
}

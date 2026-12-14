// The lines of a UTF-8 byte stream, without their newlines, as they
// complete; a last line without a newline is not yielded.
export async function* streamLines(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    const parts = (pending + decoder.decode(chunk, { stream: true })).split(
      "\n",
    );
    pending = parts.pop() ?? "";
    yield* parts;
  }
}

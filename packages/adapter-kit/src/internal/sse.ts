// Server-Sent Events: the `data:` payloads of a response body, in order.
// `event:` lines, comments and blank separators are skipped; a `[DONE]`
// sentinel is yielded like any payload, for the caller to end on.

function* payloads(lines: readonly string[]): Generator<string> {
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("data:")) {
      yield line.slice(line.startsWith("data: ") ? 6 : 5);
    }
  }
}

// Aborting `signal` errors the iteration, even on a stalled body; stopping
// early cancels the body, which releases the connection.
export async function* sseData(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  // The decoder holds a UTF-8 sequence split across reads.
  const decoder = new TextDecoderStream() as TransformStream<
    Uint8Array,
    string
  >;
  let pending = "";
  for await (const chunk of body.pipeThrough(decoder, { signal })) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop() ?? "";
    yield* payloads(lines);
  }
  yield* payloads([pending]);
}

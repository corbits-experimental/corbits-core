// The server-sent event streams a hub conversation holds open: each frame
// as `{id, event, data}`, comment lines skipped, read as many at a time as a
// step asks for.

export interface SseFrame {
  readonly id?: string;
  readonly event?: string;
  readonly data: unknown;
}

export interface Frames {
  // Up to `count` frames, fewer only when the stream ended first, and
  // whether it has.
  read(count: number): Promise<{ frames: SseFrame[]; ended: boolean }>;
  close(): void;
}

function frameOf(part: string): SseFrame {
  const field = (name: string): string | undefined =>
    part
      .split("\n")
      .find((line) => line.startsWith(`${name}: `))
      ?.slice(name.length + 2);
  const [id, event, data] = [field("id"), field("event"), field("data")];
  return {
    ...(id === undefined ? {} : { id }),
    ...(event === undefined ? {} : { event }),
    data: data === undefined ? null : (JSON.parse(data) as unknown),
  };
}

export function framesOf(
  body: ReadableStream<Uint8Array>,
  leave: () => void,
): Frames {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const held: SseFrame[] = [];
  let ended = false;
  const fill = async (count: number): Promise<void> => {
    if (held.length >= count || ended) return;
    const { value, done } = await reader.read();
    ended = done;
    buffered += decoder.decode(value, { stream: !done });
    const parts = buffered.split("\n\n");
    buffered = parts.pop() ?? "";
    held.push(
      ...parts
        .filter((part) => !part.startsWith(":"))
        .map((part) => frameOf(part)),
    );
    return fill(count);
  };
  return {
    read: async (count) => {
      await fill(count);
      const frames = held.splice(0, count);
      return { frames, ended: ended && held.length === 0 };
    },
    close: leave,
  };
}

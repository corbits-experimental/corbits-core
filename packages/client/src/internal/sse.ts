import { HubError } from "./hub-error.ts";

// Opens a stream, `lastId` sent as `Last-Event-ID` when given.
export type Open = (
  lastId: string | undefined,
  signal?: AbortSignal,
) => Promise<Response>;

// One server-sent event: the hub writes `id`, `event` and one line of JSON.
export interface Frame {
  readonly id?: string;
  readonly event: string;
  readonly data: string;
}

function parse(block: string): Frame | undefined {
  let id: string | undefined;
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === 0) continue;
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /u, "");
    if (field === "id") id = value;
    else if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0) return undefined;
  return { ...(id === undefined ? {} : { id }), event, data: data.join("\n") };
}

async function* framesOf(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Frame> {
  const decoder = new TextDecoderStream() as TransformStream<
    Uint8Array,
    string
  >;
  let pending = "";
  const text = body.pipeThrough(decoder, signal ? { signal } : {});
  for await (const chunk of text) {
    const blocks = (pending + chunk).split("\n\n");
    pending = blocks.pop() ?? "";
    for (const block of blocks) {
      const frame = parse(block);
      if (frame) yield frame;
    }
  }
}

const FIRST_RETRY_MS = 250;
const LAST_RETRY_MS = 4_000;

// A refusal no retry fixes: the hub answered 4xx.
const final = (error: unknown): boolean =>
  error instanceof HubError && error.status < 500;

// Resolves after `ms`, or as soon as `signal` aborts, at once if it has.
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  });
}

// What the connections so far delivered: the last id, which the next one
// resumes after, and whether the current one delivered any frame.
interface Seen {
  lastId?: string | undefined;
  any: boolean;
}

// One connection's frames, and whether it ended cleanly or failed in a way
// a retry may fix.
async function* attempt(
  open: Open,
  seen: Seen,
  signal?: AbortSignal,
): AsyncGenerator<Frame, "ended" | "failed"> {
  try {
    const response = await open(seen.lastId, signal);
    if (response.body === null) return "ended";
    for await (const frame of framesOf(response.body, signal)) {
      seen.lastId = frame.id ?? seen.lastId;
      seen.any = true;
      yield frame;
    }
    return "ended";
  } catch (error) {
    if (!signal?.aborted && final(error)) throw error;
    return "failed";
  }
}

// Whether a stream that ended cleanly is over; a hub that cannot say (it
// is down or restarting) is asked again after the next connection.
async function over(
  done: () => boolean | Promise<boolean>,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    return await done();
  } catch (error) {
    if (!signal?.aborted && final(error)) throw error;
    return false;
  }
}

// One connection and what follows it: whether to open another, after the
// pause a retry waits.
async function* connection(
  open: Open,
  done: () => boolean | Promise<boolean>,
  at: { seen: Seen; wait: number },
  signal?: AbortSignal,
): AsyncGenerator<Frame, boolean> {
  const how = yield* attempt(open, at.seen, signal);
  if (signal?.aborted) return false;
  if (how === "ended" && (await over(done, signal))) return false;
  if (at.seen.any) at.wait = FIRST_RETRY_MS;
  await pause(at.wait, signal);
  return !signal?.aborted;
}

// The frames of a stream, opened again after the last id it delivered when
// the connection fails or ends before `done` says it is over: through a
// hub restart, a proxy's timeout, a dropped network. Ends on `signal`;
// throws a 4xx. The wait before a retry doubles while connections deliver
// nothing.
export async function* reconnecting(
  open: Open,
  done: () => boolean | Promise<boolean>,
  signal?: AbortSignal,
): AsyncGenerator<Frame> {
  const at = { seen: { any: false } as Seen, wait: FIRST_RETRY_MS };
  for (let again = true; again;) {
    at.seen.any = false;
    again = yield* connection(open, done, at, signal);
    at.wait = Math.min(at.wait * 2, LAST_RETRY_MS);
  }
}

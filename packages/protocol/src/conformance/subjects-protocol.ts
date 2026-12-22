import {
  checkCommands,
  directorRegistry,
  FORMAT,
  jsonRef,
  listingBytes,
  MAX_BLOB_BYTES,
  MAX_DEPTH,
  MAX_EVENT_BYTES,
  moduleSchema,
  OPERATIONS,
  parseEvent,
  problemOf,
  failureOf,
  SPILL_OVER_BYTES,
  textRef,
  tooLarge,
  VIEW_NAMES,
  type Command,
  type Director,
  type Failure,
  type Problem,
} from "../index.ts";
import { nameRefusal, patternRefusal, wordPatternRefusal } from "../index.ts";
import { fillEvents } from "../internal/blobs/spill.ts";
import { classifyKind } from "../internal/modules/kinds.ts";
import { routeOf } from "../internal/ports/operations.ts";
import { HEAD_LENGTH, headOff, prefixed } from "../internal/transport/bytes.ts";
import { endpointRefusal } from "../internal/transport/endpoint.ts";
import type { NameGiven } from "./fixtures.ts";
import { MODULES, type Held } from "./subjects-modules.ts";

// The reference's answer to each pure subject over what the protocol fixes
// beside its shapes: its constants, how a refusal crosses HTTP, the size an
// event is held to, how a stored event is filled, and what a list of
// commands or a set of directors is refused for.

type Subject = (given: never) => unknown;

const plain = (value: unknown): unknown =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);

// `protocol.constants`: every number and list the protocol names.
const constants = (): unknown => ({
  format: FORMAT,
  maxDepth: MAX_DEPTH,
  maxEventBytes: MAX_EVENT_BYTES,
  maxBlobBytes: MAX_BLOB_BYTES,
  spillOverBytes: SPILL_OVER_BYTES,
  viewNames: VIEW_NAMES,
  headLength: HEAD_LENGTH,
});

// `value.too-large`: an event's size against the limit, its string at
// `pad.path` (keys apart by `/`) made `pad.chars` characters long, so a row
// need not hold the characters. `over` and `room` as `tooLarge` takes them.
interface SizeGiven {
  readonly event: Record<string, unknown>;
  readonly pad?: { readonly path: string; readonly chars: number };
  readonly over?: number;
  readonly room?: number;
}

function padded(
  value: unknown,
  keys: readonly string[],
  text: string,
): unknown {
  const [key, ...rest] = keys;
  if (key === undefined) return text;
  if (Array.isArray(value)) {
    return value.with(Number(key), padded(value[Number(key)], rest, text));
  }
  const held = value as Record<string, unknown>;
  return { ...held, [key]: padded(held[key], rest, text) };
}

function size({ event, pad, over, room }: SizeGiven): unknown {
  const whole =
    pad === undefined
      ? event
      : padded(event, pad.path.split("/").slice(1), "x".repeat(pad.chars));
  const why = tooLarge(whole as never, over, room);
  return why === undefined ? "fits" : { tooLarge: why };
}

// `reading.fill`: stored events filled from the blobs held, each its stored
// form as hex by name; `{ threw: true }` when one does not hash to its name.
interface FillGiven {
  readonly events: readonly Record<string, unknown>[];
  readonly blobs: Readonly<Record<string, string>>;
}

async function fill({ events, blobs }: FillGiven): Promise<unknown> {
  const get = ({ blob }: { readonly blob: string }) => {
    const stored = blobs[blob];
    if (stored === undefined) return Promise.resolve();
    const bytes = Uint8Array.fromHex(stored);
    const answered = { size: bytes.length, bytes: new Blob([bytes]).stream() };
    return Promise.resolve(answered);
  };
  try {
    return plain(
      await fillEvents({ get } as never, "run-1", events as never[]),
    );
  } catch {
    return { threw: true };
  }
}

// `http.bytes`: a head and the bytes after it as one body, as hex, and the
// two read apart again whatever the chunks the body came in.
async function framed(given: {
  readonly head: string;
  readonly bytes: string;
  readonly chunk: number;
}): Promise<unknown> {
  const head = Uint8Array.fromHex(given.head);
  const rest = new Blob([Uint8Array.fromHex(given.bytes)]).stream();
  const body = await new Response(prefixed(head, rest)).bytes();
  const pieces = Array.from(
    { length: Math.ceil(body.length / given.chunk) },
    (_, i) => body.slice(i * given.chunk, (i + 1) * given.chunk),
  );
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: (controller) => {
      for (const piece of pieces) controller.enqueue(piece);
      controller.close();
    },
  });
  const read = await headOff(stream, head.length);
  return {
    body: body.toHex(),
    head: read.head.toHex(),
    rest: (await new Response(read.rest).bytes()).toHex(),
  };
}

// `director.commands`: why a list of commands is refused of a director that
// carries `modules`, or `accepted`.
const commands = (given: {
  readonly commands: readonly Command[];
  readonly modules?: readonly Held[];
}): unknown => {
  const modules = (given.modules ?? []).map((name) => MODULES[name]);
  const why = checkCommands(given.commands, { modules } as unknown as Director);
  return why === undefined ? "accepted" : { why };
};

// `director.registry`: the director a registry of `directors` and
// `previous` gives for each of `asks`, by its hash; `{ threw: true }` for
// directors no registry takes. A director names those it carries.
interface DirectorGiven {
  readonly ref: string;
  readonly hash: string;
  readonly directors?: readonly DirectorGiven[];
}

async function registry(given: {
  readonly directors: readonly DirectorGiven[];
  readonly previous?: readonly DirectorGiven[];
  readonly asks: readonly { readonly ref: string; readonly hash?: string }[];
}): Promise<unknown> {
  try {
    const resolve = directorRegistry(
      given.directors as unknown as Director[],
      (given.previous ?? []) as unknown as Director[],
    );
    const found = given.asks.map(({ ref, hash }) => resolve(ref, hash));
    return (await Promise.all(found)).map((director) => director?.hash ?? null);
  } catch {
    return { threw: true };
  }
}

const REFUSALS = {
  name: nameRefusal,
  pattern: patternRefusal,
  "word pattern": wordPatternRefusal,
} as const;

export const PROTOCOL_SUBJECTS: Readonly<Record<string, Subject>> = {
  "protocol.constants": constants,
  "protocol.operations": () =>
    Object.entries(OPERATIONS).map(([operation, how]) =>
      Object.assign({ operation }, how),
    ),
  "protocol.route": (given: { operation: string }) =>
    routeOf(given.operation as never),
  "value.too-large": size,
  "reading.fill": fill,
  "http.bytes": framed,
  "http.problem": (given: { failure: Failure }) => problemOf(given.failure),
  "http.failure": (given: { status: number; problem: Problem }) =>
    failureOf(given.status, given.problem),
  // The events' `blobs` with every descriptor each holds listed.
  "blobs.listed": (given: { event: never }) => listingBytes(given.event),
  "event.kind": (given: { kind: string }) => classifyKind(given.kind),
  // Why a value is no event, in the implementation's words.
  "event.issues": (given: unknown) => {
    const parsed = parseEvent(given);
    return parsed.ok ? [] : parsed.issues;
  },
  "name.message": ({ grammar, value }: NameGiven) =>
    plain(REFUSALS[grammar](value)?.message),
  "transport.endpoint-message": (given: { endpoint: string }) =>
    plain(endpointRefusal(given.endpoint)?.message),
  "value.ref-of": (given: { text: string } | { json: unknown }) =>
    "text" in given ? textRef(given.text) : jsonRef(given.json),
  "module.schema": (given: { module: Held }) =>
    plain(moduleSchema(MODULES[given.module])),
  "director.commands": commands,
  "director.registry": registry,
};

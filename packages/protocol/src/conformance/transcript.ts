import { BytesAbsent, bytesReader } from "../internal/blobs/bytes.ts";
import type { PortContext } from "../internal/ports/driven.ts";
import { replayFetch } from "./cases/replay.ts";
import { match } from "./match.ts";

// A provider transcript: one
// port call, the requests an adapter of that provider must send for it, the
// answers the provider gives, and what the port must answer. Any language's
// adapter for the provider replays the same file. This is the reference
// replay: it plays the provider's side, notes every way the adapter's
// requests, media reads or deltas differ from the transcript, and gives the
// port's answer for the matching rule to judge.

type Json = unknown;
type JsonObject = Record<string, Json>;

// A fetch as every HTTP adapter takes one (the kit's `Fetch`).
export type TranscriptFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

// What the adapter under replay is built with: the replayed provider, the
// transcript's adapter options (secrets filled in) and where its deltas go.
export interface TranscriptWiring {
  readonly fetch: TranscriptFetch;
  readonly options: JsonObject;
  readonly onDelta: (delta: Json, context: PortContext) => void;
}

type PortCall = (
  input: Json,
  context: PortContext,
  signal: AbortSignal,
) => unknown;

interface Respond {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Json;
  readonly text?: string;
  readonly sse?: readonly { readonly event?: string; readonly data: Json }[];
  readonly drop?: boolean;
  readonly network?: string;
}

interface Exchange {
  readonly expectRequest?: JsonObject;
  readonly respond: Respond;
}

interface World {
  readonly adapter?: JsonObject;
  readonly held?: Readonly<Record<string, { readonly base64: string }>>;
  readonly principal?: string;
  readonly call: { readonly op: string; readonly input: Json };
  readonly exchange: readonly Exchange[];
  readonly expectReads?: readonly string[];
  readonly expectDeltas?: readonly Json[];
}

const isObject = (v: Json): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Every `{{name}}` in a string of `value` replaced by the secret minted for
// `name`, so no file ever holds a key.
function filled(value: Json, secrets: ReadonlyMap<string, string>): Json {
  if (typeof value === "string") {
    return value.replaceAll(/\{\{([a-z-]+)\}\}/gu, (_, name: string) => {
      const secret = secrets.get(name);
      if (secret === undefined) throw new Error(`no secret ${name}`);
      return secret;
    });
  }
  if (Array.isArray(value)) return value.map((item) => filled(item, secrets));
  if (!isObject(value)) return value;
  const entries = Object.entries(value).map(([k, v]) => [
    k,
    filled(v, secrets),
  ]);
  return Object.fromEntries(entries) as JsonObject;
}

// A provider's event stream as it is written on the wire.
function sseText(events: NonNullable<Respond["sse"]>): string {
  return events
    .map(({ event, data }) => {
      const line = typeof data === "string" ? data : JSON.stringify(data);
      return `${event === undefined ? "" : `event: ${event}\n`}data: ${line}\n\n`;
    })
    .join("");
}

function wireOf(respond: Respond): { text: string; type: string } {
  if (respond.sse !== undefined) {
    return { text: sseText(respond.sse), type: "text/event-stream" };
  }
  if (respond.text !== undefined)
    return { text: respond.text, type: "text/plain" };
  if (respond.body === undefined) return { text: "", type: "text/plain" };
  return { text: JSON.stringify(respond.body), type: "application/json" };
}

// The body a transcript's `respond` sends, as text: how an adapter's own
// tests replay a recorded answer without writing its wire again.
export const respondText = (respond: unknown): string =>
  wireOf(respond as Respond).text;

// The provider's answer, its body in 7-byte pieces (replayFetch) so events
// and UTF-8 sequences straddle reads.
function answered(url: string, respond: Respond): Promise<Response> {
  if (respond.network !== undefined) {
    return Promise.reject(new TypeError(respond.network));
  }
  const { text, type } = wireOf(respond);
  const replayed = replayFetch(text, {
    status: respond.status ?? 200,
    headers: respond.headers ?? { "content-type": type },
    dropAfter: respond.drop === true,
  });
  return replayed.fetch(url, { body: "null" });
}

function bodyOf(init: RequestInit): Json {
  if (typeof init.body !== "string") return init.body ?? null;
  try {
    return JSON.parse(init.body) as Json;
  } catch {
    return init.body;
  }
}

// The ways one request differs from what the transcript expects of it.
function requestProblems(
  n: number,
  expected: JsonObject,
  sent: JsonObject,
): string[] {
  const subset = { matching: "subset" } as const;
  const parts = [
    ["method", { matching: "exact" } as const],
    ["url", { matching: "exact" } as const],
    ["headers", subset],
    ["body", subset],
  ] as const;
  return parts.flatMap(([part, how]) => {
    if (!(part in expected)) return [];
    const miss = match(expected[part], sent[part], how);
    if (miss === undefined) return [];
    const at = `${part}${miss.at}`;
    return [
      `request ${String(n)} at ${at} ${miss.why}: sent ${JSON.stringify(miss.actual)}`,
    ];
  });
}

// The replayed provider: answers each request with the next exchange's
// `respond`, noting where the request is not the one the transcript expects.
function provider(exchange: readonly Exchange[], problems: string[]) {
  let next = 0;
  const fetch: TranscriptFetch = (url, init = {}) => {
    const n = next;
    next += 1;
    const step = exchange[n];
    if (step === undefined) {
      problems.push(
        `request ${String(n)} to ${url}, which the transcript does not make`,
      );
      return Promise.reject(new TypeError("no such exchange"));
    }
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const sent = {
      method: init.method ?? "GET",
      url,
      headers,
      body: bodyOf(init),
    };
    problems.push(...requestProblems(n, step.expectRequest ?? {}, sent));
    return answered(url, step.respond);
  };
  const unsent = (): string[] =>
    next < exchange.length ? [`request ${String(next)} was never sent`] : [];
  return { fetch, unsent };
}

// The run's context: it holds the bytes `held` names, records each read, and
// every other read is absent.
function contextOf(world: World, reads: string[]): PortContext {
  const runId = "run-transcript";
  const held = world.held ?? {};
  const blobs = {
    get: ({ blob }: { blob: string }) => {
      reads.push(blob);
      const bytes = held[blob];
      if (bytes === undefined) throw new BytesAbsent(runId, blob);
      const data = Uint8Array.fromBase64(bytes.base64);
      return Promise.resolve({
        size: data.length,
        bytes: new Blob([data]).stream(),
      });
    },
  };
  return {
    runId,
    intentId: "intent-transcript",
    directorRef: "d",
    bytes: bytesReader(blobs as never, runId),
    ...(world.principal === undefined ? {} : { principal: world.principal }),
  };
}

// A port's result as the corpus writes an answer: the output, or a Failure
// as its code (matched alone) beside the rest of it but its message, which
// is never compared.
export function portAnswer(result: Json): Json {
  const plain = JSON.parse(JSON.stringify(result)) as JsonObject;
  if (plain["ok"] === true) return plain["output"];
  const { code, message: _message, ...rest } = plain["error"] as JsonObject;
  return { refused: { code }, ...rest };
}

function listProblems(what: string, expected: Json, got: Json): string[] {
  if (expected === undefined) return [];
  const miss = match(expected, got, { matching: "exact" });
  if (miss === undefined) return [];
  return [`${what} at ${miss.at || "/"} ${miss.why}: ${JSON.stringify(got)}`];
}

// Replays `given` against the adapter `make` builds and answers what its
// port answered, or `{ harness: [...] }` naming each way it strayed from the
// transcript: a request not as expected, one missing or extra, a media read
// or a delta not as expected, a secret quoted in the answer.
export async function replayTranscript(
  given: Json,
  make: (wiring: TranscriptWiring) => object,
): Promise<Json> {
  const secrets = new Map<string, string>();
  for (const name of (given as { secrets?: string[] }).secrets ?? []) {
    secrets.set(name, `secret-${name}-${crypto.randomUUID()}`);
  }
  const world = filled(given, secrets) as World;
  const problems: string[] = [];
  const reads: string[] = [];
  const deltas: Json[] = [];
  const context = contextOf(world, reads);
  let resolved = false;
  const onDelta = (delta: Json, at: PortContext): void => {
    if (at !== context) problems.push("a delta came with another context");
    if (resolved) problems.push("a delta came after the call resolved");
    deltas.push(delta);
  };
  const { fetch, unsent } = provider(world.exchange, problems);
  const port = make({ fetch, options: world.adapter ?? {}, onDelta });
  const op = (port as Record<string, PortCall>)[world.call.op];
  if (op === undefined) return { harness: [`no op ${world.call.op}`] };
  const result = await op.call(
    port,
    world.call.input,
    context,
    new AbortController().signal,
  );
  resolved = true;
  const answer = portAnswer(result);
  const quoted = [...secrets].filter(([, v]) =>
    JSON.stringify(answer).includes(v),
  );
  problems.push(
    ...unsent(),
    ...listProblems("reads", world.expectReads, reads),
    ...listProblems("deltas", world.expectDeltas, deltas),
    ...quoted.map(([name]) => `the answer quotes the secret ${name}`),
  );
  return problems.length === 0 ? answer : { harness: problems };
}

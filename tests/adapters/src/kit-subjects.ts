import {
  createInferenceRouted,
  fetchJson,
  retryAfterMs,
  sseData,
  toolNameCodec,
} from "@corbits-experimental/core-adapter-kit";
import type { Inference } from "@corbits-experimental/core-protocol";
import {
  portAnswer,
  replayTranscript,
  type SubjectJudge,
  type TranscriptWiring,
} from "@corbits-experimental/core-protocol/conformance";

// The adapter kit's subjects (adapters/kit-*.jsonl): helpers every adapter
// built on the kit shares, so their rows pin what those adapters do on the
// wire. The kit is not protocol: an adapter that does not use it answers
// its own port's rows instead.

interface SseGiven {
  readonly text: string;
  readonly piece: number;
}

// The data payloads of `text` read `piece` bytes at a time.
async function ssePayloads({ text, piece }: SseGiven): Promise<string[]> {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += piece) {
        controller.enqueue(bytes.slice(i, i + piece));
      }
      controller.close();
    },
  });
  const out: string[] = [];
  for await (const data of sseData(body, new AbortController().signal)) {
    out.push(data);
  }
  return out;
}

type ToolNameGiven =
  | { readonly max: number; readonly encode: string }
  | { readonly max: number; readonly decode: string };

// A Fault from the codec is its Failure, as the adapter's call fails.
function toolName(given: ToolNameGiven): unknown {
  const codec = toolNameCodec(given.max);
  if ("decode" in given) return codec.decode(given.decode);
  try {
    return codec.encode(given.encode);
  } catch (error) {
    const { reason } = error as { reason?: unknown };
    if (reason === undefined) throw error;
    return portAnswer({ ok: false, error: reason });
  }
}

interface RetryAfterGiven {
  readonly header: string | null;
  readonly now?: number;
}

const retryAfter = ({ header, now }: RetryAfterGiven): number | null =>
  retryAfterMs(header, now) ?? null;

// One JSON call (`fetchJson`) to a service named "acme" whose URL and
// authorization carry the token, as a transcript of one exchange.
const jsonCall = (wiring: TranscriptWiring): object => ({
  call: (_input: unknown, _context: unknown, signal: AbortSignal) =>
    fetchJson(
      {
        service: "acme",
        fetch: wiring.fetch,
        url: `https://acme.invalid/v1?token=${String(wiring.options["token"])}`,
        init: { headers: { authorization: String(wiring.options["token"]) } },
        ...(wiring.options["codes"] === undefined
          ? {}
          : { codes: wiring.options["codes"] as Record<number, string> }),
      },
      signal,
    ),
});

interface RoutedGiven {
  readonly adapters: readonly string[];
  readonly fallback?: string;
  readonly source: { readonly sourceId: string; readonly model?: string };
}

// An adapter whose reply says its own name and the model it was asked for.
const saying = (name: string): Inference => ({
  complete: ({ source }) =>
    Promise.resolve({
      ok: true,
      output: {
        turn: {
          role: "assistant",
          content: [{ type: "text", text: `${name} ${source.model ?? ""}` }],
          at: "2026-01-01T00:00:00.000Z",
        },
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          thinking: 0,
        },
        stopReason: "end",
      },
    }),
});

// Which of a node's inference adapters answers a request for `source`.
async function routed(given: RoutedGiven): Promise<unknown> {
  const { adapters, fallback, source } = given;
  const port = createInferenceRouted({
    adapters: Object.fromEntries(adapters.map((name) => [name, saying(name)])),
    ...(fallback === undefined ? {} : { fallback: saying(fallback) }),
  });
  const context = {
    runId: "run-1",
    intentId: "i1",
    directorRef: "p",
    bytes: { open: () => Promise.reject(new Error("no bytes")) },
  };
  const result = await port.complete(
    { source, turns: [], tools: [] },
    context,
    new AbortController().signal,
  );
  if (!result.ok) return portAnswer(result);
  const [said] = result.output.turn.content;
  return { answered: said?.type === "text" ? said.text : "" };
}

export const KIT_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "kit.sse-data": ssePayloads,
  "kit.tool-name": toolName,
  "kit.retry-after": retryAfter,
  "kit.inference-routed": routed,
  "kit.fetch-json": (given: unknown) => replayTranscript(given, jsonCall),
};

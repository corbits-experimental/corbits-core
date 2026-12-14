// A `fetch` that replays a provider's streamed answer, for the tests of an
// adapter that calls a model over HTTP.

type Json = Record<string, unknown>;

export interface ReplayOptions {
  readonly status?: number;
  // The response's headers; an event stream's content type when absent.
  readonly headers?: Readonly<Record<string, string>>;
  // Request headers the provider insists on, such as its key: a request
  // without each one is answered 401, as the provider would.
  readonly requires?: Readonly<Record<string, string>>;
  // Errors the body after the bytes, as a dropped connection does.
  readonly dropAfter?: boolean;
  // Leaves the body open after the bytes, as a stalled provider does.
  readonly hang?: boolean;
}

export interface Replayed {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  // Each request's JSON body and URL, in order.
  readonly bodies: Json[];
  readonly urls: string[];
}

// Replays `wire` in 7-byte chunks, so events and UTF-8 sequences straddle
// reads, and records each request. `wire` may depend on the request's body,
// as a real provider's answer does.
export function replayFetch(
  wire: string | ((body: Json) => string),
  options: ReplayOptions = {},
): Replayed {
  const bodies: Json[] = [];
  const urls: string[] = [];
  const fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    urls.push(url);
    const sent = JSON.parse(String(init.body)) as Json;
    bodies.push(sent);
    const given = new Headers(init.headers);
    const refused = Object.entries(options.requires ?? {}).some(
      ([name, value]) => given.get(name) !== value,
    );
    if (refused) {
      return Promise.resolve(new Response("unauthorized", { status: 401 }));
    }
    const answer = typeof wire === "string" ? wire : wire(sent);
    const bytes = new TextEncoder().encode(answer);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) {
          controller.enqueue(bytes.slice(i, i + 7));
        }
        if (options.dropAfter === true) {
          controller.error(new TypeError("socket connection was closed"));
        } else if (options.hang !== true) controller.close();
      },
    });
    const headers = options.headers ?? { "content-type": "text/event-stream" };
    const status = options.status ?? 200;
    return Promise.resolve(new Response(body, { status, headers }));
  };
  return { fetch, bodies, urls };
}

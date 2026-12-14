import {
  abortable,
  createClientTransportHttp,
  type TransportOptions,
} from "@corbits-experimental/core-protocol";

// The one injected-fetch shape for every adapter that calls out over HTTP;
// the global fetch is one, and so is any shim of it. Adapters pass a URL
// string, so an in-process shim is `(url, init) => app.fetch(new
// Request(url, init))`.
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// The server's endpoint, an http: or https: one, held to the transport
// rule, and the token sent as a bearer token and never put
// in an error message, which may end up in a log.
export interface HttpCallerOptions extends TransportOptions {
  readonly token: string;
}

// POSTs `body` as JSON to `path` and resolves to the parsed answer, or to
// undefined for a 204.
export type HttpCall = (
  path: string,
  body: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

// What the hub answers when the call it was making rejected because the
// request went away.
const CLIENT_CLOSED = 499;

function abortError(): Error {
  return new DOMException("the call was aborted", "AbortError");
}

// One POST of JSON to a route of a server that is no node's binding, such
// as the hub's operator API, over the HTTP transport's connection rule. A
// non-2xx status throws, and an abort, here or at the server, rejects with
// an AbortError. An endpoint the rule refuses throws here, before any
// request.
export function httpCaller(options: HttpCallerOptions): HttpCall {
  const { base, fetch: send } = createClientTransportHttp(options);
  return (path, body, signal) =>
    abortable(signal, async () => {
      const route = path.replace(/^\/+/u, "");
      const response = await send(`${base}/${route}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
      if (response.status === CLIENT_CLOSED) throw abortError();
      if (!response.ok) {
        throw new Error(`${route} answered ${String(response.status)}`);
      }
      // A 204, or an accepted input's 202, answers with no body.
      const text = await response.text();
      return text === "" ? undefined : (JSON.parse(text) as unknown);
    });
}

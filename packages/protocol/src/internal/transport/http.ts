import { routeOf, type ExecutorOperation } from "../ports/operations.ts";
import { HEAD_LENGTH, headOff, prefixed } from "./bytes.ts";
import { endpointRefusal, loopback, parseEndpoint } from "./endpoint.ts";
import type { ClientTransport, TransportOptions } from "./transport.ts";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// The HTTP transport's client: also what the operator API's client sends
// its requests with, so both hold to one rule.
export interface ClientTransportHttp extends ClientTransport {
  // The endpoint without its trailing slashes; each route is appended.
  readonly base: string;
  // A fetch carrying `ca` and `pin` to TLS, following no redirect.
  readonly fetch: Fetch;
}

// What Bun and Node take as fetch's `tls`: the CAs to trust, and a check
// of the server's certificate after the chain was validated.
export interface Tls {
  readonly ca?: string;
  readonly checkServerIdentity?: (
    host: string,
    cert: { readonly raw: Uint8Array },
  ) => Error | undefined;
}

// The certificate check for `pin`: the host must still be one the
// certificate names, since a check given to TLS replaces its own, and the
// key must be the pinned one. Loaded at the first call, so a client with
// no pin loads no TLS module.
export async function pinCheck(
  pin: string,
): Promise<Tls["checkServerIdentity"]> {
  const [{ checkServerIdentity }, { createHash, X509Certificate }] =
    await Promise.all([import("node:tls"), import("node:crypto")]);
  return (host, cert) => {
    const named = checkServerIdentity(
      host,
      cert as Parameters<typeof checkServerIdentity>[1],
    );
    if (named !== undefined) return named;
    const spki = new X509Certificate(cert.raw).publicKey.export({
      type: "spki",
      format: "der",
    });
    const held = `sha256/${createHash("sha256").update(spki).digest("base64")}`;
    return held === pin
      ? undefined
      : new Error(`the server's key is not the one pinned (${pin})`);
  };
}

// The endpoint checked when the client is made, so a client wired wrongly
// never sends a request; throws the refusal's message.
export function checkedEndpoint(options: TransportOptions): string {
  const refusal = endpointRefusal(options.endpoint, options);
  if (refusal !== undefined) throw new Error(refusal.message);
  return options.endpoint.replace(/\/+$/u, "");
}

// The fetch every request goes out with. No request follows a redirect:
// one would carry its body, and maybe the credential, to an origin the
// rule never judged, and take that origin's answer as the node's. A
// loopback endpoint is dialed directly, never through a proxy the
// environment names, which would read the token in clear.
function sender(options: TransportOptions, direct: boolean): Fetch {
  const { ca, pin } = options;
  const given: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  // Bun's fetch takes `proxy: false` as no proxy.
  const route = direct ? { proxy: false } : {};
  let checked: Promise<Tls["checkServerIdentity"]> | undefined;
  return async (url, init) => {
    checked ??= pin === undefined ? undefined : pinCheck(pin);
    const check = await checked;
    const tls: Tls = {
      ...(ca === undefined ? {} : { ca }),
      ...(check === undefined ? {} : { checkServerIdentity: check }),
    };
    const sent: RequestInit & { tls?: Tls; proxy?: boolean } = {
      ...init,
      ...route,
      ...(ca === undefined && check === undefined ? {} : { tls }),
      redirect: "error",
    };
    return given(url, sent);
  };
}

// One POST per call to the operation's route, the codec's
// media type as its content type, the token as a bearer token. A call or
// answer with bytes carries its head then its bytes as one body, streamed,
// `corbits-head-length` saying where the head ends.
export function createClientTransportHttp(
  options: TransportOptions,
): ClientTransportHttp {
  const base = checkedEndpoint(options);
  const { scheme, host } = parseEndpoint(base) ?? { scheme: "", host: "" };
  if (scheme !== "http" && scheme !== "https") {
    throw new Error(
      `the HTTP transport dials http: and https:, and the endpoint is ${scheme}:`,
    );
  }
  const send = sender(options, loopback(host));
  return {
    base,
    fetch: send,
    call: async ({ operation, mediaType, body, bytes }, token, signal) => {
      const route = routeOf(operation as ExecutorOperation);
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        "content-type": mediaType,
      };
      if (bytes !== undefined) headers[HEAD_LENGTH] = String(body.length);
      const response = await send(`${base}${route}`, {
        method: "POST",
        headers,
        body: bytes === undefined ? body : prefixed(body, bytes),
        ...(bytes === undefined ? {} : { duplex: "half" }),
        ...(signal === undefined ? {} : { signal }),
      } as RequestInit);
      const type = response.headers.get("content-type")?.split(";")[0];
      const length = response.headers.get(HEAD_LENGTH);
      if (length !== null && response.body !== null && type !== undefined) {
        const { head, rest } = await headOff(response.body, Number(length));
        return {
          status: response.status,
          mediaType: type,
          body: head,
          bytes: rest,
        };
      }
      const answer = new Uint8Array(await response.arrayBuffer());
      return {
        status: response.status,
        ...(answer.length === 0 || type === undefined
          ? {}
          : { mediaType: type, body: answer }),
      };
    },
    [Symbol.asyncDispose]: () => Promise.resolve(),
  };
}

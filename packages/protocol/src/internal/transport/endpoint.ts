// Where a client may send its credential. The node cannot see TLS a proxy terminated in front of it,
// so the client, which knows where it sends the token, holds the rule. The
// rule is a grammar over the endpoint's ASCII text, judged as written:
// nothing is normalised, so the string judged is the string dialed, and
// every spelling it admits as loopback is read alike by every parser.

export const SCHEMES = ["https", "wss", "http", "ws"] as const;
export type Scheme = (typeof SCHEMES)[number];

// The schemes whose hop is TLS, and so take `ca` and `pin`.
const TLS: ReadonlySet<string> = new Set(["https", "wss"]);

// Why a client may not send a credential to an endpoint: the first reason
// that applies, in this order. Only `not-loopback` is lifted by
// `insecure`. The reason is protocol (conformance/transport/endpoints.jsonl);
// the message is this implementation's own.
export type EndpointReason =
  "userinfo" | "not-an-endpoint" | "scheme" | "tls-option" | "not-loopback";

export interface EndpointRefusal {
  readonly reason: EndpointReason;
  readonly message: string;
}

export interface EndpointOptions {
  readonly insecure?: boolean | undefined;
  readonly ca?: string | undefined;
  readonly pin?: string | undefined;
}

// An endpoint the grammar admits, in its parts.
export interface Endpoint {
  readonly scheme: string;
  readonly host: string;
  readonly port?: number;
  // From the `/` on, or empty.
  readonly path: string;
}

const SCHEME = /^[a-z][a-z0-9+.-]*$/u;
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;
const OCTET = /^(?:0|[1-9][0-9]{0,2})$/u;
const PORT = /^[1-9][0-9]{0,4}$/u;
// Printable ASCII but space, `?`, `#` and `\`.
const PATH = /^\/[!-"$-/0->@-[\]-~]*$/u;
const HEX_GROUP = /^[0-9a-f]{1,4}$/u;
export const PIN = /^sha256\/[A-Za-z0-9+/]{43}=$/u;

function ipv4(host: string): boolean {
  const octets = host.split(".");
  return (
    octets.length === 4 &&
    octets.every((o) => OCTET.test(o) && Number(o) <= 255)
  );
}

// `[` hex groups `]`: eight groups, or fewer with one `::`; no embedded
// IPv4 and no zone.
function ipv6(host: string): boolean {
  if (!host.startsWith("[") || !host.endsWith("]")) return false;
  const inner = host.slice(1, -1);
  const halves = inner.split("::");
  if (halves.length > 2) return false;
  const groups = halves.map((half) => (half === "" ? [] : half.split(":")));
  if (!groups.every((g) => g.every((group) => HEX_GROUP.test(group)))) {
    return false;
  }
  const count = groups.reduce((n, g) => n + g.length, 0);
  return halves.length === 2 ? count <= 7 : count === 8;
}

function hostname(host: string): boolean {
  if (host.startsWith("[")) return ipv6(host);
  const labels = host.split(".");
  if (!labels.every((label) => LABEL.test(label))) return false;
  // A last label that begins with a digit is an address, written in full.
  return /^[0-9]/u.test(labels.at(-1) ?? "") ? ipv4(host) : true;
}

// The endpoint's parts, or undefined when the grammar refuses it:
// `scheme "://" host [":" port] ["/" path]`.
export function parseEndpoint(endpoint: string): Endpoint | undefined {
  const at = endpoint.indexOf("://");
  if (at === -1) return undefined;
  const scheme = endpoint.slice(0, at);
  const rest = endpoint.slice(at + 3);
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? "" : rest.slice(slash);
  const colon = authority.lastIndexOf(":");
  const bracketed = authority.lastIndexOf("]");
  const ported = colon !== -1 && colon > bracketed;
  const host = ported ? authority.slice(0, colon) : authority;
  const port = ported ? authority.slice(colon + 1) : undefined;
  const fits =
    SCHEME.test(scheme) &&
    hostname(host) &&
    (port === undefined || (PORT.test(port) && Number(port) <= 65_535)) &&
    (path === "" || PATH.test(path));
  if (!fits) return undefined;
  return {
    scheme,
    host,
    ...(port === undefined ? {} : { port: Number(port) }),
    path,
  };
}

// The loopback interface, decided on the string: `localhost` exactly, an
// address whose first octet is 127, or `[::1]` exactly.
export function loopback(host: string): boolean {
  return (
    host === "localhost" ||
    host === "[::1]" ||
    (ipv4(host) && host.startsWith("127."))
  );
}

const refusal = (reason: EndpointReason, message: string): EndpointRefusal => ({
  reason,
  message,
});

// Why a client may not send a credential to `endpoint`, or undefined. No
// message repeats an endpoint that may carry a user name or password.
export function endpointRefusal(
  endpoint: string,
  options: EndpointOptions = {},
): EndpointRefusal | undefined {
  const at = endpoint.indexOf("://");
  const authority =
    at === -1 ? "" : (endpoint.slice(at + 3).split("/")[0] ?? "");
  if (authority.includes("@")) {
    return refusal(
      "userinfo",
      "the endpoint carries a user name or password: give the credential as the token, never in the endpoint",
    );
  }
  const parsed = parseEndpoint(endpoint);
  if (parsed === undefined) {
    return refusal(
      "not-an-endpoint",
      "the endpoint is not scheme://host[:port][/path] in lower case: give one such as https://hub.example or http://localhost:8080",
    );
  }
  const { scheme, host } = parsed;
  if (!(SCHEMES as readonly string[]).includes(scheme)) {
    return refusal(
      "scheme",
      `the scheme ${scheme} is not one of ${SCHEMES.join(", ")}`,
    );
  }
  const tls = tlsOptionRefusal(scheme, options);
  if (tls !== undefined) return refusal("tls-option", tls);
  if (TLS.has(scheme) || options.insecure === true || loopback(host)) {
    return undefined;
  }
  return refusal(
    "not-loopback",
    `${endpoint} is not loopback: use ${scheme === "ws" ? "wss" : "https"}, or pass insecure: true`,
  );
}

function tlsOptionRefusal(
  scheme: string,
  { ca, pin }: EndpointOptions,
): string | undefined {
  if (!TLS.has(scheme) && (ca !== undefined || pin !== undefined)) {
    return `ca and pin check a TLS certificate, and ${scheme} has none: use ${scheme === "ws" ? "wss" : "https"}`;
  }
  if (pin !== undefined && !PIN.test(pin)) {
    return `pin ${pin} is not sha256/<base64>: give the base64 SHA-256 of the server certificate's SubjectPublicKeyInfo`;
  }
  if (ca !== undefined && !ca.includes("-----BEGIN CERTIFICATE-----")) {
    return "ca is not a PEM certificate: give the CA's PEM text";
  }
  return undefined;
}

// RFC 6750's `b64token`: what an `Authorization: Bearer` header may carry.
const B64TOKEN = /^[A-Za-z0-9._~+/-]+=*$/u;

// Whether `token` may be sent and taken as a bearer token. One outside the
// charset would be cut, re-encoded or refused by whatever header, frame or
// proxy carries it, each in its own way, so both ends refuse it first.
export function isBearerToken(token: string): boolean {
  return B64TOKEN.test(token);
}

// The token as a client may send it; one it may not throws a message that
// never shows it. An empty one is none: a client whose own `fetch` carries
// another credential gives it.
export function checkedToken(token: string): string {
  if (token === "" || isBearerToken(token)) return token;
  throw new Error(
    "the token is not a bearer token: it holds letters, digits and -._~+/, then any =, and at least one before them",
  );
}

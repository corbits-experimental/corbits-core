import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type {
  CertificateGiven,
  HandshakeGiven,
} from "../conformance/fixtures.ts";
import { readVectors } from "../conformance/vectors.ts";
import { jsonCodec } from "../internal/codec/json.ts";
import { decodeFrame, encodeFrame } from "../internal/transport/frames.ts";
import { createClientTransportHttp } from "../internal/transport/http.ts";
import type { ClientTransport } from "../internal/transport/transport.ts";
import { createClientTransportWebSocket } from "../internal/transport/websocket.ts";

const CANARY = "canary-credential-7f3a";

// transport/handshakes.jsonl: certificates made with openssl, so the rows
// run where it is installed.
const openssl = Bun.which("openssl");
const dir = mkdtempSync(`${tmpdir()}/transport-`);
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(...args: string[]): void {
  const done = Bun.spawnSync(["openssl", ...args], { cwd: dir });
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
}

interface Pem {
  readonly cert: string;
  readonly key: string;
}

function authority(name: string): Pem {
  run(
    "ecparam",
    "-name",
    "prime256v1",
    "-genkey",
    "-noout",
    "-out",
    `${name}.key`,
  );
  run(
    "req",
    "-x509",
    "-new",
    "-key",
    `${name}.key`,
    "-out",
    `${name}.pem`,
    "-days",
    "1",
    "-subj",
    `/CN=${name}`,
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  );
  return {
    cert: readFileSync(`${dir}/${name}.pem`, "utf8"),
    key: readFileSync(`${dir}/${name}.key`, "utf8"),
  };
}

function leaf(name: string, by: string, host: string): Pem {
  run(
    "ecparam",
    "-name",
    "prime256v1",
    "-genkey",
    "-noout",
    "-out",
    `${name}.key`,
  );
  run(
    "req",
    "-new",
    "-key",
    `${name}.key`,
    "-out",
    `${name}.csr`,
    "-subj",
    `/CN=${host}`,
  );
  writeFileSync(`${dir}/${name}.ext`, `subjectAltName=DNS:${host}\n`);
  run(
    "x509",
    "-req",
    "-in",
    `${name}.csr`,
    "-CA",
    `${by}.pem`,
    "-CAkey",
    `${by}.key`,
    "-CAcreateserial",
    "-out",
    `${name}.pem`,
    "-days",
    "1",
    "-extfile",
    `${name}.ext`,
  );
  return {
    cert: readFileSync(`${dir}/${name}.pem`, "utf8"),
    key: readFileSync(`${dir}/${name}.key`, "utf8"),
  };
}

async function pinOf({ cert }: Pem): Promise<string> {
  const { createHash, X509Certificate } = await import("node:crypto");
  const spki = new X509Certificate(cert).publicKey.export({
    type: "spki",
    format: "der",
  });
  return `sha256/${createHash("sha256").update(spki).digest("base64")}`;
}

// A TLS peer that records each credential it is presented: an
// Authorization header over HTTPS, a call frame's token over WSS.
function peer(
  scheme: HandshakeGiven["scheme"],
  tls: Pem,
  seen: string[],
  port: number | undefined = 0,
  redirect?: string,
) {
  return Bun.serve<undefined>({
    port,
    hostname: "localhost",
    tls,
    fetch: (request, server) => {
      if (redirect !== undefined) {
        return Response.redirect(redirect, 307);
      }
      if (scheme === "wss") {
        return server.upgrade(request, { data: undefined })
          ? undefined
          : new Response(null, { status: 426 });
      }
      seen.push(request.headers.get("authorization") ?? "");
      return Response.json(0);
    },
    websocket: {
      message: (socket, data) => {
        const frame = decodeFrame(new Uint8Array(data as Buffer));
        if (frame.type !== "call") return;
        seen.push(`Bearer ${frame.token}`);
        const body = jsonCodec.encode(0);
        socket.send(
          encodeFrame({
            type: "answer",
            id: frame.id,
            status: 200,
            mediaType: jsonCodec.mediaType,
            body,
          }),
        );
      },
    },
  });
}

// The certificates the rows name, each minted once, by issuer and host.
const minted = new Map<string, Pem>();
function certificate({ issuer, host }: CertificateGiven): Pem {
  const name = `${issuer}-${host}`;
  const held = minted.get(name) ?? leaf(name, issuer, host);
  minted.set(name, held);
  return held;
}

function client(
  ca: Pem,
  scheme: HandshakeGiven["scheme"],
  port: number | undefined,
  pin: string,
): ClientTransport {
  const options = {
    endpoint: `${scheme}://localhost:${String(port)}`,
    ca: ca.cert,
    pin,
  };
  return scheme === "https"
    ? createClientTransportHttp(options)
    : createClientTransportWebSocket(options);
}

// Whether the call was answered; a failed handshake or a redirect rejects.
async function call(transport: ClientTransport): Promise<boolean> {
  try {
    const answer = await transport.call(
      {
        operation: "log-store.head",
        mediaType: jsonCodec.mediaType,
        body: jsonCodec.encode({ runId: "r" }),
      },
      CANARY,
    );
    return answer.status === 200;
  } catch {
    return false;
  }
}

const verdict = (seen: readonly string[]) =>
  seen.includes(`Bearer ${CANARY}`) ? "sent" : "withheld";

// The canary sent to a peer that redirects: does the target see it?
async function redirected(ca: Pem, given: HandshakeGiven, to: Pem) {
  const seen: string[] = [];
  const target = peer(given.scheme, to, seen);
  const http = given.scheme === "wss" ? "https" : given.scheme;
  const where = `${http}://localhost:${String(target.port)}/`;
  const first = peer(given.scheme, certificate(given.peer), [], 0, where);
  const pin = await pinOf(certificate(given.pin));
  await using transport = client(ca, given.scheme, first.port, pin);
  await call(transport);
  await first.stop(true);
  await target.stop(true);
  return verdict(seen);
}

// A peer answers, then another takes its port: does the reconnect send it
// the canary?
async function reconnected(ca: Pem, given: HandshakeGiven, then: Pem) {
  const seen: string[] = [];
  const before = peer(given.scheme, certificate(given.peer), []);
  const { port } = before;
  const pin = await pinOf(certificate(given.pin));
  await using transport = client(ca, given.scheme, port, pin);
  expect(await call(transport)).toBe(true);
  await before.stop(true);
  const after = peer(given.scheme, then, seen, port);
  await call(transport);
  await after.stop(true);
  return verdict(seen);
}

// Whether the peer the row describes is presented the canary.
async function handshake(ca: Pem, given: HandshakeGiven) {
  if (given.redirect) return redirected(ca, given, certificate(given.redirect));
  if (given.then) return reconnected(ca, given, certificate(given.then));
  const seen: string[] = [];
  const server = peer(given.scheme, certificate(given.peer), seen);
  const pin = await pinOf(certificate(given.pin));
  await using transport = client(ca, given.scheme, server.port, pin);
  const answered = await call(transport);
  await server.stop(true);
  if ((verdict(seen) === "sent") !== answered) {
    throw new Error("the call's outcome and what the peer saw disagree");
  }
  return verdict(seen);
}

describe.if(openssl !== null)("transport/handshakes.jsonl", () => {
  const ca = authority("ca");
  authority("rogue");
  const rows = readVectors<HandshakeGiven, "sent" | "withheld">(
    "transport/handshakes.jsonl",
  );
  for (const { name, given, answer } of rows) {
    test(name, async () => {
      // A plain word: the matching rule's exact match is equality.
      expect<unknown>(await handshake(ca, given)).toEqual(answer);
    });
  }
});

import { describe, expect, test } from "bun:test";
import { connect } from "node:tls";
import type { HandshakeGiven } from "../conformance/fixtures.ts";
import {
  authority,
  certificate,
  oldPeer,
  openssl,
  pinOf,
  type Pem,
} from "./tls-peers.ts";
import { readVectors } from "../conformance/vectors.ts";
import { jsonCodec } from "../internal/codec/json.ts";
import { decodeFrame, encodeFrame } from "../internal/transport/frames.ts";
import { createClientTransportHttp } from "../internal/transport/http.ts";
import type { ClientTransport } from "../internal/transport/transport.ts";
import { createClientTransportWebSocket } from "../internal/transport/websocket.ts";

const CANARY = "canary-credential-7f3a";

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

async function outdated(ca: Pem, given: HandshakeGiven) {
  const seen: string[] = [];
  const { server, port } = await oldPeer(certificate(given.peer), seen);
  const pin = await pinOf(certificate(given.pin));
  await using transport = client(ca, given.scheme, port, pin);
  expect(await call(transport)).toBe(false);
  server.close();
  return verdict(seen);
}

// Whether the peer the row describes is presented the canary.
async function handshake(ca: Pem, given: HandshakeGiven) {
  if (given.peerTls) return outdated(ca, given);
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
  // Without this the rows above would pass over a peer that answers nobody.
  test("the TLS 1.1 peer answers a client that takes TLS 1.1", async () => {
    const tls = certificate({ issuer: "ca", host: "localhost" });
    const { server, port } = await oldPeer(tls, []);
    const socket = connect({
      port,
      host: "localhost",
      ca: ca.cert,
      minVersion: "TLSv1",
      maxVersion: "TLSv1.1",
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", resolve);
      socket.once("error", reject);
    });
    expect(socket.getProtocol()).toBe("TLSv1.1");
    socket.destroy();
    server.close();
  });
  for (const { name, given, answer } of rows) {
    test(name, async () => {
      // A plain word: the matching rule's exact match is equality.
      expect<unknown>(await handshake(ca, given)).toEqual(answer);
    });
  }
});

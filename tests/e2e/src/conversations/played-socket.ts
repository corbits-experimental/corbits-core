// The played hub (played-hub.ts) over the WebSocket binding, reading and
// writing its frames itself (rule `wire.ws.frames`), so what a client sends
// is judged by the bytes and not by the client's own reader.

import { createHash } from "node:crypto";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { Queue } from "./calls.ts";
import {
  Heard,
  type PlayedHub,
  type Reply,
  type Script,
} from "./played-hub.ts";

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

interface CallFrame {
  readonly id: number;
  readonly operation: string;
  readonly token: string;
  readonly body: unknown;
}

// 0x01 id:u32 op-length:u8 op type-length:u8 type token-length:u16 token body
function readCall(frame: Uint8Array): CallFrame | undefined {
  if (frame[0] !== 1) return undefined;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.length);
  const opEnd = 6 + view.getUint8(5);
  const typeEnd = opEnd + 1 + view.getUint8(opEnd);
  const tokenEnd = typeEnd + 2 + view.getUint16(typeEnd);
  const body = text(frame.subarray(tokenEnd));
  return {
    id: view.getUint32(1),
    operation: text(frame.subarray(6, opEnd)),
    token: text(frame.subarray(typeEnd + 2, tokenEnd)),
    body: body === "" ? null : JSON.parse(body),
  };
}

// 0x02 id:u32 status:u16 type-length:u8 type body
function writeAnswer(id: number, { status = 200, body = null }: Reply): Buffer {
  const head = Buffer.alloc(8);
  const type = Buffer.from("application/json");
  head.writeUInt8(2, 0);
  head.writeUInt32BE(id, 1);
  head.writeUInt16BE(status, 5);
  head.writeUInt8(type.length, 7);
  return Buffer.concat([head, type, Buffer.from(JSON.stringify(body))]);
}

// The masked binary message at the start of `held`, and what follows it.
function readMessage(
  held: Buffer,
): { op: number; data: Buffer; rest: Buffer } | undefined {
  if (held.length < 2) return undefined;
  const short = (held[1] ?? 0) & 0x7f;
  const wide = short === 126 ? 2 : short === 127 ? 8 : 0;
  const start = 2 + wide + 4;
  if (held.length < start) return undefined;
  const size =
    wide === 0
      ? short
      : wide === 2
        ? held.readUInt16BE(2)
        : Number(held.readBigUInt64BE(2));
  if (held.length < start + size) return undefined;
  const mask = held.subarray(start - 4, start);
  const data = Buffer.from(
    held.subarray(start, start + size).map((b, i) => b ^ (mask[i % 4] ?? 0)),
  );
  return {
    op: (held[0] ?? 0) & 0x0f,
    data,
    rest: held.subarray(start + size),
  };
}

const BINARY = 2;
const CLOSE = 8;

function writeMessage(op: number, data: Uint8Array): Buffer {
  const head = Buffer.alloc(data.length < 126 ? 2 : 4);
  head.writeUInt8(0x80 | op, 0);
  if (data.length < 126) head.writeUInt8(data.length, 1);
  else {
    head.writeUInt8(126, 1);
    head.writeUInt16BE(data.length, 2);
  }
  return Buffer.concat([head, data]);
}

// The answer to a client's opening handshake (RFC 6455).
function welcome(request: string): string {
  const key = /^sec-websocket-key: *(\S+)/imu.exec(request)?.[1] ?? "";
  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
}

// One client's connection, spoken by hand so that the hub knows when the
// client has answered its close, which Bun's own server does not tell.
function speak(
  socket: Socket,
  connection: number,
  heard: Heard,
  hungUp: Queue<void>,
): void {
  let held: Buffer = Buffer.alloc(0);
  let open = false;
  const end = (): void =>
    void socket.write(writeMessage(CLOSE, Buffer.from([3, 232])));
  const take = (data: Buffer): void => {
    const call = readCall(data);
    if (call === undefined) return;
    const { id, ...said } = call;
    const reply = heard.next({ ...said, connection });
    if (reply === undefined) return;
    if (reply.closes !== "unanswered") {
      socket.write(writeMessage(BINARY, writeAnswer(id, reply)));
    }
    if (reply.closes !== undefined) end();
  };
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    if (!open) {
      const at = held.indexOf("\r\n\r\n");
      if (at < 0) return;
      socket.write(welcome(held.subarray(0, at).toString()));
      held = held.subarray(at + 4);
      open = true;
    }
    for (let next = readMessage(held); next; next = readMessage(held)) {
      held = next.rest;
      if (next.op === BINARY) take(next.data);
      if (next.op !== CLOSE) continue;
      socket.end();
      hungUp.put();
    }
  });
}

export async function playSocket(script: Script): Promise<PlayedHub> {
  const heard = new Heard(script);
  const hungUp = new Queue<void>();
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    speak(socket, sockets.length, heard, hungUp);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `ws://127.0.0.1:${String(port)}`,
    heard: (count) => heard.count(count),
    hungUp: () => hungUp.take("the end of a connection"),
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      return Promise.resolve();
    },
  };
}

// JSON-RPC 2.0 over the LSP base protocol (`Content-Length` framed) on a
// pair of byte streams. Symmetric, so the test server speaks it too.

export interface Sink {
  write(chunk: Uint8Array): unknown;
  flush(): unknown;
}

type Handler = (params: unknown) => unknown;

export interface Rpc {
  request(
    method: string,
    params: unknown,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<unknown>;
  notify(method: string, params: unknown): void;
  onRequest(method: string, handler: Handler): void;
  onNotification(method: string, handler: (params: unknown) => void): void;
}

interface Message {
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

type Waiter = (response: Message) => void;
type Send = (message: Message) => void;

// Content-Length counts bytes, so frames are cut from bytes before decoding.
async function* frames(
  input: ReadableStream<Uint8Array>,
): AsyncGenerator<Message> {
  let buffer = Buffer.alloc(0);
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end = buffer.indexOf("\r\n\r\n"); end >= 0;) {
      const header = buffer.toString("utf8", 0, end);
      const length = Number(/content-length:\s*(\d+)/iu.exec(header)?.[1]);
      if (!Number.isInteger(length)) {
        throw new TypeError(`bad LSP header: ${header}`);
      }
      const start = end + 4;
      if (buffer.length < start + length) break;
      yield JSON.parse(buffer.toString("utf8", start, start + length));
      buffer = buffer.subarray(start + length);
      end = buffer.indexOf("\r\n\r\n");
    }
  }
}

function writer(output: Sink): Send {
  return (message) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    output.write(Buffer.from(`Content-Length: ${String(body.length)}\r\n\r\n`));
    output.write(body);
    output.flush();
  };
}

// Settles on the response, the timeout or the abort, whichever comes first.
function call(
  send: Send,
  pending: Map<number, Waiter>,
  message: { id: number; method: string; params: unknown },
  timeoutMs: number,
  signal: AbortSignal,
): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const settle: Waiter = (response) => {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    pending.delete(message.id);
    if (response.error === undefined) resolve(response.result);
    else reject(new Error(response.error.message));
  };
  const fail = (text: string): void => {
    settle({ error: { code: 0, message: `${message.method} ${text}` } });
  };
  const onAbort = (): void => {
    fail("aborted");
  };
  const timer = setTimeout(() => {
    fail(`timed out after ${String(timeoutMs)}ms`);
  }, timeoutMs);
  if (signal.aborted) {
    onAbort();
    return promise;
  }
  signal.addEventListener("abort", onAbort, { once: true });
  pending.set(message.id, settle);
  try {
    send(message);
  } catch (error) {
    fail(`could not be sent: ${String(error)}`);
  }
  return promise;
}

async function answer(
  send: Send,
  handler: Handler,
  { id = null, params }: Message,
): Promise<void> {
  try {
    send({ id, result: (await handler(params)) ?? null });
  } catch (error) {
    send({ id, error: { code: -32_603, message: String(error) } });
  }
}

// A client acknowledges the server requests it does not model (capability
// registration, progress tokens) rather than failing them.
const acknowledge: Handler = () => null;

export function createRpc(
  input: ReadableStream<Uint8Array>,
  output: Sink,
): Rpc {
  const send = writer(output);
  const pending = new Map<number, Waiter>();
  const requests = new Map<string, Handler>();
  const notifications = new Map<string, (params: unknown) => void>();
  let nextId = 0;
  void (async (): Promise<void> => {
    try {
      for await (const message of frames(input)) {
        if (message.method === undefined) {
          pending.get(Number(message.id))?.(message);
        } else if (message.id === undefined) {
          notifications.get(message.method)?.(message.params);
        } else {
          const handler = requests.get(message.method) ?? acknowledge;
          void answer(send, handler, message);
        }
      }
    } catch {
      // A garbled or broken stream ends the connection like a closed one.
    }
    const closed = { code: 0, message: "language server connection closed" };
    for (const settle of pending.values()) settle({ error: closed });
  })();
  return {
    request(method, params, timeoutMs, signal) {
      nextId += 1;
      const message = { id: nextId, method, params };
      return call(send, pending, message, timeoutMs, signal);
    },
    // A notification to a server that has gone is dropped; the next request
    // fails when the connection closes, and that is where a caller hears.
    notify(method, params) {
      try {
        send({ method, params });
      } catch {
        // Dropped, as above.
      }
    },
    onRequest: (method, handler) => {
      requests.set(method, handler);
    },
    onNotification: (method, handler) => {
      notifications.set(method, handler);
    },
  };
}

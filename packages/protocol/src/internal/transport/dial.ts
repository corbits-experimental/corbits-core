import { pinCheck, type Tls } from "./http.ts";
import type { TransportOptions } from "./transport.ts";

export type Held = Pick<TransportOptions, "ca" | "pin">;

// A socket dialed to `endpoint`, its TLS held to `ca` and `pin` at every
// connection, a reconnect's too, and open.
export async function dial(
  endpoint: string,
  { ca, pin }: Held,
): Promise<WebSocket> {
  const check = pin === undefined ? undefined : await pinCheck(pin);
  const tls: Tls = {
    ...(ca === undefined ? {} : { ca }),
    ...(check === undefined ? {} : { checkServerIdentity: check }),
  };
  const options: Bun.WebSocketOptions = {
    ...(ca === undefined && check === undefined ? {} : { tls }),
    perMessageDeflate: false,
  };
  const socket = new WebSocket(endpoint, options);
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => {
      resolve();
    });
    socket.addEventListener("error", () => {
      reject(new Error(`no connection to ${endpoint}`));
    });
  });
  return socket;
}

import { pinCheck, tlsWith } from "./http.ts";
import type { TransportOptions } from "./transport.ts";

export type Held = Pick<TransportOptions, "ca" | "pin">;

// A socket dialed to `endpoint`, its TLS held to `ca` and `pin` at every
// connection, a reconnect's too, and open.
export async function dial(
  endpoint: string,
  { ca, pin }: Held,
): Promise<WebSocket> {
  const check = pin === undefined ? undefined : await pinCheck(pin);
  const options: Bun.WebSocketOptions = {
    ...tlsWith(ca, check),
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

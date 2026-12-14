import {
  createHub,
  createServerTransportWebSocket,
  type Hub,
  type HubTokens,
} from "@corbits-experimental/core-hub";
import { required, type Env } from "@corbits-experimental/core-adapter-kit";
import { storesFrom } from "./stores.ts";

// `HUB_TOKENS`, the hub's credentials as `createHub` takes them, as JSON. A hub nobody may operate is a misconfiguration.
function tokensOf(env: Env): HubTokens {
  const text = required(env, "HUB_TOKENS");
  let tokens: HubTokens;
  try {
    tokens = JSON.parse(text) as HubTokens;
  } catch (error) {
    throw new Error("HUB_TOKENS must be JSON: { operator, executor? }", {
      cause: error,
    });
  }
  if (!Array.isArray(tokens.operator) || tokens.operator.length === 0) {
    throw new TypeError("HUB_TOKENS must name at least one operator");
  }
  return tokens;
}

// `WS_PORT`: the binding over WebSocket too, on every interface, as `PORT`
// serves HTTP.
function transportsOf(env: Env) {
  const port = env["WS_PORT"];
  if (!port) return [];
  if (!/^[0-9]+$/u.test(port)) throw new TypeError("WS_PORT must be a port");
  return [
    createServerTransportWebSocket({ port: Number(port), hostname: "0.0.0.0" }),
  ];
}

// The hub wired from `env` alone (README.md); it refuses to start on
// credentials it could not take. Disposing it disposes the hub, then closes
// the databases its stores opened.
export async function createHubApp(env: Env): Promise<Hub> {
  const tokens = tokensOf(env);
  const stack = new AsyncDisposableStack();
  try {
    const hub = stack.use(
      createHub({
        ports: storesFrom(env, stack),
        tokens,
        transports: transportsOf(env),
      }),
    );
    let closed: Promise<void> | undefined;
    return {
      fetch: (req) => hub.fetch(req),
      handle: hub.handle,
      connect: (token) => hub.connect(token),
      [Symbol.asyncDispose]: () => (closed ??= stack.disposeAsync()),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

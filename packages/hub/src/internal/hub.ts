import { Hono } from "hono";
import { UnsupportedFormat } from "@corbits-experimental/core-protocol";
import { authenticator } from "./auth.ts";
import { bindingHandle, bindingRoutes } from "./binding.ts";
import { blobRoutes } from "./blob-routes.ts";
import { hubContext, type Hub, type HubOptions } from "./context.ts";
import {
  admission,
  limitBody,
  limitDepth,
  noContent,
  json,
  refusal,
  Refusal,
  refused,
  type App,
} from "./http.ts";
import { portOperations, type Operations } from "./port-operations.ts";
import { runRoutes } from "./runs-routes.ts";
import { workOperations, workRoutes } from "./work.ts";

// The endpoint `connect` gives: the routes read only the path, and its
// fetch is the hub's, so no request leaves the process. Loopback, so a
// client holds it to the transport rule as it stands.
const IN_PROCESS = "http://localhost";

export function createHub(options: HubOptions): Hub {
  const closing = new AbortController();
  const callerOf = authenticator(options);
  const ctx = hubContext(options, closing.signal);
  const served: Operations = new Map();
  portOperations(ctx, served);
  workOperations(ctx, served);
  const handle = bindingHandle(ctx, callerOf, served);
  const app: App = new Hono();
  bindingRoutes(app, handle);
  app.use("*", admission(callerOf));
  blobRoutes(app, ctx);
  app.use("*", limitBody);
  app.use("*", limitDepth);
  workRoutes(app, ctx);
  runRoutes(app, ctx);
  app.notFound(() => {
    throw refusal(404, "not found");
  });
  // A port that rejected because the client went away has no one to answer;
  // a log in a format the hub does not read is its typed refusal; anything else is answered without its message, which may carry
  // details of the deployment, and told to `onError`.
  app.onError((error) => {
    if (error instanceof Refusal) return json(error.body, error.status);
    if (error.name === "AbortError") return noContent(499);
    if (error instanceof UnsupportedFormat) {
      const { status, body } = refused(error.failure);
      return json(body, status);
    }
    ctx.onError(error);
    return json(refusal(500, "internal error").body, 500);
  });
  const fetch = (input: Request | string, init?: RequestInit) =>
    Promise.resolve(
      app.fetch(typeof input === "string" ? new Request(input, init) : input),
    );
  const serving = (options.transports ?? []).map((transport) =>
    transport.serve(handle),
  );
  return {
    fetch,
    handle,
    connect: (token) => ({ endpoint: IN_PROCESS, token, fetch }),
    [Symbol.asyncDispose]: async () => {
      closing.abort();
      await Promise.all(serving.map((s) => s[Symbol.asyncDispose]()));
    },
  };
}

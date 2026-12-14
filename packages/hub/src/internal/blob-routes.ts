import {
  BlobName,
  MediaType,
  type BlobDescriptor,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";
import {
  badRequest,
  json,
  problem,
  refused,
  Refusal,
  type App,
  type Ctx,
} from "./http.ts";
import { queryCount } from "./parse.ts";
import { boundedPut } from "./port-operations.ts";
import { runOrUnstarted, visibleRun } from "./scope.ts";

// The size a request's `content-length` states, undefined for a body sent
// chunked, or a refusal for a header that is no count.
function statedSize(c: Ctx): number | undefined | Response {
  const length = c.req.header("content-length");
  if (length === undefined) return undefined;
  const size = Number(length);
  if (Number.isSafeInteger(size) && size >= 0) return size;
  return badRequest("content-length is not a count of bytes");
}

// `PUT /runs/:id/blobs`: the body is the bytes, `content-type` their media
// type, and `content-length` their size when the sender states it; a body
// sent chunked is counted as it comes, and kept only once its last chunk
// came. Answered 201 with the descriptor an event names them by.
function putRoute(ctx: HubContext) {
  return async (c: Ctx): Promise<Response> => {
    const target = await runOrUnstarted(ctx, c);
    if (target instanceof Response) return target;
    const size = statedSize(c);
    if (size instanceof Response) return size;
    const mediaType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
    if (!MediaType.allows(mediaType)) {
      return badRequest(
        `content-type: ${JSON.stringify(mediaType)} is not a media type, type/subtype`,
      );
    }
    const bytes = c.req.raw.body ?? new Blob([]).stream();
    const { runId } = target;
    const put = { runId, bytes, ...(size === undefined ? {} : { size }) };
    const signal = c.req.raw.signal;
    const answer = await boundedPut(
      ctx.ports.blobs,
      put,
      ctx.maxBlobBytes,
      signal,
    );
    if (answer instanceof Refusal) return json(answer.body, answer.status);
    const descriptor: BlobDescriptor = { ...answer, mediaType };
    return json(descriptor, 201);
  };
}

// `GET /runs/:id/blobs/:blob`, `?offset` and `?length` for a range of the
// content: the bytes, raw, the content's whole size in `corbits-blob-size`.
function getRoute(ctx: HubContext) {
  return async (c: Ctx): Promise<Response> => {
    const found = await visibleRun(ctx, c, c.req.param("id") ?? "");
    if (!found.ok) return refused(found.error);
    const blob = c.req.param("blob") ?? "";
    if (!BlobName.allows(blob)) {
      return badRequest(`${blob} is not a blob name, sha256-<64 hex digits>`);
    }
    const offset = queryCount("offset", c.req.query("offset"), 0);
    if (!offset.ok) return badRequest(offset.detail);
    const length = queryCount("length", c.req.query("length"), 0);
    if (!length.ok) return badRequest(length.detail);
    const ranged = offset.value !== undefined || length.value !== undefined;
    const range = ranged
      ? {
          offset: offset.value ?? 0,
          length: length.value ?? Number.MAX_SAFE_INTEGER,
        }
      : undefined;
    const { runId } = found;
    const req = { runId, blob, ...(range === undefined ? {} : { range }) };
    const held = await ctx.ports.blobs.get(req, c.req.raw.signal);
    if (held === undefined) {
      return problem(404, "no such blob", `run ${runId} holds no blob ${blob}`);
    }
    return new Response(held.bytes, {
      headers: {
        "content-type": "application/octet-stream",
        "corbits-blob-size": String(held.size),
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  };
}

// The operator's bytes, ahead of the middleware that reads a request body
// as JSON: theirs is raw.
export function blobRoutes(app: App, ctx: HubContext): void {
  app.put("/runs/:id/blobs", putRoute(ctx));
  app.get("/runs/:id/blobs/:blob", getRoute(ctx));
}

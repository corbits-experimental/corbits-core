import {
  BlobName,
  MediaType,
  type BlobDescriptor,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";
import { json, type App, type Ctx } from "./http.ts";
import { queryCount } from "./parse.ts";
import { boundedPut, toldBytes } from "./port-operations.ts";
import { badRequest, refusal } from "./refusal.ts";
import { runOrUnstarted, visibleRun } from "./scope.ts";

// The size a request's `content-length` states, undefined for a body sent
// chunked; 400 for a header that is no count.
function statedSize(c: Ctx): number | undefined {
  const length = c.req.header("content-length");
  if (length === undefined) return undefined;
  const size = Number(length);
  if (Number.isSafeInteger(size) && size >= 0) return size;
  throw badRequest("content-length is not a count of bytes");
}

// `PUT /runs/:id/blobs`: the body is the bytes, `content-type` their media
// type, and `content-length` their size when the sender states it; a body
// sent chunked is counted as it comes, and kept only once its last chunk
// came. Answered 201 with the descriptor an event names them by.
function putRoute(ctx: HubContext) {
  return async (c: Ctx): Promise<Response> => {
    const runId = await runOrUnstarted(ctx, c);
    const size = statedSize(c);
    const mediaType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
    if (!MediaType.allows(mediaType)) {
      throw badRequest(
        `content-type: ${JSON.stringify(mediaType)} is not a media type, type/subtype`,
      );
    }
    const bytes = c.req.raw.body ?? new Blob([]).stream();
    const put = { runId, bytes, ...(size === undefined ? {} : { size }) };
    const signal = c.req.raw.signal;
    const answer = await boundedPut(
      ctx.ports.blobs,
      put,
      ctx.maxBlobBytes,
      signal,
    );
    const descriptor: BlobDescriptor = { ...answer, mediaType };
    return json(descriptor, 201);
  };
}

// `GET /runs/:id/blobs/:blob`, `?offset` and `?length` for a range of the
// content: the bytes, raw, the content's whole size in `corbits-blob-size`.
function getRoute(ctx: HubContext) {
  return async (c: Ctx): Promise<Response> => {
    const { runId } = await visibleRun(ctx, c, c.req.param("id") ?? "");
    const blob = c.req.param("blob") ?? "";
    if (!BlobName.allows(blob)) {
      throw badRequest(`${blob} is not a blob name, sha256-<64 hex digits>`);
    }
    const offset = queryCount("offset", c.req.query("offset"), 0);
    const length = queryCount("length", c.req.query("length"), 0);
    const range =
      offset === undefined && length === undefined
        ? {}
        : {
            range: {
              offset: offset ?? 0,
              length: length ?? Number.MAX_SAFE_INTEGER,
            },
          };
    const req = { runId, blob, ...range };
    const { signal } = c.req.raw;
    const held = await ctx.ports.blobs.get(req, signal);
    if (held === undefined) {
      throw refusal(404, "no such blob", `run ${runId} holds no blob ${blob}`);
    }
    return new Response(toldBytes(ctx, runId, held.bytes, signal), {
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

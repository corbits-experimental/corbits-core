import { type } from "arktype";
import { DeleteBlobsRequest } from "../ports/blobs.ts";
import type { Failure } from "../shapes/misc.ts";

// What a delete asks a store to remove: every blob of the run, only some,
// or all but some.
export type Deleting =
  | { readonly all: true }
  | { readonly only: readonly string[] }
  | { readonly except: ReadonlySet<string> };

// How a store refuses a delete of a shape it does not know, having deleted nothing: `failure` is the `invalid-request` a node
// answers for it, since to that store the request is malformed.
export class DeleteShapeError extends Error {
  readonly failure: Failure;
  constructor(detail: string) {
    const message = `this node's blob store does not take this delete: ${detail}`;
    super(message);
    this.name = "DeleteShapeError";
    this.failure = { code: "invalid-request", message };
  }
}

// A delete's request as a store reads it, checked against its closed shape
// first: a request with a field the store does not know is refused with
// `DeleteShapeError`, rather than read as every blob of the run.
export function deleting(req: DeleteBlobsRequest): Deleting {
  const checked = DeleteBlobsRequest(req);
  if (checked instanceof type.errors) {
    throw new DeleteShapeError(checked.summary);
  }
  if ("except" in checked) return { except: new Set(checked.except) };
  return checked.ids === undefined ? { all: true } : { only: checked.ids };
}

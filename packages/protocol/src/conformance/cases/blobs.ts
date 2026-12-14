import { DeleteShapeError } from "../../internal/blobs/deleting.ts";
import type { Blobs } from "../../internal/ports/blobs.ts";
import { rowCases } from "../stepped/cases.ts";
import { check, equal } from "./assert.ts";
import { fresh, live, type Case } from "./support.ts";

// The blob store as conversation rows
// (conformance/conversations/blobs-*.jsonl), played on the port given.

// Its executor operations, put, get and stat: what any
// client of them must pass.
export const blobsCases: readonly Case<Pick<Blobs, "put" | "get" | "stat">>[] =
  rowCases(["blobs-executor.jsonl"]);

// Two handles on one backing, as two processes open it.
export const blobsSharedCases: readonly Case<Blobs>[] = rowCases([
  "blobs-shared.jsonl",
]);

// What no transcript shows: in TypeScript the refusal of a delete the store
// does not take is a `DeleteShapeError` (the row `delete-closed` checks its
// code and that nothing was deleted).
const deleteShapeError: Case<Blobs> = {
  name: "in TypeScript a delete the store does not take rejects with a DeleteShapeError whose failure is invalid-request",
  rules: ["port.blobs.delete.closed.class"],
  run: async (blobs) => {
    const request = { runId: fresh("run"), keep: [] } as unknown as Parameters<
      Blobs["delete"]
    >[0];
    const refused: unknown = await blobs.delete(request, live()).then(
      () => "deleted",
      (error: unknown) => error,
    );
    check(refused instanceof DeleteShapeError, "not a DeleteShapeError");
    equal(refused.failure.code, "invalid-request", "its failure's code");
  },
};

// The node's own: delete and the stored form, which a full adapter passes
// beside `blobsCases`.
export const blobsNodeCases: readonly Case<Blobs>[] = [
  ...rowCases<Blobs>(["blobs-node.jsonl"]),
  deleteShapeError,
];

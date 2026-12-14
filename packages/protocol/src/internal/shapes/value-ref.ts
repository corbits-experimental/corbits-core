import { type } from "arktype";
import { BlobName } from "../ports/blobs.ts";
import { safeInteger } from "./misc.ts";

// One value position of a run's log: the event at
// `seq`, the value position `path`, a JSON Pointer into its data.
export const ValuePosition = type({
  "+": "reject",
  seq: safeInteger(1),
  path: "string",
});
export type ValuePosition = typeof ValuePosition.infer;

// What an erasure names: a value by its position, or a
// bytes value by its blob, which is one blob wherever the log lists it.
export const ValueRef = ValuePosition.or({ "+": "reject", blob: BlobName });
export type ValueRef = typeof ValueRef.infer;

export const isPosition = (ref: ValueRef): ref is ValuePosition => "seq" in ref;

// `POST /runs/:id/erase`: the values to erase, each the event's seq and
// the JSON Pointer of the value in its data, or a bytes value's blob; or
// `unnamed`, every blob the run's log and queued inputs do not name; no
// body erases every value of an ended run.
export const EraseRequest = type({
  "+": "reject",
  values: ValueRef.array(),
}).or({ "+": "reject", unnamed: "true" });
export type EraseRequest = typeof EraseRequest.infer;

import { deleteRun, eraseRun } from "../../internal/erase.ts";
import { eraseUnnamed } from "../../internal/erase-unnamed.ts";
import { eraseValues } from "../../internal/erase-values.ts";
import type { ValueRef } from "../../internal/shapes/value-ref.ts";
import type { NodeOp } from "./world.ts";

// The node's removals as a node conversation calls them, each over `{ runId, ... }`, answering `{ ok }` or the Failure.

export type Request = Record<string, unknown>;

export const runOf = (req: Request): string => String(req["runId"]);

export const by = (req: Request): { principal?: string } =>
  typeof req["principal"] === "string" ? { principal: req["principal"] } : {};

export const REMOVE_OPS: Readonly<Record<string, NodeOp>> = {
  "node.erase-run": (world, req, signal) =>
    eraseRun(world.node, runOf(req), { ...by(req), signal }),
  "node.erase-values": (world, req, signal) =>
    eraseValues(world.node, runOf(req), req["values"] as ValueRef[], {
      ...by(req),
      signal,
    }),
  "node.erase-unnamed": (world, req, signal) =>
    eraseUnnamed(world.node, runOf(req), signal),
  "node.delete-run": (world, req, signal) =>
    deleteRun(world.node, runOf(req), signal),
};

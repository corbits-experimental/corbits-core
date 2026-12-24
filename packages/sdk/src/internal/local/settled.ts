import type { Failure } from "@corbits-experimental/core-protocol";
import { Failed } from "../app/failed.ts";

// A node procedure's answer, or its refusal thrown: the Failure the hub
// answers the same call with, in the hub's words.
export function settled<T extends { ok: true }>(
  result: T | { ok: false; error: Failure },
): T {
  if (!result.ok) throw new Failed(result.error);
  return result;
}

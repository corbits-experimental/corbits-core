import type { Type } from "arktype";
import { parse } from "../events/schema.ts";

// A typed value in a slot the kernel types `unknown` (a gate's `request`,
// a pending tool call's `request`, `ToolResult.detail`, a signal's
// `payload`): `{ kind, data }`, so whoever reads the slot can tell its
// values apart without a cast. The kernel never reads one.
export interface Payload<K extends string, T> {
  readonly kind: K;
  readonly shape: Type;
  // The value to put in the slot.
  make(data: T): { kind: K; data: T };
  // The data of a slot's value when it is one of these and fits `shape`,
  // else undefined.
  read(value: unknown): T | undefined;
}

export function definePayload<const K extends string, S extends Type>(
  kind: K,
  shape: S,
): Payload<K, S["infer"]> {
  return {
    kind,
    shape,
    make: (data) => ({ kind, data }),
    read: (value) => {
      const slot = (typeof value === "object" ? value : null) as {
        kind?: unknown;
        data?: unknown;
      } | null;
      const parsed = slot?.kind === kind ? parse(shape, slot.data) : null;
      return parsed?.ok ? parsed.value : undefined;
    },
  };
}

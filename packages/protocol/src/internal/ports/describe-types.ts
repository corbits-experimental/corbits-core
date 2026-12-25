// The shape of a port description row (describe.ts), apart from the
// tables, so each table file can name it without importing another.

// How an answer is written: a def, a list of one, a def or null, or a JSON
// Schema of its own (`json`) for an answer no def names.
export type Answer =
  | { readonly def: string; readonly list?: true; readonly orNull?: true }
  | { readonly json: Readonly<Record<string, unknown>> };

export type Refusal =
  "invalid-request" | "aborted" | "blob-size" | "too-large" | "run-closed";

// What nearly every operation refuses with, and the answer of one that
// answers nothing.
export const BASIC: readonly Refusal[] = ["invalid-request", "aborted"];
export const NONE = { json: { type: "null" } } as const;

export interface Described {
  readonly method: string;
  // Absent for an operation that takes no request (`listen`).
  readonly request?: string;
  readonly answer: Answer;
  // What a store itself answers, where the port's type is wider because a
  // node's decorators answer more.
  readonly store?: string;
  // Absent, it is idempotent.
  readonly idempotent?: false;
  readonly readsClock?: true;
  // Where a put's or a get's byte count sits, as a JSON Pointer.
  readonly bytes?: {
    readonly direction: "in" | "out";
    readonly sizeAt: string;
  };
  readonly pages?: {
    readonly cursor: string;
    readonly items: string;
    readonly limit: string;
  };
  // Absent, `BASIC`.
  readonly refusals?: readonly Refusal[];
  readonly rules: readonly string[];
}

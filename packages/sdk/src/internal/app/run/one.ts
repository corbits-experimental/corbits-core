import type { AnyDirector } from "../typed.ts";
import type { Answers } from "./answers.ts";
import type { Door } from "./door.ts";

/** A door as the runs behind it are read through. */
export interface Speaking extends Door {
  /** Tells `onWarning` once for each key. */
  readonly say: (key: string, message: string) => void;
}

/** One run as its reader has it. */
export interface One {
  readonly door: Speaking;
  readonly answers: Answers;
  readonly id: string;
  readonly d: AnyDirector | undefined;
  /** It was started through this handle's own definition. */
  readonly isBegun?: boolean;
}

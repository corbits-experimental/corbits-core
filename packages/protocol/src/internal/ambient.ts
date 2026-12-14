import type { Clock } from "./clock.ts";

// The only reads of the process's clock and randomness in the protocol's
// own code. Every other module is handed the time and its ids as facts (a
// `Clock`, an `ids` minter, a `now`), so what it decides can be pinned as
// data rows; these are what a node uses when its owner gives none.

export const systemClock: Clock = () => new Date();

export const randomId = (): string => crypto.randomUUID();

export const randomBytes = (length: number): Uint8Array =>
  crypto.getRandomValues(new Uint8Array(length));

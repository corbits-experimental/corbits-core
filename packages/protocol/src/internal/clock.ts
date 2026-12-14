// Every component that stamps time takes one, so tests can fix it.
export type Clock = () => Date;

// The instant an RFC 3339 time names, in milliseconds since the epoch: a
// conversion of a fact, never a read of the clock.
export const instantMs = (iso: string): number => Date.parse(iso);

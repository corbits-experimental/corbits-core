import { IsoTime, parse } from "@corbits-experimental/core-protocol";

// The instant a time names, or undefined for what is no `IsoTime`, or one
// there is not: 30 February has the form, and names nothing a timer could
// fire at.
export function instantOf(at: unknown): number | undefined {
  const read = parse(IsoTime, at);
  if (!read.ok) return undefined;
  const ms = Date.parse(read.value);
  if (Number.isNaN(ms)) return undefined;
  const there = new Date(ms).toISOString().slice(0, 19);
  return there === read.value.slice(0, 19) ? ms : undefined;
}
